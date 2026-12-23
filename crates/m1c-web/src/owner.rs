//! Owner task del transport (WEBDRIVER-PLAN.md §4).
//!
//! Un solo thread possiede il transport m1c-transport: niente accessi
//! concorrenti all'hidraw dal lato protocollo. I servizi gRPC parlano con lei
//! tramite mailbox (comandi) e broadcast (eventi connesso/disconnesso).
//!
//! Per W1: discovery → apertura → `DeviceEntry` cache → polling di salute ogni
//! ~2 s (pulito, con riconnessione automatica). I comandi esposti sono il
//! minimo banale che il transport offre già: send feature / read feature 64 B.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use m1c_transport::{
    ChecksumType, DeviceDiscovery, HidDiscovery, TimestampedEvent, Transport, VendorEvent,
};
use tokio::sync::broadcast;
use tracing::{debug, info, warn};

use crate::traffic::{self, TrafficLog};

/// Timeout di attesa sulla mailbox: 5 ms. Era 50 ms, troppi per la vista
/// live delle profondità; ora gli eventi vendor sono drenati con try_recv a
/// ogni giro della mailbox.
const MAILBOX_POLL: Duration = Duration::from_millis(5);
/// Intervallo del controllo di salute (~2 s), misurato con `Instant` e
/// indipendente dai risvegli della mailbox (che ora sono ogni 5 ms).
const HEALTH_EVERY: Duration = Duration::from_secs(2);
/// Attesa tra send e read in `Transact` (vedi il commento nel ramo Transact).
const QUERY_DELAY: Duration = Duration::from_millis(20);
/// Pausa tra un tentativo di discovery e il successivo.
const RETRY_EVERY: Duration = Duration::from_secs(2);
/// Finestra di correlazione send→read sul percorso driver (come hid_svc).
const CORR_WINDOW: Duration = Duration::from_millis(800);

/// SET_MAGNETISM_REPORT: accende (`1`) o spegne (`0`) lo stream di profondità.
pub const CMD_PROFONDITA: u8 = 0x1B;
/// SET_KEYMATRIX: il byte 4 del payload è il flag "salva in flash".
const CMD_KEYMAP: u8 = 0x0A;

/// Voce di dispositivo esposta ai servizi gRPC (indipendente dai proto).
#[derive(Debug, Clone)]
pub struct DeviceEntry {
    /// Chiave percorso nel formato del protocollo vendor, replicata dal vecchio
    /// driver: `vid-pid-usage_page-usage-interface@/dev/hidrawN` (la webapp
    /// splitta su `-` e usa le prime 5 parti; il suffisso `@…` distingue i
    /// dispositivi con stesso VID:PID).
    pub path_key: String,
    /// ID dispositivo dal firmware (GET_USB_VERSION 0x8F), 0 se ignoto.
    pub device_id: i32,
    pub vid: u16,
    pub pid: u16,
    pub is_dongle: bool,
    pub is_online: bool,
    pub battery: u32,
}

/// Eventi di stato in broadcast ai servizi gRPC.
#[derive(Debug, Clone)]
pub enum OwnerEvent {
    Connected(DeviceEntry),
    Disconnected(DeviceEntry),
}

/// Comandi verso l'owner task.
pub enum OwnerCmd {
    /// Snapshot corrente della lista dispositivi.
    Snapshot(tokio::sync::oneshot::Sender<Vec<DeviceEntry>>),
    /// Send feature report: `cmd` + payload, con checksum a cura del transport.
    SendReport {
        cmd: u8,
        data: Vec<u8>,
        checksum: ChecksumType,
        /// Se presente, il comando parte solo se la sessione di connessione è
        /// ancora questa (controllato nel thread owner, subito prima dell'invio).
        session: Option<u64>,
        reply: tokio::sync::oneshot::Sender<Result<(), String>>,
    },
    /// Read feature report (64 B, report id rimosso dal transport).
    ReadReport {
        reply: tokio::sync::oneshot::Sender<Result<Vec<u8>, String>>,
    },
    /// Transazione atomica: send + flush + read NELLO STESSO turno della
    /// mailbox (nessun altro comando può infilarsi in mezzo). Serve alle
    /// query della nuova UI (`op: "query"` di ui/API.md).
    Transact {
        cmd: u8,
        data: Vec<u8>,
        checksum: ChecksumType,
        reply: tokio::sync::oneshot::Sender<Result<Vec<u8>, String>>,
    },
    /// Una presa in più (`true`) o in meno sullo stream di profondità.
    Profondita(bool),
    /// Riaccende lo stream se serve ancora a qualcuno (dopo uno `0x1B 0`
    /// arrivato per una strada che non passa da qui).
    RiaffermaProfondita,
}

/// Presa sullo stream di profondità: finché ne esiste almeno una la tastiera
/// manda la corsa dei tasti; si rilascia da sola quando viene lasciata cadere.
/// Così il controller non si ferma quando si chiude l'ultima scheda della UI, e
/// viceversa. L'owner la riaccende da sé dopo un ricollegamento o un risveglio.
pub struct PresaProfondita {
    tx: mpsc::Sender<OwnerCmd>,
}

impl Drop for PresaProfondita {
    fn drop(&mut self) {
        let _ = self.tx.send(OwnerCmd::Profondita(false));
    }
}

/// Handle clonabile verso l'owner task.
#[derive(Clone)]
pub struct DeviceOwner {
    tx: mpsc::Sender<OwnerCmd>,
    events: broadcast::Sender<OwnerEvent>,
    /// Eventi di profondità tasto `(indice, depth_raw)`, per la vista live
    /// della nuova UI. Capacità alta: il firmware può mandare a 1 kHz.
    depth: broadcast::Sender<(u8, u16)>,
    /// Sessione di connessione: cambia a ogni collegamento e scollegamento.
    session: Arc<AtomicU64>,
    /// Transport aperto in questo momento: serve SOLO per iscriversi ai suoi
    /// eventi (`eventi_vendor`), i comandi passano sempre dalla mailbox.
    corrente: Arc<Mutex<Option<Arc<dyn Transport>>>>,
}

impl DeviceOwner {
    /// Avvia il thread owner.
    pub fn spawn(traffic: TrafficLog) -> Self {
        let (tx, rx) = mpsc::channel::<OwnerCmd>();
        let (events, _) = broadcast::channel(16);
        let (depth, _) = broadcast::channel(4096);
        let ev = events.clone();
        let dp = depth.clone();
        let session = Arc::new(AtomicU64::new(0));
        let ss = session.clone();
        let corrente = Arc::new(Mutex::new(None));
        let cc = corrente.clone();
        std::thread::Builder::new()
            .name("m1c-web-owner".into())
            .spawn(move || run(rx, ev, dp, traffic, ss, cc))
            .expect("spawn owner thread");
        Self { tx, events, depth, session, corrente }
    }

    /// Tiene acceso lo stream di profondità finché la presa resta in vita.
    pub fn tieni_profondita(&self) -> PresaProfondita {
        let _ = self.tx.send(OwnerCmd::Profondita(true));
        PresaProfondita { tx: self.tx.clone() }
    }

    /// Vedi [`OwnerCmd::RiaffermaProfondita`].
    pub fn riafferma_profondita(&self) {
        let _ = self.tx.send(OwnerCmd::RiaffermaProfondita);
    }

    /// Eventi vendor direttamente dal thread che legge la tastiera, `None` se
    /// non è collegata. Per chi ha bisogno di latenza bassa (controller): il
    /// giro della mailbox aggiunge fino a 5 ms, 20 durante una query. Il canale
    /// si chiude allo scollegamento: ci si reiscrive al prossimo `Connected`.
    pub fn eventi_vendor(&self) -> Option<broadcast::Receiver<TimestampedEvent>> {
        self.corrente.lock().unwrap().as_ref()?.subscribe_events()
    }

    /// Sessione di connessione corrente (cambia a ogni collegamento/scollegamento).
    pub fn session(&self) -> u64 {
        self.session.load(Ordering::SeqCst)
    }

    /// Come `send_report`, ma il comando parte solo se la tastiera è ancora
    /// quella della sessione `session` (nessun ricollegamento nel frattempo).
    pub async fn send_report_in_session(
        &self,
        cmd: u8,
        data: Vec<u8>,
        checksum: ChecksumType,
        session: u64,
    ) -> Result<(), String> {
        let (rtx, rrx) = tokio::sync::oneshot::channel();
        self.tx
            .send(OwnerCmd::SendReport { cmd, data, checksum, session: Some(session), reply: rtx })
            .map_err(|_| "owner offline".to_string())?;
        rrx.await.map_err(|_| "owner offline".to_string())?
    }

    /// Iscriversi agli eventi connesso/disconnesso.
    pub fn subscribe(&self) -> broadcast::Receiver<OwnerEvent> {
        self.events.subscribe()
    }

    /// Iscriversi agli eventi di profondità tasto `(indice, depth_raw)`.
    pub fn subscribe_depth(&self) -> broadcast::Receiver<(u8, u16)> {
        self.depth.subscribe()
    }

    /// Lista dispositivi corrente (vuota se la tastiera non è connessa).
    pub async fn snapshot(&self) -> Vec<DeviceEntry> {
        let (rtx, rrx) = tokio::sync::oneshot::channel();
        if self.tx.send(OwnerCmd::Snapshot(rtx)).is_err() {
            return Vec::new();
        }
        rrx.await.unwrap_or_default()
    }

    /// Invia un comando (send feature 64 B) alla tastiera.
    pub async fn send_report(
        &self,
        cmd: u8,
        data: Vec<u8>,
        checksum: ChecksumType,
    ) -> Result<(), String> {
        let (rtx, rrx) = tokio::sync::oneshot::channel();
        self.tx
            .send(OwnerCmd::SendReport { cmd, data, checksum, session: None, reply: rtx })
            .map_err(|_| "owner offline".to_string())?;
        rrx.await.map_err(|_| "owner offline".to_string())?
    }

    /// Legge la risposta (read feature 64 B).
    pub async fn read_report(&self) -> Result<Vec<u8>, String> {
        let (rtx, rrx) = tokio::sync::oneshot::channel();
        self.tx
            .send(OwnerCmd::ReadReport { reply: rtx })
            .map_err(|_| "owner offline".to_string())?;
        rrx.await.map_err(|_| "owner offline".to_string())?
    }

    /// Transazione atomica send + flush + read: la risposta alla query è letta
    /// nello stesso turno della mailbox del send, senza altri comandi in mezzo.
    pub async fn transact(
        &self,
        cmd: u8,
        data: Vec<u8>,
        checksum: ChecksumType,
    ) -> Result<Vec<u8>, String> {
        let (rtx, rrx) = tokio::sync::oneshot::channel();
        self.tx
            .send(OwnerCmd::Transact { cmd, data, checksum, reply: rtx })
            .map_err(|_| "owner offline".to_string())?;
        rrx.await.map_err(|_| "owner offline".to_string())?
    }
}

/// Ciclo di vita dell'owner: ricerca → connesso → (scollegata) → ricerca…
fn run(
    rx: mpsc::Receiver<OwnerCmd>,
    events: broadcast::Sender<OwnerEvent>,
    depth: broadcast::Sender<(u8, u16)>,
    traffic: TrafficLog,
    session: Arc<AtomicU64>,
    corrente: Arc<Mutex<Option<Arc<dyn Transport>>>>,
) {
    // Prese attive sullo stream di profondità (UI, controller): sopravvivono
    // agli scollegamenti.
    let mut prese: usize = 0;
    loop {
        // ---- fase di ricerca: nessun transport finché la tastiera non appare
        let (transport, entry) = match discover() {
            Some(found) => found,
            None => {
                // Intanto servizio la mailbox con risposte "non connessa".
                match rx.recv_timeout(RETRY_EVERY) {
                    Ok(OwnerCmd::Snapshot(reply)) => {
                        let _ = reply.send(Vec::new());
                    }
                    Ok(OwnerCmd::SendReport { reply, .. }) => {
                        let _ = reply.send(Err("tastiera non connessa".into()));
                    }
                    Ok(OwnerCmd::ReadReport { reply }) => {
                        let _ = reply.send(Err("tastiera non connessa".into()));
                    }
                    Ok(OwnerCmd::Transact { reply, .. }) => {
                        let _ = reply.send(Err("tastiera non connessa".into()));
                    }
                    Ok(OwnerCmd::Profondita(su)) => conta_presa(&mut prese, su),
                    Ok(OwnerCmd::RiaffermaProfondita) => {}
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        info!("tastiera non trovata (riprovo ogni 2 s…)");
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
                continue;
            }
        };

        info!(
            vid = format!("{:04x}", entry.vid),
            pid = format!("{:04x}", entry.pid),
            id = entry.device_id,
            path = %entry.path_key,
            "tastiera trovata: transport aperto"
        );
        session.fetch_add(1, Ordering::SeqCst);
        *corrente.lock().unwrap() = Some(transport.clone());
        // Accensione dello stream non riuscita: si riprova a ogni controllo di salute.
        let mut da_riaccendere = prese > 0 && !accendi_profondita(&transport, true);
        let _ = events.send(OwnerEvent::Connected(entry.clone()));

        // ---- fase connessa: mailbox + polling di salute ogni ~2 s
        let mut gone = false;
        // Eventi del transport (profondità tasti e altri vendor event): il
        // receiver viene drenato con try_recv a ogni giro della mailbox, così
        // il live della UI non aspetta il timeout.
        let mut vendor_events = transport.subscribe_events();
        // Ultimo controllo di salute, misurato col clock (la mailbox si
        // risveglia ora ogni 5 ms: i tick non sono più un contatore adatto).
        let mut last_health = Instant::now();
        // istanza hidapi riusata per i check di salute (vedi keyboard_alive);
        // None = la creazione è fallita: si salta il check, come prima
        let mut health_api: Option<hidapi::HidApi> = hidapi::HidApi::new().ok();
        // Ultimo send del percorso driver, per correlare il read successivo.
        let mut last_send: Option<(Vec<u8>, Instant)> = None;
        while !gone {
            match rx.recv_timeout(MAILBOX_POLL) {
                Ok(OwnerCmd::Snapshot(reply)) => {
                    let _ = reply.send(vec![entry.clone()]);
                }
                Ok(OwnerCmd::SendReport { cmd, data, checksum, session: atteso, reply }) => {
                    if let Some(atteso) = atteso {
                        if atteso != session.load(Ordering::SeqCst) {
                            let _ = reply.send(Err(
                                "tastiera ricollegata nel frattempo: comando annullato".into(),
                            ));
                            continue;
                        }
                    }
                    // Un client ha finito con la profondità, ma serve ancora a
                    // qualcun altro (controller, altra scheda): resta accesa.
                    if cmd == CMD_PROFONDITA && data.first() == Some(&0) && prese > 0 {
                        let _ = reply.send(Ok(()));
                        continue;
                    }
                    if let Err(e) = controlla_salvataggio(cmd, &data) {
                        let _ = reply.send(Err(e));
                        continue;
                    }
                    let mut frame = Vec::with_capacity(data.len() + 1);
                    frame.push(cmd);
                    frame.extend_from_slice(&data);
                    let res = transport
                        .send_report(cmd, &data, checksum)
                        .and_then(|_| transport.send_flush())
                        .map_err(|e| e.to_string());
                    match &res {
                        Ok(()) => {
                            last_send = Some((frame.clone(), Instant::now()));
                            // 0x0D/0x0E (spettro audio / colore schermo) arrivano
                            // in streaming a ~30 Hz dalle luci reattive: non si
                            // registrano i successi, altrimenti il log cresce
                            // senza fine. Gli errori restano registrati.
                            if !matches!(cmd, 0x0D | 0x0E) {
                                traffic.log("driver_send", &entry.path_key, &frame, None);
                            }
                        }
                        Err(e) => {
                            traffic.log(
                                "driver_send",
                                &entry.path_key,
                                &frame,
                                Some(format!("errore: {e}")),
                            );
                        }
                    }
                    let _ = reply.send(res);
                }
                Ok(OwnerCmd::ReadReport { reply }) => {
                    let res = transport.read_report().map_err(|e| e.to_string());
                    match &res {
                        Ok(data) => {
                            let correlated = last_send
                                .as_ref()
                                .filter(|(_, at)| at.elapsed() < CORR_WINDOW)
                                .map(|(sent, at)| (sent.clone(), at.elapsed()));
                            match correlated {
                                Some((sent, age)) => {
                                    let ep = traffic::equal_prefix(&sent, data);
                                    let got_status = data
                                        .get(1)
                                        .map(|b| format!("{b:#04x}"))
                                        .unwrap_or_default();
                                    traffic.log_with(
                                        "driver_correlate",
                                        &entry.path_key,
                                        data,
                                        Some(format!(
                                            "read-back di send dopo {} ms: prefisso uguale {ep}/{} byte",
                                            age.as_millis(),
                                            sent.len().min(data.len())
                                        )),
                                        vec![
                                            ("sent", traffic::render_hex(&sent)),
                                            ("equal_prefix", ep.to_string()),
                                            ("got_status", got_status),
                                        ],
                                    );
                                }
                                None => traffic.log("driver_read", &entry.path_key, data, None),
                            }
                            last_send = None;
                        }
                        Err(e) => {
                            traffic.log(
                                "driver_read",
                                &entry.path_key,
                                &[],
                                Some(format!("errore: {e}")),
                            );
                        }
                    }
                    let _ = reply.send(res);
                }
                Ok(OwnerCmd::Transact { cmd, data, checksum, reply }) => {
                    if let Err(e) = controlla_salvataggio(cmd, &data) {
                        let _ = reply.send(Err(e));
                        continue;
                    }
                    let mut frame = Vec::with_capacity(data.len() + 1);
                    frame.push(cmd);
                    frame.extend_from_slice(&data);
                    // send + flush, con lo stesso logging di SendReport
                    let sent = transport
                        .send_report(cmd, &data, checksum)
                        .and_then(|_| transport.send_flush())
                        .map_err(|e| e.to_string());
                    if let Err(e) = &sent {
                        traffic.log(
                            "driver_send",
                            &entry.path_key,
                            &frame,
                            Some(format!("errore: {e}")),
                        );
                        let _ = reply.send(Err(e.clone()));
                    } else {
                        traffic.log("driver_send", &entry.path_key, &frame, None);
                        last_send = Some((frame.clone(), Instant::now()));
                        // Il firmware prepara la risposta nel buffer EP0 in
                        // qualche ms: letto subito dopo il send restituisce
                        // ancora il contenuto precedente (misurato il
                        // 2026-12-19 con 0xE5: a +0 ms dati vecchi, a +20 ms
                        // dati corretti per ogni sub/pagina).
                        std::thread::sleep(QUERY_DELAY);
                        // read-back atomico: lo logs come driver_correlate,
                        // il send è di appena (stesso turno della mailbox)
                        let res = transport.read_report().map_err(|e| e.to_string());
                        match &res {
                            Ok(data) => {
                                let ep = traffic::equal_prefix(&frame, data);
                                traffic.log_with(
                                    "driver_correlate",
                                    &entry.path_key,
                                    data,
                                    Some("read-back atomico di transact (query UI)".into()),
                                    vec![
                                        ("sent", traffic::render_hex(&frame)),
                                        ("equal_prefix", ep.to_string()),
                                    ],
                                );
                                last_send = None;
                            }
                            Err(e) => {
                                traffic.log(
                                    "driver_read",
                                    &entry.path_key,
                                    &[],
                                    Some(format!("errore: {e}")),
                                );
                            }
                        }
                        let _ = reply.send(res);
                    }
                }
                Ok(OwnerCmd::Profondita(su)) => {
                    let prima = prese;
                    conta_presa(&mut prese, su);
                    if (prima == 0) != (prese == 0) {
                        da_riaccendere = !accendi_profondita(&transport, prese > 0);
                    }
                }
                Ok(OwnerCmd::RiaffermaProfondita) => {
                    if prese > 0 {
                        da_riaccendere = !accendi_profondita(&transport, true);
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            }

            // Inoltra gli eventi vendor disponibili (KeyDepth per la vista
            // live): try_recv svuota il canale senza bloqueo.
            if let Some(rx_events) = vendor_events.as_mut() {
                loop {
                    match rx_events.try_recv() {
                        Ok(ev) => match ev.event {
                            VendorEvent::KeyDepth { key_index, depth_raw } => {
                                let _ = depth.send((key_index, depth_raw));
                            }
                            // Al risveglio il firmware non manda più la corsa.
                            VendorEvent::Wake if prese > 0 => {
                                da_riaccendere = !accendi_profondita(&transport, true);
                            }
                            // Cavo staccato: controllo di salute subito, senza
                            // aspettare i 2 s del giro normale.
                            VendorEvent::ReadError => {
                                last_health = last_health.checked_sub(HEALTH_EVERY).unwrap_or(last_health);
                            }
                            _ => {}
                        },
                        // Lagged: gli eventi persi si ignorano, si riparte da
                        // quelli successivi.
                        Err(broadcast::error::TryRecvError::Lagged(_)) => continue,
                        // Closed: il transport non manda più eventi.
                        Err(broadcast::error::TryRecvError::Closed) => {
                            vendor_events = None;
                            break;
                        }
                        Err(broadcast::error::TryRecvError::Empty) => break,
                    }
                }
            }

            // Salute solo ogni ~2 s: `keyboard_alive` ri-enumera tutti i
            // device HID via udev e non deve girare a ogni risveglio della
            // mailbox (era il colpevole del ~20% di CPU costante).
            if last_health.elapsed() >= HEALTH_EVERY {
                last_health = Instant::now();
                let alive = match health_api.as_mut() {
                    Some(api) => keyboard_alive(&transport, api),
                    None => true, // come prima: senza enumerazione non si dichiara la disconnessione
                };
                if !alive {
                    warn!("tastiera scollegata (hidraw non risponde più)");
                    gone = true;
                } else if da_riaccendere && prese > 0 {
                    da_riaccendere = !accendi_profondita(&transport, true);
                }
            }
        }

        *corrente.lock().unwrap() = None;
        let _ = transport.close();
        session.fetch_add(1, Ordering::SeqCst);
        let _ = events.send(OwnerEvent::Disconnected(entry));
        info!("ripresa della ricerca tra 2 s…");
        std::thread::sleep(RETRY_EVERY);
    }
}

/// Ultimo controllo sul keymap, nello stesso thread che invia: con dei tasti
/// silenziati un salvataggio scriverebbe in flash anche quelli (vedi silence.rs).
fn controlla_salvataggio(cmd: u8, data: &[u8]) -> Result<(), String> {
    if cmd == CMD_KEYMAP && data.get(4) == Some(&1) {
        if traffic::keymap_bloccato() {
            return Err(traffic::MOTIVO_KEYMAP_BLOCCATO.into());
        }
        traffic::nota_salvataggio_keymap();
    }
    Ok(())
}

fn conta_presa(prese: &mut usize, su: bool) {
    *prese = if su { *prese + 1 } else { prese.saturating_sub(1) };
}

/// `0x1B 1/0`; `false` se l'invio non è riuscito. Se la tastiera è staccata se ne
/// accorge il controllo di salute, e al ricollegamento lo stream si riaccende.
fn accendi_profondita(transport: &Arc<dyn Transport>, su: bool) -> bool {
    let res = transport
        .send_report(CMD_PROFONDITA, &[u8::from(su)], ChecksumType::Bit7)
        .and_then(|_| transport.send_flush());
    match &res {
        Ok(()) => debug!("stream di profondità {}", if su { "acceso" } else { "spento" }),
        Err(e) => warn!("stream di profondità non commutato: {e}"),
    }
    res.is_ok()
}

/// Discovery + apertura. Preferenza assoluta per la first-class device del
/// piano (§7.1): M1 V5 TMR wired `38ee:0040`; in mancanza, il miglior
/// candidato responsivo secondo la ordinazione di `probe_devices`.
fn discover() -> Option<(Arc<dyn Transport>, DeviceEntry)> {
    let discovery = HidDiscovery::new();
    let probed = match discovery.probe_devices() {
        Ok(p) => p,
        Err(e) => {
            debug!("discovery fallita: {e}");
            return None;
        }
    };
    if probed.is_empty() {
        return None;
    }

    let chosen = probed
        .iter()
        .find(|p| p.responsive && p.device.info.vid == 0x38ee && p.device.info.pid == 0x0040)
        .or_else(|| probed.iter().find(|p| p.responsive))
        .unwrap_or(&probed[0]);

    let transport = match discovery.open_device(&chosen.device) {
        Ok(t) => t,
        Err(e) => {
            warn!("apertura del dispositivo fallita: {e}");
            return None;
        }
    };

    let info = &chosen.device.info;
    let entry = DeviceEntry {
        path_key: make_path_key(info),
        device_id: chosen.device_id.map(|id| id as i32).unwrap_or(0),
        vid: info.vid,
        pid: info.pid,
        is_dongle: info.is_dongle,
        is_online: true,
        battery: 100,
    };
    Some((transport, entry))
}

/// Salute: l'handle hidraw risponde ancora E il device è ancora sul bus.
/// Enumerazione hidapi diretta (silenziosa): usare la discovery di
/// m1c-transport loggherebbe ogni 2 s e non è modificabile. L'istanza HidApi
/// è riusata (creata una volta): riedificárne una ogni check enumererebbe
/// tutto udev bloccando la mailbox dei comandi gRPC.
fn keyboard_alive(transport: &Arc<dyn Transport>, api: &mut hidapi::HidApi) -> bool {
    if !transport.is_connected() {
        return false;
    }
    let path = transport.device_info().device_path.clone();
    match api.refresh_devices() {
        Ok(()) => api
            .device_list()
            .any(|d| d.path().to_string_lossy() == path),
        // Se l'enumerazione fallisce non dichiariamo la disconnessione.
        Err(_) => true,
    }
}

/// Chiave percorso nel formato del vecchio driver
/// `vid-pid-usage_page-usage-interface@device_path` (vendor = 0xFFFF/0x02).
fn make_path_key(info: &m1c_transport::TransportDeviceInfo) -> String {
    let usage_page = 0xFFFF_u16;
    let usage = 0x02_u16;
    let interface = match info.transport_type {
        m1c_transport::TransportType::Bluetooth => 0,
        m1c_transport::TransportType::HidWired | m1c_transport::TransportType::HidDongle => 1,
        _ => 0,
    };
    format!(
        "{:04x}-{:04x}-{:04x}-{:04x}-{}@{}",
        info.vid, info.pid, usage_page, usage, interface, info.device_path
    )
}
