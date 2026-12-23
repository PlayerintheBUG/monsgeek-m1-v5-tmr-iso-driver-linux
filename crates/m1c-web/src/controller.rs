//! Controller nel driver: collega il motore (`m1c-controller`) alla tastiera, al
//! silenziamento dei tasti e all'interfaccia.
//!
//! Lo stato vive qui, quindi il controller resta acceso anche col browser
//! chiuso. Il motore gira in un thread suo, con gli eventi presi direttamente
//! dal thread che legge la tastiera (`DeviceOwner::eventi_vendor`): il lavoro
//! dell'interfaccia o una query lenta non ritardano lo stick.
//!
//! Il pad virtuale esiste solo mentre il controller è acceso: un pad sempre
//! presente cambierebbe i comandi mostrati dai giochi.

use std::collections::BTreeSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::{FutureExt, Stream};
use m1c_controller::engine::{self, Command, End, Input, Live, MouseStatus};
use m1c_controller::profile::{Config, Profile};
use m1c_controller::vpad::{btn, VirtualPad, AXIS_MAX};
use m1c_controller::{grab, import};
use m1c_transport::VendorEvent;
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc, oneshot, watch};
use tracing::{info, warn};

use crate::owner::{DeviceOwner, OwnerEvent, PresaProfondita};
use crate::schermo;
use crate::silence::{leggi_corse, Silenziatore};

/// Quanto si aspetta la fine del motore allo spegnimento.
const ATTESA_FINE: Duration = Duration::from_secs(2);

/// Motore acceso.
struct Motore {
    comandi: mpsc::UnboundedSender<Command>,
    live: watch::Receiver<Live>,
    /// Si completa quando il thread è finito e il pad non esiste più.
    fine: oneshot::Receiver<()>,
    generazione: u64,
    /// Tiene acceso lo stream di profondità.
    _presa: PresaProfondita,
}

struct Interno {
    owner: DeviceOwner,
    silenzio: Silenziatore,
    file: Option<PathBuf>,
    /// Il file esiste ma non si legge: prima di salvare va messo da parte.
    illeggibile: AtomicBool,
    config: Mutex<Config>,
    /// Cambia a ogni modifica della configurazione: le altre schede aperte se ne accorgono.
    rev: AtomicU64,
    motore: Mutex<Option<Motore>>,
    generazione: AtomicU64,
    errore: Mutex<Option<String>>,
    /// Schermo bloccato: i tasti tornano normali, per poter scrivere la password.
    bloccato: watch::Receiver<bool>,
    /// Serializza accensione, spegnimento e modifiche.
    op: tokio::sync::Mutex<()>,
}

/// Handle clonabile.
#[derive(Clone)]
pub struct Controller(Arc<Interno>);

impl Controller {
    pub fn new(owner: DeviceOwner) -> Self {
        let (config, file, errore) = carica(cartella_config());
        let me = Self(Arc::new(Interno {
            silenzio: Silenziatore::avvia(owner.clone()),
            owner,
            file,
            illeggibile: AtomicBool::new(errore.is_some()),
            config: Mutex::new(config),
            rev: AtomicU64::new(1),
            motore: Mutex::new(None),
            generazione: AtomicU64::new(0),
            errore: Mutex::new(errore),
            bloccato: schermo::sorveglia(),
            op: tokio::sync::Mutex::new(()),
        }));
        let (c, mut bloccato) = (me.clone(), me.0.bloccato.clone());
        tokio::spawn(async move {
            while bloccato.changed().await.is_ok() {
                c.schermo_cambiato().await;
            }
        });
        me
    }

    async fn schermo_cambiato(&self) {
        let _op = self.0.op.lock().await;
        if self.acceso() {
            if *self.0.bloccato.borrow() {
                let _ = self.mouse(false);
            }
            let profilo = self.config().0.active_profile().clone();
            self.silenzia(&profilo).await;
        }
    }

    pub fn config(&self) -> (Config, u64) {
        (self.0.config.lock().unwrap().clone(), self.0.rev.load(Ordering::SeqCst))
    }

    fn acceso(&self) -> bool {
        self.0.motore.lock().unwrap().is_some()
    }

    /// Crea il pad virtuale e accende il motore. Se è già acceso non fa nulla.
    pub async fn accendi(&self) -> Result<(), String> {
        let _op = self.0.op.lock().await;
        if self.acceso() {
            return Ok(());
        }
        *self.0.errore.lock().unwrap() = None;
        let profilo = self.config().0.active_profile().clone();
        let r = self.avvia_motore(profilo.clone()).await;
        if let Err(e) = &r {
            *self.0.errore.lock().unwrap() = Some(e.clone());
            return r;
        }
        self.silenzia(&profilo).await;
        info!("controller acceso (profilo «{}»)", profilo.name);
        Ok(())
    }

    async fn avvia_motore(&self, profilo: Profile) -> Result<(), String> {
        let pad = tokio::task::spawn_blocking(VirtualPad::create)
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| spiega_uinput(&e))?;
        let (comandi, rx) = mpsc::unbounded_channel();
        let (ltx, live) = watch::channel(Live::default());
        let (fatto, fine) = oneshot::channel();
        let (esito_tx, esito) = oneshot::channel::<io::Result<End>>();
        let owner = self.0.owner.clone();
        std::thread::Builder::new()
            .name("m1-controller".into())
            .spawn(move || {
                let r = tokio::runtime::Builder::new_current_thread().enable_all().build().and_then(|rt| {
                    let mouse = Box::new(|| grab::mice().boxed());
                    let r = rt.block_on(engine::run(Box::pin(ingressi(owner)), pad, mouse, rx, profilo, ltx));
                    // non aspettare una cattura del mouse ancora in corso
                    rt.shutdown_background();
                    r
                });
                let _ = esito_tx.send(r);
                let _ = fatto.send(());
            })
            .map_err(|e| format!("motore non avviato: {e}"))?;
        let generazione = self.0.generazione.fetch_add(1, Ordering::SeqCst) + 1;
        *self.0.motore.lock().unwrap() = Some(Motore {
            comandi,
            live,
            fine,
            generazione,
            _presa: self.0.owner.tieni_profondita(),
        });
        // Se il motore finisce da solo (pad perso) si ripulisce, tasti compresi.
        let me = self.clone();
        tokio::spawn(async move {
            let errore = match esito.await {
                Ok(Ok(_)) => None,
                Ok(Err(e)) => Some(format!("pad virtuale perso: {e}")),
                Err(_) => Some("il motore si è interrotto".to_string()),
            };
            me.finito(generazione, errore).await;
        });
        Ok(())
    }

    async fn finito(&self, generazione: u64, errore: Option<String>) {
        {
            let mut m = self.0.motore.lock().unwrap();
            if m.as_ref().map(|m| m.generazione) != Some(generazione) {
                return; // spento da noi, o già sostituito
            }
            *m = None;
        }
        match &errore {
            Some(e) => warn!("controller spento: {e}"),
            None => info!("controller spento dalla tastiera"),
        }
        *self.0.errore.lock().unwrap() = errore;
        let _op = self.0.op.lock().await;
        if !self.acceso() {
            let _ = self.0.silenzio.imposta(BTreeSet::new()).await;
        }
    }

    /// Spegne il motore, toglie il pad e fa tornare a scrivere i tasti.
    pub async fn spegni(&self) -> Result<(), String> {
        let _op = self.0.op.lock().await;
        let motore = self.0.motore.lock().unwrap().take();
        *self.0.errore.lock().unwrap() = None;
        if let Some(m) = motore {
            let _ = m.comandi.send(Command::Stop);
            if tokio::time::timeout(ATTESA_FINE, m.fine).await.is_err() {
                warn!("il motore del controller non si è fermato in tempo");
            }
            info!("controller spento");
        }
        self.0.silenzio.imposta(BTreeSet::new()).await
    }

    /// Cattura o libera il mouse (stick destro).
    pub fn mouse(&self, si: bool) -> Result<(), String> {
        let m = self.0.motore.lock().unwrap();
        let Some(m) = m.as_ref() else {
            return if si { Err("accendi prima il controller".into()) } else { Ok(()) };
        };
        if si && !m.live.borrow().ready {
            return Err("la tastiera non è pronta: senza Esc non potresti liberare il mouse".into());
        }
        m.comandi.send(Command::Mouse(si)).map_err(|_| "il motore è fermo".to_string())
    }

    /// Sostituisce la configurazione: la normalizza, la salva e la applica subito.
    pub async fn imposta(&self, valore: Value) -> Result<(Config, u64), String> {
        let mut nuova: Config = serde_json::from_value(valore).map_err(|e| format!("configurazione non valida: {e}"))?;
        nuova.normalize();
        let _op = self.0.op.lock().await;
        let (vecchia, rev) = self.config();
        if nuova == vecchia {
            return Ok((nuova, rev));
        }
        if let Some(file) = self.0.file.clone() {
            let (c, da_parte) = (nuova.clone(), self.0.illeggibile.load(Ordering::SeqCst));
            tokio::task::spawn_blocking(move || salva(&file, &c, da_parte))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| format!("configurazione del controller non salvata: {e}"))?;
            self.0.illeggibile.store(false, Ordering::SeqCst);
        }
        *self.0.config.lock().unwrap() = nuova.clone();
        let rev = self.0.rev.fetch_add(1, Ordering::SeqCst) + 1;
        let (prima, ora) = (vecchia.active_profile(), nuova.active_profile());
        if prima != ora {
            let acceso = {
                let m = self.0.motore.lock().unwrap();
                m.as_ref().is_some_and(|m| m.comandi.send(Command::Profile(Box::new(ora.clone()))).is_ok())
            };
            if acceso && da_silenziare(prima) != da_silenziare(ora) {
                self.silenzia(ora).await;
            }
        }
        Ok((nuova, rev))
    }

    async fn silenzia(&self, p: &Profile) {
        let tasti = if *self.0.bloccato.borrow() { BTreeSet::new() } else { da_silenziare(p) };
        // Un errore non ferma il controller: i tasti scrivono, e si riprova da sé.
        if let Err(e) = self.0.silenzio.imposta(tasti).await {
            warn!("tasti non silenziati: {e}");
        }
    }

    /// `false`: rimette a posto i tasti per poter rimappare; `true`: riprende.
    pub async fn silenziamento(&self, attivo: bool) -> Result<(), String> {
        if attivo {
            self.0.silenzio.riprendi().await
        } else {
            self.0.silenzio.sospendi().await
        }
    }

    /// Situazione dal vivo per l'interfaccia (ui/API.md).
    pub fn stato(&self) -> Value {
        let live = self.0.motore.lock().unwrap().as_ref().map(|m| *m.live.borrow());
        let errore = self.0.errore.lock().unwrap().clone();
        stato_json(live, errore, self.0.silenzio.quanti(), self.0.rev.load(Ordering::SeqCst))
    }
}

fn da_silenziare(p: &Profile) -> BTreeSet<u8> {
    if p.silence {
        p.used_keys()
    } else {
        BTreeSet::new()
    }
}

fn stato_json(live: Option<Live>, errore: Option<String>, zittiti: usize, rev: u64) -> Value {
    let stato = match (&live, &errore) {
        (Some(l), _) if l.ready => "active",
        (Some(_), _) => "waiting",
        (None, Some(_)) => "error",
        (None, None) => "off",
    };
    let acceso = live.is_some();
    let l = live.unwrap_or_default();
    // tre decimali: bastano all'occhio e il messaggio cambia solo se serve
    let r = |v: f32| (f64::from(v) * 1000.0).round() / 1000.0;
    let asse = |v: i32| r(v as f32 / AXIS_MAX as f32);
    json!({
        "rev": rev,
        "on": acceso,
        "status": stato,
        "error": errore,
        "stick": [asse(l.pad.lx), asse(l.pad.ly)],
        "raw": [r(l.raw.0), r(l.raw.1)],
        "right": [asse(l.pad.rx), asse(l.pad.ry)],
        "lt": asse(l.pad.lt),
        "rt": asse(l.pad.rt),
        "buttons": btn::names(l.pad.buttons),
        "dpad": [l.pad.hat_x, l.pad.hat_y],
        "mouse": match l.mouse {
            MouseStatus::Off => "off",
            MouseStatus::Captured => "captured",
            MouseStatus::Released => "released",
            MouseStatus::Error => "error",
        },
        "silenced": zittiti,
        "rate": l.rate,
    })
}

/// Eventi della tastiera per il motore, attraverso scollegamenti e risvegli.
fn ingressi(owner: DeviceOwner) -> impl Stream<Item = Input> + Send {
    async_stream::stream! {
        // iscrizione prima del primo controllo: nessun collegamento va perso
        let mut stato = owner.subscribe();
        loop {
            if let Some(mut rx) = owner.eventi_vendor() {
                // Arrivano solo i cambiamenti: chi è già premuto si legge ora.
                if let Ok(c) = leggi_corse(&owner).await {
                    yield Input::Snapshot(c);
                }
                loop {
                    let rileggi = match rx.recv().await {
                        Ok(ev) => match ev.event {
                            VendorEvent::KeyDepth { key_index, depth_raw } => {
                                yield Input::Depth { index: key_index, raw: depth_raw };
                                false
                            }
                            VendorEvent::Sleep | VendorEvent::DeepSleep | VendorEvent::ReadError => {
                                yield Input::Neutral;
                                false
                            }
                            VendorEvent::Wake => true,
                            _ => false,
                        },
                        Err(broadcast::error::RecvError::Lagged(n)) => {
                            warn!("controller: {n} eventi persi, rileggo la corsa dei tasti");
                            true
                        }
                        Err(broadcast::error::RecvError::Closed) => break,
                    };
                    if rileggi {
                        if let Ok(c) = leggi_corse(&owner).await {
                            yield Input::Snapshot(c);
                        }
                    }
                }
                yield Input::Neutral;
            }
            loop {
                match stato.recv().await {
                    Ok(OwnerEvent::Connected(_)) | Err(broadcast::error::RecvError::Lagged(_)) => break,
                    Ok(OwnerEvent::Disconnected(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => return,
                }
            }
        }
    }
}

fn spiega_uinput(e: &io::Error) -> String {
    match e.kind() {
        io::ErrorKind::PermissionDenied => {
            "non ho il permesso di creare il pad: serve l'accesso a /dev/uinput (gruppo \"input\")".into()
        }
        io::ErrorKind::NotFound => "manca /dev/uinput: carica il modulo del kernel \"uinput\"".into(),
        _ => format!("pad virtuale non creato: {e}"),
    }
}

/// `$XDG_CONFIG_HOME` o `~/.config`.
fn cartella_config() -> Option<PathBuf> {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
}

/// Salva la configurazione. Un file che non si leggeva non va perso: prima se ne
/// fa una copia, `controller.toml.bak`; se non riesce non si sovrascrive nulla.
fn salva(file: &Path, c: &Config, illeggibile: bool) -> io::Result<()> {
    if illeggibile {
        match std::fs::copy(file, file.with_extension("toml.bak")) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    c.save(file)
}

/// Configurazione salvata; la prima volta importa il profilo di onlydich (senza
/// toccarlo) o parte dai valori predefiniti. Con un file illeggibile usa i
/// predefiniti e ne dà il motivo.
fn carica(base: Option<PathBuf>) -> (Config, Option<PathBuf>, Option<String>) {
    let Some(base) = base else {
        return (Config::default(), None, None);
    };
    let file = base.join("monsgeek-m1").join("controller.toml");
    match Config::load(&file) {
        Ok(Some(c)) => return (c, Some(file), None),
        Ok(None) => {}
        Err(e) => {
            warn!("{}: {e}", file.display());
            let msg = "controller.toml non è leggibile: uso i valori predefiniti. \
                       Alla prima modifica il file resta come controller.toml.bak";
            return (Config::default(), Some(file), Some(msg.into()));
        }
    }
    let vecchio = base.join("onlydich").join("profile.toml");
    let mut config = Config::default();
    if let Ok(testo) = std::fs::read_to_string(&vecchio) {
        match import::from_onlydich(&testo) {
            Ok(p) => {
                info!("profilo importato da {}", vecchio.display());
                config = Config { active: p.id.clone(), profiles: vec![p], ..Config::default() };
                config.normalize();
                if let Err(e) = config.save(&file) {
                    warn!("profilo importato non salvato: {e}");
                }
            }
            Err(e) => warn!("profilo di onlydich non importato: {e}"),
        }
    }
    (config, Some(file), None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use m1c_controller::vpad::PadState;

    fn cartella(nome: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("m1c-controller-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn prima_volta_importa_onlydich_senza_toccarlo() {
        let d = cartella("import");
        let testo = "name = \"mio\"\nstick_only = true\n[stick]\ndeadzone_low = 0.03\n";
        std::fs::create_dir_all(d.join("onlydich")).unwrap();
        std::fs::write(d.join("onlydich/profile.toml"), testo).unwrap();
        let (c, file, errore) = carica(Some(d.clone()));
        assert!(errore.is_none());
        let p = c.active_profile();
        assert!(p.stick_only && (p.response.deadzone - 0.03).abs() < 1e-6);
        assert_eq!(p.stick.up, Some(14));
        assert_eq!(std::fs::read_to_string(d.join("onlydich/profile.toml")).unwrap(), testo);
        // la seconda volta vale il file nuovo
        std::fs::remove_dir_all(d.join("onlydich")).unwrap();
        assert_eq!(carica(Some(d.clone())).0, c);
        assert!(file.unwrap().exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn un_file_illeggibile_non_va_perso() {
        let d = cartella("rotto");
        std::fs::create_dir_all(d.join("monsgeek-m1")).unwrap();
        std::fs::write(d.join("monsgeek-m1/controller.toml"), "non = [valido").unwrap();
        let (c, file, errore) = carica(Some(d.clone()));
        assert_eq!(c, Config::default());
        assert!(errore.is_some());
        let file = file.unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "non = [valido");
        // la prima modifica si salva, e il vecchio resta da parte
        salva(&file, &c, true).unwrap();
        assert_eq!(carica(Some(d.clone())), (c, Some(file.clone()), None));
        assert_eq!(std::fs::read_to_string(file.with_extension("toml.bak")).unwrap(), "non = [valido");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn stato_per_l_interfaccia() {
        let s = stato_json(None, None, 0, 3);
        assert_eq!((s["on"].as_bool(), s["status"].as_str(), s["rev"].as_u64()), (Some(false), Some("off"), Some(3)));
        assert_eq!(stato_json(None, Some("x".into()), 0, 1)["status"], "error");
        assert_eq!(stato_json(Some(Live::default()), None, 0, 1)["status"], "waiting");
        let live = Live {
            ready: true,
            pad: PadState { lx: AXIS_MAX, ly: -AXIS_MAX / 2, lt: AXIS_MAX, buttons: btn::A | btn::LS, hat_y: -1, ..Default::default() },
            raw: (0.12345, 0.0),
            mouse: MouseStatus::Captured,
            rate: 900,
        };
        let s = stato_json(Some(live), None, 4, 1);
        assert_eq!(s["status"], "active");
        assert_eq!(s["stick"], json!([1.0, -0.5]));
        assert_eq!(s["raw"], json!([0.123, 0.0]));
        assert_eq!(s["buttons"], json!(["A", "LS"]));
        assert_eq!(s["dpad"], json!([0, -1]));
        assert_eq!((s["mouse"].as_str(), s["silenced"].as_u64()), (Some("captured"), Some(4)));
    }

    #[test]
    fn si_silenziano_solo_i_tasti_usati() {
        let mut p = Profile::default(); // solo stick
        assert_eq!(da_silenziare(&p), BTreeSet::from([9, 14, 15, 21]));
        p.silence = false;
        assert!(da_silenziare(&p).is_empty());
    }
}
