//! Tasti silenziati: finché il controller è acceso i tasti assegnati al pad non
//! scrivono, ma la loro corsa continua ad arrivare. Sostituisce il blocco
//! totale della tastiera (EVIOCGRAB): il resto dei tasti funziona come sempre.
//!
//! Come: `0x0A` SENZA "salva" azzera la voce del tasto nella tabella RAM del
//! keymap (0x2000C154). La flash non si tocca.
//!
//! Tre comportamenti del firmware V501 (disassemblato il 2026-12-22) decidono
//! tutto il resto:
//!
//! 1. **Salvare un tasto qualsiasi scrive in flash tutta la tabella RAM**
//!    (0x08007264), quindi anche le voci azzerate. Finché ce n'è una il keymap è
//!    bloccato per tutti (`traffic::blocca_keymap`), e prima di azzerare si
//!    aspetta che un salvataggio già partito sia finito.
//! 2. **Ogni salvataggio della configurazione ricarica la tabella dalla flash**
//!    (0x08012CDC: luminosità, effetto, profilo…) e i tasti tornano a scrivere.
//!    Il firmware lo notifica (`SettingsAck`): si azzerano di nuovo.
//! 3. **Al rilascio il firmware cerca la voce in quel momento**: se è stata
//!    azzerata a tasto premuto, il rilascio non parte e il tasto resta incastrato
//!    nel sistema. Si azzera quindi solo a tasto fermo, uno per volta; se una
//!    pressione è iniziata a cavallo della scrittura si rimette subito la voce
//!    vera e si riprova dopo.
//!
//! Il ripristino rilegge sempre le voci dalla flash del profilo attivo, invece
//! di fidarsi di ciò che ricorda: la tastiera ha una batteria, quindi staccare
//! il cavo può non svuotare la RAM. L'elenco dei tasti toccati sta anche in un
//! file, così un driver chiuso male li rimette a posto al riavvio.

use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use m1c_controller::profile::write_atomic;
use m1c_transport::{ChecksumType, VendorEvent};
use tokio::sync::{broadcast, mpsc, oneshot, Notify};
use tokio::time::{sleep, sleep_until, Instant};
use tracing::{info, warn};

use crate::owner::{DeviceOwner, OwnerEvent};
use crate::traffic;

/// Voce del keymap: `[tipo, a, b, c]`.
type Voce = [u8; 4];
/// Voce azzerata: il tasto non fa nulla.
const VUOTA: Voce = [0; 4];
/// Layer del keymap (0 = funzione normale, 1..3 = step DKS/Mod-Tap/Toggle).
const LAYER: usize = 4;
const TASTI: usize = 128;
/// Posizioni della matrice (6 righe × 21 colonne): indici validi 0..125.
const MATRICE: u8 = 126;
/// Voci da 4 byte in una pagina da 64 byte di `0x8A`.
const VOCI_PER_PAGINA: u8 = 16;

/// Dopo una scrittura: tempo perché arrivi la corsa di una pressione iniziata a
/// cavallo (eventi ogni ~1 ms).
const ASSESTAMENTO: Duration = Duration::from_millis(4);
/// Una scrittura del keymap già partita per un'altra strada (`hid_svc` ha un
/// handle suo) deve arrivare prima della prima voce azzerata.
const IN_VOLO: Duration = Duration::from_millis(60);
/// Tempo di sicurezza dopo un salvataggio del keymap (la flash è scritta entro
/// ~400 ms, misurato).
const DOPO_SALVATAGGIO: Duration = Duration::from_millis(1500);
/// Attesa prima di riprovare dopo un errore o una pressione a cavallo.
const RIPROVA: Duration = Duration::from_millis(250);
/// Durata massima di una sospensione: se la UI si chiude a metà si riprende.
const SOSPENSIONE_MAX: Duration = Duration::from_secs(20);

/// Ciò che serve dalla tastiera. Nei test c'è un firmware simulato.
pub trait Tastiera: Clone + Send + Sync + 'static {
    fn profilo(&self) -> impl Future<Output = Result<u8, String>> + Send;
    /// 64 byte del keymap **in flash** (`0x8A`).
    fn pagina(&self, profilo: u8, layer: u8, pagina: u8) -> impl Future<Output = Result<Vec<u8>, String>> + Send;
    /// Scrive una voce nella tabella RAM; con `salva` il firmware poi la scrive in flash.
    fn scrivi(&self, profilo: u8, indice: u8, layer: u8, voce: Voce, salva: bool) -> impl Future<Output = Result<(), String>> + Send;
    /// Corsa attuale di tutti i tasti (`0xE5` sub `0xFE`).
    fn corse(&self) -> impl Future<Output = Result<Vec<u16>, String>> + Send;
    /// Blocca o sblocca il keymap per tutti gli altri client.
    fn blocca(&self, si: bool);
    /// Da quanto è partito l'ultimo salvataggio del keymap.
    fn dal_salvataggio(&self) -> Option<Duration>;
}

/// Corsa attuale di tutti i tasti, 4 letture da ~20 ms.
pub async fn leggi_corse(owner: &DeviceOwner) -> Result<Vec<u16>, String> {
    let mut out = Vec::with_capacity(TASTI);
    for pagina in 0..4u8 {
        let r = owner.transact(0xE5, vec![0xFE, 1, pagina], ChecksumType::Bit7).await?;
        if r.len() < 64 {
            return Err("risposta 0xE5 incompleta".into());
        }
        out.extend(r[..64].chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])));
    }
    Ok(out)
}

impl Tastiera for DeviceOwner {
    async fn profilo(&self) -> Result<u8, String> {
        let r = self.transact(0x84, vec![], ChecksumType::Bit7).await?;
        match r.as_slice() {
            [0x84, p, ..] if *p < 4 => Ok(*p),
            _ => Err("risposta 0x84 non valida".into()),
        }
    }

    async fn pagina(&self, profilo: u8, layer: u8, pagina: u8) -> Result<Vec<u8>, String> {
        let r = self.transact(0x8A, vec![profilo, 0xFF, pagina, layer], ChecksumType::Bit7).await?;
        if r.len() < 64 {
            return Err("risposta 0x8A incompleta".into());
        }
        Ok(r)
    }

    async fn scrivi(&self, profilo: u8, indice: u8, layer: u8, voce: Voce, salva: bool) -> Result<(), String> {
        let mut data = vec![profilo, indice, 0, 0, u8::from(salva), layer, 0];
        data.extend_from_slice(&voce);
        self.send_report(0x0A, data, ChecksumType::Bit7).await
    }

    async fn corse(&self) -> Result<Vec<u16>, String> {
        leggi_corse(self).await
    }

    fn blocca(&self, si: bool) {
        traffic::blocca_keymap(si);
    }

    fn dal_salvataggio(&self) -> Option<Duration> {
        traffic::ultimo_salvataggio_keymap().map(|t| t.elapsed())
    }
}

// ------------------------------------------------------------------- ascolto

/// Ultima situazione nota dei tasti, tenuta aggiornata dagli eventi della
/// tastiera: leggerla non costa nulla e non accumula code.
pub struct Ascolto {
    corsa: [AtomicU16; TASTI],
    /// Eventi ricevuti, per non sovrascrivere un dato fresco con una rilettura.
    eventi: [AtomicU64; TASTI],
    /// Pressioni iniziate, per accorgersi di una pressione a cavallo.
    pressioni: [AtomicU64; TASTI],
    /// Aumenta ogni volta che il firmware ricarica la tabella dei tasti.
    ricariche: AtomicU64,
    /// La corsa può essere vecchia (collegamento, eventi persi): va riletta.
    incerta: AtomicBool,
    collegata: AtomicBool,
    sveglia: Notify,
}

impl Ascolto {
    fn new() -> Self {
        Self {
            corsa: std::array::from_fn(|_| AtomicU16::new(0)),
            eventi: std::array::from_fn(|_| AtomicU64::new(0)),
            pressioni: std::array::from_fn(|_| AtomicU64::new(0)),
            ricariche: AtomicU64::new(0),
            incerta: AtomicBool::new(true),
            collegata: AtomicBool::new(false),
            sveglia: Notify::new(),
        }
    }

    fn evento(&self, ev: &VendorEvent) {
        match ev {
            VendorEvent::KeyDepth { key_index, depth_raw } => {
                let i = usize::from(*key_index);
                if i >= TASTI {
                    return;
                }
                self.eventi[i].fetch_add(1, Ordering::SeqCst);
                let prima = self.corsa[i].swap(*depth_raw, Ordering::SeqCst);
                if prima == 0 && *depth_raw > 0 {
                    self.pressioni[i].fetch_add(1, Ordering::SeqCst);
                } else if prima > 0 && *depth_raw == 0 {
                    self.sveglia.notify_one();
                }
            }
            VendorEvent::SettingsAck { started: false }
            | VendorEvent::ProfileChange { .. }
            | VendorEvent::Wake => {
                self.ricariche.fetch_add(1, Ordering::SeqCst);
                self.sveglia.notify_one();
            }
            _ => {}
        }
    }

    fn collega(&self, si: bool) {
        if si {
            self.incerta.store(true, Ordering::SeqCst);
            self.ricariche.fetch_add(1, Ordering::SeqCst);
        }
        self.collegata.store(si, Ordering::SeqCst);
        self.sveglia.notify_one();
    }

    fn persi(&self) {
        self.incerta.store(true, Ordering::SeqCst);
        // fra gli eventi persi poteva esserci una ricarica
        self.ricariche.fetch_add(1, Ordering::SeqCst);
        self.sveglia.notify_one();
    }

    fn corsa(&self, i: u8) -> u16 {
        self.corsa[usize::from(i)].load(Ordering::SeqCst)
    }

    fn pressioni(&self, i: u8) -> u64 {
        self.pressioni[usize::from(i)].load(Ordering::SeqCst)
    }

    fn ricariche(&self) -> u64 {
        self.ricariche.load(Ordering::SeqCst)
    }
}

async fn ascolta(owner: DeviceOwner, a: Arc<Ascolto>) {
    // iscrizione prima del primo controllo: nessun collegamento va perso
    let mut stato = owner.subscribe();
    loop {
        if let Some(mut rx) = owner.eventi_vendor() {
            a.collega(true);
            loop {
                match rx.recv().await {
                    Ok(ev) => a.evento(&ev.event),
                    Err(broadcast::error::RecvError::Lagged(_)) => a.persi(),
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            a.collega(false);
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

// -------------------------------------------------------------------- comandi

enum Comando {
    /// Tasti che devono restare zitti (vuoto = nessuno).
    Tasti(BTreeSet<u8>),
    /// La UI sta per rimappare: rimetti tutto a posto e sblocca il keymap.
    Sospendi,
    Riprendi,
}

/// Handle clonabile; il lavoro lo fa un task che vive quanto il driver.
#[derive(Clone)]
pub struct Silenziatore {
    tx: mpsc::UnboundedSender<(Comando, oneshot::Sender<Result<(), String>>)>,
    quanti: Arc<AtomicUsize>,
}

impl Silenziatore {
    pub fn avvia(owner: DeviceOwner) -> Self {
        let a = Arc::new(Ascolto::new());
        tokio::spawn(ascolta(owner.clone(), a.clone()));
        let (me, regista) = Self::con(owner, a, Diario::predefinito());
        tokio::spawn(regista);
        me
    }

    fn con<T: Tastiera>(t: T, a: Arc<Ascolto>, diario: Diario) -> (Self, impl Future<Output = ()> + Send) {
        let (tx, rx) = mpsc::unbounded_channel();
        let quanti = Arc::new(AtomicUsize::new(0));
        let regista = Regista::new(t, a, diario, quanti.clone()).corri(rx);
        (Self { tx, quanti }, regista)
    }

    async fn chiedi(&self, c: Comando) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        self.tx.send((c, tx)).map_err(|_| "silenziamento non attivo".to_string())?;
        rx.await.map_err(|_| "silenziamento non attivo".to_string())?
    }

    /// Imposta i tasti da tenere zitti. Ritorna quando quelli fermi lo sono (uno
    /// ancora premuto lo diventa appena si rilascia) o, con un insieme vuoto,
    /// quando tutto è tornato normale.
    pub async fn imposta(&self, tasti: BTreeSet<u8>) -> Result<(), String> {
        self.chiedi(Comando::Tasti(tasti)).await
    }

    /// Rimette a posto i tasti e sblocca il keymap, per al massimo 20 secondi.
    pub async fn sospendi(&self) -> Result<(), String> {
        self.chiedi(Comando::Sospendi).await
    }

    pub async fn riprendi(&self) -> Result<(), String> {
        self.chiedi(Comando::Riprendi).await
    }

    /// Quanti tasti sono zitti in questo momento.
    pub fn quanti(&self) -> usize {
        self.quanti.load(Ordering::Relaxed)
    }
}

// --------------------------------------------------------------------- diario

/// Elenco su file dei tasti toccati: se il driver muore, il prossimo li ripristina.
struct Diario(Option<PathBuf>);

impl Diario {
    /// Su disco e non in `$XDG_RUNTIME_DIR`: se il PC si blocca con il controller
    /// acceso, la tastiera (che ha una batteria) può tenere i tasti zitti anche
    /// dopo il riavvio, e il driver deve sapere quali rimettere a posto.
    fn predefinito() -> Self {
        let base = std::env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/state")));
        Self(base.map(|d| d.join("monsgeek-m1").join("silenced.json")))
    }

    fn leggi(&self) -> BTreeSet<u8> {
        let Some(p) = &self.0 else { return BTreeSet::new() };
        let tasti = match std::fs::read(p) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return BTreeSet::new(),
            r => r.ok().and_then(|b| serde_json::from_slice::<Vec<u8>>(&b).ok()),
        };
        // Elenco rovinato: non si sa quali siano, quindi si rimettono a posto tutti.
        let tasti = tasti.unwrap_or_else(|| (0..MATRICE).collect());
        tasti.into_iter().filter(|k| *k < MATRICE).collect()
    }

    fn scrivi(&self, tasti: &BTreeSet<u8>) {
        let Some(p) = &self.0 else { return };
        let r = if tasti.is_empty() {
            match std::fs::remove_file(p) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            }
        } else {
            serde_json::to_string(tasti).map_err(std::io::Error::other).and_then(|t| write_atomic(p, &t))
        };
        if let Err(e) = r {
            warn!("elenco dei tasti silenziati non aggiornato ({}): {e}", p.display());
        }
    }
}

// -------------------------------------------------------------------- regista

struct Regista<T> {
    t: T,
    a: Arc<Ascolto>,
    diario: Diario,
    quanti: Arc<AtomicUsize>,
    voluti: BTreeSet<u8>,
    sospeso_fino: Option<Instant>,
    /// Azzerati nella tabella RAM in questo momento.
    zittiti: BTreeSet<u8>,
    /// Toccati da quando il keymap è bloccato: al ripristino si riscrivono tutti.
    toccati: BTreeSet<u8>,
    /// Profilo attivo (None = da rileggere) e voci vere, lette dalla sua flash.
    profilo: Option<u8>,
    voci: Voci,
    voci_di: Option<u8>,
    ricarica_vista: u64,
    bloccato: bool,
    riprova: bool,
}

/// Voci vere per tasto, un layer dopo l'altro; `None` = tasto da non toccare mai.
type Voci = BTreeMap<u8, Option<[Voce; LAYER]>>;

/// La voce rende il tasto un "Fn": azzerarla cambierebbe altro stato del
/// firmware (0x08006C66), quindi non si tocca.
fn e_fn(v: &Voce) -> bool {
    v[0] == 10 && v[1] == 1
}

impl<T: Tastiera> Regista<T> {
    fn new(t: T, a: Arc<Ascolto>, diario: Diario, quanti: Arc<AtomicUsize>) -> Self {
        // Rimasti da un driver chiuso male: stessa strada del ripristino normale.
        let toccati = diario.leggi();
        if !toccati.is_empty() {
            info!("ripristino {} tasti rimasti silenziati", toccati.len());
            t.blocca(true);
        }
        Self {
            bloccato: !toccati.is_empty(),
            t,
            a,
            diario,
            quanti,
            voluti: BTreeSet::new(),
            sospeso_fino: None,
            zittiti: BTreeSet::new(),
            toccati,
            profilo: None,
            voci: BTreeMap::new(),
            voci_di: None,
            ricarica_vista: 0,
            riprova: false,
        }
    }

    async fn corri(mut self, mut rx: mpsc::UnboundedReceiver<(Comando, oneshot::Sender<Result<(), String>>)>) {
        loop {
            let scadenza = self.sospeso_fino.unwrap_or_else(Instant::now);
            let mut risposta = None;
            tokio::select! {
                c = rx.recv() => match c {
                    None => return,
                    Some((c, r)) => {
                        risposta = Some(r);
                        match c {
                            Comando::Tasti(k) => {
                                self.voluti = k;
                                self.sospeso_fino = None;
                            }
                            Comando::Sospendi => self.sospeso_fino = Some(Instant::now() + SOSPENSIONE_MAX),
                            Comando::Riprendi => self.sospeso_fino = None,
                        }
                    }
                },
                _ = self.a.sveglia.notified() => {}
                _ = sleep_until(scadenza), if self.sospeso_fino.is_some() => self.sospeso_fino = None,
                _ = sleep(RIPROVA), if self.riprova => {}
            }
            self.riprova = false;
            let esito = self.allinea().await;
            self.quanti.store(self.zittiti.len(), Ordering::Relaxed);
            if let Err(e) = &esito {
                warn!("tasti silenziati: {e}");
                self.riprova = self.a.collegata.load(Ordering::SeqCst);
            }
            if let Some(r) = risposta {
                let _ = r.send(esito);
            }
        }
    }

    /// Porta la tastiera nello stato voluto. Ripetibile: ogni evento la richiama.
    async fn allinea(&mut self) -> Result<(), String> {
        if !self.a.collegata.load(Ordering::SeqCst) {
            // Non si sa cosa resta in RAM: si decide al ricollegamento, e
            // `toccati` ricorda chi va rimesso a posto.
            self.zittiti.clear();
            return Ok(());
        }
        let ricariche = self.a.ricariche();
        if ricariche != self.ricarica_vista {
            self.ricarica_vista = ricariche;
            self.zittiti.clear();
            self.profilo = None;
        }
        let bersaglio = if self.sospeso_fino.is_some() { BTreeSet::new() } else { self.voluti.clone() };
        if bersaglio.is_empty() {
            return self.libera().await;
        }
        self.prendi_blocco(&bersaglio).await;
        self.leggi_voci(&bersaglio).await?;
        for k in self.zittiti.difference(&bersaglio).copied().collect::<Vec<_>>() {
            self.scrivi_vere(k).await?;
            self.zittiti.remove(&k);
        }
        if self.a.incerta.swap(false, Ordering::SeqCst) {
            if let Err(e) = self.rileggi_corse().await {
                self.a.incerta.store(true, Ordering::SeqCst);
                return Err(e);
            }
        }
        for k in bersaglio.difference(&self.zittiti).copied().collect::<Vec<_>>() {
            if self.a.ricariche() != self.ricarica_vista {
                break; // tabella ricaricata nel frattempo: la sveglia è già suonata
            }
            self.zittisci(k).await?;
        }
        Ok(())
    }

    /// Rilegge la corsa di tutti i tasti. La lettura dura ~85 ms: chi nel
    /// frattempo ha mandato un evento ha già un dato più nuovo, e si lascia stare.
    async fn rileggi_corse(&self) -> Result<(), String> {
        let prima: Vec<u64> = self.a.eventi.iter().map(|e| e.load(Ordering::SeqCst)).collect();
        let lette = self.t.corse().await?;
        for (i, raw) in lette.into_iter().enumerate().take(TASTI) {
            if self.a.eventi[i].load(Ordering::SeqCst) == prima[i] {
                self.a.corsa[i].store(raw, Ordering::SeqCst);
            }
        }
        Ok(())
    }

    async fn zittisci(&mut self, k: u8) -> Result<(), String> {
        let prima = self.a.pressioni(k);
        if self.a.corsa(k) != 0 {
            return Ok(()); // premuto: ci pensa la sveglia del rilascio
        }
        let (Some(p), Some(voci)) = (self.profilo, self.voci.get(&k).copied()) else {
            return Err(format!("voci del tasto {k} non lette"));
        };
        let Some(voci) = voci else { return Ok(()) };
        for (l, v) in voci.iter().enumerate() {
            if *v != VUOTA {
                self.t.scrivi(p, k, l as u8, VUOTA, false).await?;
            }
        }
        sleep(ASSESTAMENTO).await;
        if self.a.corsa(k) != 0 || self.a.pressioni(k) != prima {
            // Pressione a cavallo: il sistema potrebbe averla vista. Con la voce
            // vera il rilascio parte comunque, e non resta nulla di incastrato.
            self.scrivi_vere(k).await?;
            self.riprova = true;
        } else {
            self.zittiti.insert(k);
        }
        Ok(())
    }

    async fn scrivi_vere(&self, k: u8) -> Result<(), String> {
        let (Some(p), Some(voci)) = (self.profilo, self.voci.get(&k)) else {
            return Err(format!("voci del tasto {k} non lette"));
        };
        for (l, v) in voci.iter().flatten().enumerate() {
            if *v != VUOTA {
                self.t.scrivi(p, k, l as u8, *v, false).await?;
            }
        }
        Ok(())
    }

    /// Blocca il keymap e annota i tasti PRIMA della prima scrittura.
    async fn prendi_blocco(&mut self, tasti: &BTreeSet<u8>) {
        if !tasti.is_subset(&self.toccati) {
            self.toccati.extend(tasti);
            self.diario.scrivi(&self.toccati);
        }
        if self.bloccato {
            return;
        }
        self.t.blocca(true);
        self.bloccato = true;
        sleep(IN_VOLO).await;
        if let Some(da) = self.t.dal_salvataggio() {
            sleep(DOPO_SALVATAGGIO.saturating_sub(da)).await;
        }
        // un salvataggio può aver cambiato le voci: si rileggono
        self.voci.clear();
        // e finché lo stream di profondità era spento la corsa non arrivava
        self.a.incerta.store(true, Ordering::SeqCst);
    }

    /// Legge dalla flash del profilo attivo le voci che ancora mancano.
    async fn leggi_voci(&mut self, tasti: &BTreeSet<u8>) -> Result<(), String> {
        let p = match self.profilo {
            Some(p) => p,
            None => self.t.profilo().await?,
        };
        if self.voci_di != Some(p) {
            self.voci.clear();
            self.voci_di = Some(p);
        }
        self.profilo = Some(p);
        let mancanti: Vec<u8> = tasti.iter().copied().filter(|k| !self.voci.contains_key(k)).collect();
        let lette = self.leggi_flash(p, &mancanti).await?;
        self.voci.extend(lette);
        Ok(())
    }

    async fn leggi_flash(&self, p: u8, tasti: &[u8]) -> Result<Voci, String> {
        let mut out: BTreeMap<u8, [Voce; LAYER]> = tasti.iter().map(|k| (*k, [VUOTA; LAYER])).collect();
        let pagine: BTreeSet<u8> = tasti.iter().map(|k| k / VOCI_PER_PAGINA).collect();
        for l in 0..LAYER {
            for &pg in &pagine {
                let b = self.t.pagina(p, l as u8, pg).await?;
                for (k, voci) in out.iter_mut().filter(|(k, _)| **k / VOCI_PER_PAGINA == pg) {
                    let da = usize::from(k % VOCI_PER_PAGINA) * 4;
                    let v = b.get(da..da + 4).ok_or("pagina del keymap incompleta")?;
                    voci[l] = [v[0], v[1], v[2], v[3]];
                }
            }
        }
        Ok(out.into_iter().map(|(k, v)| (k, (!v.iter().any(e_fn)).then_some(v))).collect())
    }

    /// Rimette in RAM le voci della flash per ogni tasto toccato, poi sblocca il
    /// keymap. Se una voce in flash non è più quella letta prima di silenziare
    /// (un salvataggio sfuggito al blocco), la ripara.
    async fn libera(&mut self) -> Result<(), String> {
        if !self.bloccato {
            return Ok(());
        }
        let tasti: Vec<u8> = self.toccati.iter().copied().collect();
        let mut da_riparare = None;
        for giro in 0.. {
            let ricariche = self.a.ricariche();
            let p = self.t.profilo().await?;
            let mut vere = self.leggi_flash(p, &tasti).await?;
            if self.voci_di == Some(p) {
                for (k, v) in &mut vere {
                    if let Some(attese) = self.voci.get(k).filter(|a| a.is_some() && *a != v) {
                        warn!("tasto {k}: voce in flash {v:?} diversa da quella di prima {attese:?}");
                        *v = *attese;
                        da_riparare = Some(*k);
                    }
                }
            }
            // Tutti i layer, anche quelli vuoti: un cambio di profilo a metà può
            // averci lasciato la voce del profilo di prima.
            for (k, voci) in &vere {
                for (l, v) in voci.iter().flatten().enumerate() {
                    self.t.scrivi(p, *k, l as u8, *v, false).await?;
                }
            }
            self.profilo = Some(p);
            self.voci_di = Some(p);
            self.voci = vere;
            // Tabella ricaricata a metà: si ricomincia finché il giro è pulito.
            if self.a.ricariche() == ricariche || giro >= 3 {
                self.ricarica_vista = self.a.ricariche();
                break;
            }
        }
        self.zittiti.clear();
        self.toccati.clear();
        self.t.blocca(false);
        self.bloccato = false;
        self.diario.scrivi(&self.toccati);
        if let Some(k) = da_riparare {
            // La tabella RAM ora è giusta: un solo salvataggio la riscrive tutta.
            if let (Some(p), Some(Some(v))) = (self.profilo, self.voci.get(&k)) {
                self.t.scrivi(p, k, 0, v[0], true).await?;
            }
        }
        self.voci.clear();
        self.voci_di = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    const W: u8 = 14;
    const A: u8 = 9;
    const HID_W: u8 = 0x1A;
    const HID_A: u8 = 0x04;

    /// Firmware simulato: stesse regole viste nel disassemblato.
    struct Fw {
        flash: [[[Voce; TASTI]; LAYER]; 4],
        ram: [[Voce; TASTI]; LAYER],
        profilo: u8,
        premuti: BTreeSet<u8>,
        scritti: Vec<u8>,
        bloccato: bool,
        salvataggi: usize,
        dal_salvataggio: Option<Instant>,
        errore: bool,
        /// Corsa vera, quando gli eventi non arrivano (stream spento).
        corsa_vera: Option<(u8, u16)>,
        /// Tasto premuto mentre è in corso la lettura della corsa.
        premuto_durante_la_lettura: Option<u8>,
        /// Azione eseguita subito prima o subito dopo la prossima scrittura in RAM.
        agguato: Option<(bool, Box<dyn FnOnce(&Finta) + Send>)>,
        scritture: Vec<(u8, u8, Voce)>,
    }

    #[derive(Clone)]
    struct Finta(Arc<Mutex<Fw>>, Arc<Ascolto>);

    impl Finta {
        fn nuova() -> Self {
            let mut flash = [[[VUOTA; TASTI]; LAYER]; 4];
            for p in &mut flash {
                p[0][usize::from(W)] = [0, 0, HID_W, 0];
                p[0][usize::from(A)] = [0, 0, HID_A, 0];
                p[0][65] = [10, 1, 0, 0]; // Fn
            }
            flash[1][0][usize::from(W)] = [3, 0, 0xE9, 0]; // profilo 1: W = Volume+
            flash[0][1][usize::from(A)] = [0, 0, 0x05, 0]; // A ha uno step sul layer 1
            let a = Arc::new(Ascolto::new());
            a.collega(true);
            Self(
                Arc::new(Mutex::new(Fw {
                    ram: flash[0],
                    flash,
                    profilo: 0,
                    premuti: BTreeSet::new(),
                    scritti: vec![],
                    bloccato: false,
                    salvataggi: 0,
                    dal_salvataggio: None,
                    errore: false,
                    corsa_vera: None,
                    premuto_durante_la_lettura: None,
                    agguato: None,
                    scritture: vec![],
                })),
                a,
            )
        }
        fn fw(&self) -> std::sync::MutexGuard<'_, Fw> {
            self.0.lock().unwrap()
        }
        fn premi(&self, k: u8) {
            self.1.evento(&VendorEvent::KeyDepth { key_index: k, depth_raw: 300 });
            let mut f = self.fw();
            let v = f.ram[0][usize::from(k)];
            if v != VUOTA {
                f.premuti.insert(v[2]);
                f.scritti.push(v[2]);
            }
        }
        fn lascia(&self, k: u8) {
            {
                let mut f = self.fw();
                let v = f.ram[0][usize::from(k)];
                if v != VUOTA {
                    f.premuti.remove(&v[2]);
                }
            }
            self.1.evento(&VendorEvent::KeyDepth { key_index: k, depth_raw: 0 });
        }
        /// Il firmware salva la configurazione e ricarica la tabella dalla flash.
        fn ricarica(&self) {
            {
                let mut f = self.fw();
                f.ram = f.flash[usize::from(f.profilo)];
            }
            self.1.evento(&VendorEvent::SettingsAck { started: false });
        }
        fn cambia_profilo(&self, p: u8) {
            self.fw().profilo = p;
            self.ricarica();
        }
        /// Un altro client rimappa un tasto e salva: in flash va TUTTA la tabella.
        fn rimappa(&self, k: u8, v: Voce) -> bool {
            {
                let mut f = self.fw();
                if f.bloccato {
                    return false;
                }
                let p = usize::from(f.profilo);
                f.ram[0][usize::from(k)] = v;
                f.flash[p] = f.ram;
                f.salvataggi += 1;
                f.dal_salvataggio = Some(Instant::now());
            }
            self.ricarica();
            true
        }
        fn zitto(&self, k: u8) -> bool {
            (0..LAYER).all(|l| self.fw().ram[l][usize::from(k)] == VUOTA)
        }
        fn intatta(&self) -> bool {
            let f = self.fw();
            f.ram == f.flash[usize::from(f.profilo)]
        }
    }

    impl Tastiera for Finta {
        async fn profilo(&self) -> Result<u8, String> {
            sleep(Duration::from_millis(20)).await;
            if self.fw().errore { Err("staccata".into()) } else { Ok(self.fw().profilo) }
        }
        async fn pagina(&self, p: u8, l: u8, pg: u8) -> Result<Vec<u8>, String> {
            sleep(Duration::from_millis(20)).await;
            let f = self.fw();
            let da = usize::from(pg) * 16;
            Ok(f.flash[usize::from(p)][usize::from(l)][da..da + 16].concat())
        }
        async fn scrivi(&self, p: u8, k: u8, l: u8, v: Voce, salva: bool) -> Result<(), String> {
            sleep(Duration::from_millis(1)).await;
            let agguato = self.fw().agguato.take();
            let (prima, dopo) = match agguato {
                Some((true, f)) => (Some(f), None),
                Some((false, f)) => (None, Some(f)),
                None => (None, None),
            };
            if let Some(f) = prima {
                f(self);
            }
            {
                let mut f = self.fw();
                if f.errore {
                    return Err("staccata".into());
                }
                f.ram[usize::from(l)][usize::from(k)] = v;
                f.scritture.push((k, l, v));
                if salva {
                    assert!(!f.bloccato, "salvataggio a keymap bloccato");
                    f.flash[usize::from(p)] = f.ram;
                    f.salvataggi += 1;
                }
            }
            if let Some(f) = dopo {
                f(self);
            }
            Ok(())
        }
        async fn corse(&self) -> Result<Vec<u16>, String> {
            sleep(Duration::from_millis(40)).await;
            let mut c: Vec<u16> = (0..TASTI as u8).map(|k| self.1.corsa(k)).collect();
            if let Some((k, raw)) = self.fw().corsa_vera {
                c[usize::from(k)] = raw;
            }
            let premuto = self.fw().premuto_durante_la_lettura.take();
            if let Some(k) = premuto {
                self.premi(k);
            }
            sleep(Duration::from_millis(40)).await;
            Ok(c)
        }
        fn blocca(&self, si: bool) {
            self.fw().bloccato = si;
        }
        fn dal_salvataggio(&self) -> Option<Duration> {
            self.fw().dal_salvataggio.map(|t| t.elapsed())
        }
    }

    fn avvia(t: &Finta) -> Silenziatore {
        avvia_con(t, Diario(None))
    }
    fn avvia_con(t: &Finta, d: Diario) -> Silenziatore {
        let (s, f) = Silenziatore::con(t.clone(), t.1.clone(), d);
        tokio::spawn(f);
        s
    }
    fn wa() -> BTreeSet<u8> {
        BTreeSet::from([W, A])
    }
    async fn pausa(ms: u64) {
        sleep(Duration::from_millis(ms)).await;
    }
    fn batti(t: &Finta, k: u8) -> Vec<u8> {
        let prima = t.fw().scritti.len();
        t.premi(k);
        t.lascia(k);
        t.fw().scritti[prima..].to_vec()
    }

    #[tokio::test(start_paused = true)]
    async fn zittisce_senza_toccare_la_flash_e_poi_ripristina() {
        let t = Finta::nuova();
        let s = avvia(&t);
        let flash = t.fw().flash;
        s.imposta(wa()).await.unwrap();
        assert_eq!(s.quanti(), 2);
        assert!(t.zitto(W) && t.zitto(A), "anche lo step di A sul layer 1");
        assert!(batti(&t, W).is_empty());
        assert_eq!(t.fw().flash, flash);
        assert_eq!(t.fw().salvataggi, 0);
        s.imposta(BTreeSet::new()).await.unwrap();
        assert!(t.intatta());
        assert!(!t.fw().bloccato);
        assert_eq!(batti(&t, W), vec![HID_W]);
        assert_eq!(s.quanti(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn un_tasto_premuto_si_zittisce_solo_al_rilascio() {
        let t = Finta::nuova();
        let s = avvia(&t);
        t.premi(W);
        s.imposta(wa()).await.unwrap();
        assert!(!t.zitto(W) && t.zitto(A));
        pausa(500).await;
        assert!(!t.zitto(W));
        t.lascia(W);
        assert!(t.fw().premuti.is_empty(), "W non deve restare incastrato");
        pausa(50).await;
        assert!(t.zitto(W));
        assert!(batti(&t, W).is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn la_corsa_si_rilegge_senza_perdere_gli_eventi_nel_frattempo() {
        // W era già premuto quando lo stream era spento: nessun evento l'ha detto
        let t = Finta::nuova();
        let s = avvia(&t);
        t.fw().premuti.insert(HID_W);
        t.fw().corsa_vera = Some((W, 300));
        s.imposta(wa()).await.unwrap();
        assert!(!t.zitto(W) && t.zitto(A));
        t.fw().corsa_vera = None;
        t.lascia(W);
        assert!(t.fw().premuti.is_empty());
        pausa(50).await;
        assert!(t.zitto(W));
        // W premuto a metà lettura: la lettura (a riposo) è più vecchia dell'evento
        let t = Finta::nuova();
        let s = avvia(&t);
        t.fw().premuto_durante_la_lettura = Some(W);
        s.imposta(wa()).await.unwrap();
        assert!(!t.zitto(W), "è premuto: azzerarlo lo incastrerebbe");
        t.lascia(W);
        assert!(t.fw().premuti.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn una_pressione_a_cavallo_della_scrittura_non_si_incastra() {
        for prima in [true, false] {
            for tocco_breve in [true, false] {
                let t = Finta::nuova();
                let s = avvia(&t);
                t.fw().agguato = Some((prima, Box::new(move |t: &Finta| {
                    t.premi(W);
                    if tocco_breve && !prima {
                        t.lascia(W);
                    }
                })));
                s.imposta(BTreeSet::from([W])).await.unwrap();
                if !tocco_breve || prima {
                    pausa(30).await;
                    t.lascia(W);
                }
                assert!(t.fw().premuti.is_empty(), "prima={prima} breve={tocco_breve}: tasto incastrato");
                pausa(600).await;
                assert!(t.zitto(W), "prima={prima} breve={tocco_breve}: alla fine deve essere zitto");
                assert!(batti(&t, W).is_empty());
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn dopo_una_ricarica_della_configurazione_torna_zitto() {
        let t = Finta::nuova();
        let s = avvia(&t);
        s.imposta(wa()).await.unwrap();
        for _ in 0..5 {
            t.ricarica();
            assert!(!t.zitto(W));
            pausa(80).await;
            assert!(t.zitto(W) && t.zitto(A));
        }
        // ricarica mentre W è tenuto giù: niente scritture su W finché non torna su
        t.premi(W);
        t.ricarica();
        pausa(300).await;
        assert!(!t.zitto(W) && t.zitto(A));
        t.lascia(W);
        pausa(50).await;
        assert!(t.zitto(W));
        assert!(t.fw().premuti.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn cambio_di_profilo_a_controller_acceso() {
        let t = Finta::nuova();
        let s = avvia(&t);
        s.imposta(wa()).await.unwrap();
        t.cambia_profilo(1);
        pausa(600).await;
        assert!(t.zitto(W));
        s.imposta(BTreeSet::new()).await.unwrap();
        assert!(t.intatta(), "deve tornare la voce del profilo 1, non quella dello 0");
        assert_eq!(t.fw().ram[0][usize::from(W)], [3, 0, 0xE9, 0]);
    }

    #[tokio::test(start_paused = true)]
    async fn cambio_di_profilo_durante_il_ripristino() {
        let t = Finta::nuova();
        let s = avvia(&t);
        s.imposta(wa()).await.unwrap();
        t.fw().agguato = Some((true, Box::new(|t: &Finta| t.cambia_profilo(1))));
        s.imposta(BTreeSet::new()).await.unwrap();
        assert!(t.intatta());
    }

    #[tokio::test(start_paused = true)]
    async fn nessuno_salva_il_keymap_finche_ci_sono_tasti_zitti() {
        let t = Finta::nuova();
        let s = avvia(&t);
        s.imposta(wa()).await.unwrap();
        assert!(!t.rimappa(3, [0, 0, 0x29, 0]), "va rifiutato");
        // La UI sospende, rimappa W, riprende.
        s.sospendi().await.unwrap();
        assert!(t.intatta() && !t.fw().bloccato);
        assert!(t.rimappa(W, [0, 0, 0x52, 0]));
        let t0 = Instant::now();
        s.riprendi().await.unwrap();
        assert!(t0.elapsed() >= Duration::from_millis(1400), "aspetta la fine del salvataggio");
        assert!(t.zitto(W) && t.zitto(A));
        assert_eq!(t.fw().flash[0][0][usize::from(W)], [0, 0, 0x52, 0]);
        assert_eq!(t.fw().flash[0][0][usize::from(A)], [0, 0, HID_A, 0]);
        s.imposta(BTreeSet::new()).await.unwrap();
        assert!(t.intatta());
        assert_eq!(batti(&t, W), vec![0x52]);
    }

    #[tokio::test(start_paused = true)]
    async fn una_sospensione_dimenticata_scade() {
        let t = Finta::nuova();
        let s = avvia(&t);
        s.imposta(wa()).await.unwrap();
        s.sospendi().await.unwrap();
        assert!(!t.zitto(W));
        pausa(21_000).await;
        assert!(t.zitto(W) && t.fw().bloccato);
    }

    #[tokio::test(start_paused = true)]
    async fn un_salvataggio_sfuggito_al_blocco_viene_riparato() {
        let t = Finta::nuova();
        let s = avvia(&t);
        let buona = t.fw().flash;
        s.imposta(wa()).await.unwrap();
        {
            let mut f = t.fw();
            f.flash[0] = f.ram; // i tasti zittiti finiti in flash
        }
        s.imposta(BTreeSet::new()).await.unwrap();
        assert_eq!(t.fw().flash, buona);
        assert!(t.intatta());
        assert_eq!(t.fw().salvataggi, 1);
    }

    #[tokio::test(start_paused = true)]
    async fn scollegamento_con_ram_viva_o_persa() {
        for ram_viva in [true, false] {
            for spento_nel_frattempo in [true, false] {
                let t = Finta::nuova();
                let s = avvia(&t);
                s.imposta(wa()).await.unwrap();
                t.1.collega(false);
                pausa(50).await;
                assert_eq!(s.quanti(), 0);
                if spento_nel_frattempo {
                    s.imposta(BTreeSet::new()).await.unwrap();
                }
                if !ram_viva {
                    let mut f = t.fw();
                    f.ram = f.flash[0];
                }
                t.1.collega(true);
                pausa(800).await;
                if spento_nel_frattempo {
                    assert!(t.intatta(), "ram_viva={ram_viva}");
                    assert!(!t.fw().bloccato);
                } else {
                    assert!(t.zitto(W) && t.zitto(A), "ram_viva={ram_viva}");
                }
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn un_driver_chiuso_male_ripristina_al_riavvio() {
        let file = std::env::temp_dir().join(format!("m1c-silenzio-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let t = Finta::nuova();
        {
            let (s, f) = Silenziatore::con(t.clone(), t.1.clone(), Diario(Some(file.clone())));
            let h = tokio::spawn(f);
            s.imposta(wa()).await.unwrap();
            assert!(file.exists());
            h.abort(); // il driver muore qui
        }
        assert!(t.zitto(W));
        t.fw().bloccato = false; // il nuovo processo parte senza blocco
        let s = avvia_con(&t, Diario(Some(file.clone())));
        t.1.collega(true);
        pausa(800).await;
        assert!(t.intatta());
        assert!(!file.exists() && !t.fw().bloccato);
        assert_eq!(s.quanti(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn con_l_elenco_rovinato_si_ripristinano_tutti() {
        let file = std::env::temp_dir().join(format!("m1c-silenzio-rotto-{}.json", std::process::id()));
        let t = Finta::nuova();
        {
            let (s, f) = Silenziatore::con(t.clone(), t.1.clone(), Diario(Some(file.clone())));
            let h = tokio::spawn(f);
            s.imposta(wa()).await.unwrap();
            h.abort();
        }
        assert!(t.zitto(W));
        std::fs::write(&file, "[14,").unwrap();
        t.fw().bloccato = false;
        let _s = avvia_con(&t, Diario(Some(file.clone())));
        t.1.collega(true);
        pausa(20_000).await;
        assert!(t.intatta());
        assert!(!file.exists() && !t.fw().bloccato);
        assert!(t.fw().scritture.iter().all(|(k, _, _)| *k != 65), "il tasto Fn non si tocca mai");
    }

    #[tokio::test(start_paused = true)]
    async fn il_tasto_fn_non_si_tocca_e_gli_errori_si_riprovano() {
        let t = Finta::nuova();
        let s = avvia(&t);
        s.imposta(BTreeSet::from([65, W])).await.unwrap();
        assert!(t.fw().scritture.iter().all(|(k, _, _)| *k != 65));
        s.imposta(BTreeSet::new()).await.unwrap();
        assert!(t.fw().scritture.iter().all(|(k, _, _)| *k != 65));
        // un errore non lascia le cose a metà
        t.fw().errore = true;
        assert!(s.imposta(wa()).await.is_err());
        t.fw().errore = false;
        pausa(1000).await;
        assert!(t.zitto(W) && t.zitto(A));
        t.fw().errore = true;
        assert!(s.imposta(BTreeSet::new()).await.is_err());
        t.fw().errore = false;
        pausa(1000).await;
        assert!(t.intatta() && !t.fw().bloccato);
    }

    #[tokio::test(start_paused = true)]
    async fn cambiare_l_elenco_tocca_solo_le_differenze() {
        let t = Finta::nuova();
        let s = avvia(&t);
        s.imposta(wa()).await.unwrap();
        t.fw().scritture.clear();
        s.imposta(BTreeSet::from([W])).await.unwrap();
        assert!(t.fw().scritture.iter().all(|(k, _, _)| *k == A));
        assert!(t.zitto(W) && !t.zitto(A));
        assert_eq!(batti(&t, A), vec![HID_A]);
    }
}
