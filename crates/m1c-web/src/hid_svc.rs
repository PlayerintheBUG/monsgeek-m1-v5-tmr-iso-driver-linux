//! `hid.HidService` su 127.0.0.1:3838 — la via principale della webapp in
//! modalità "proto" (IoT SDK).
//!
//! Dal bundle della webapp (`index.*.js`): dopo l'handshake IotManager (6015)
//! la webapp fa la discovery dei dispositivi via `StartDeviceMonitoring`
//! (prima risposta `ClientInfo`, poi `DeviceEventList`) e **tutto** l'I/O
//! dispositivo passa da qui: `SendFeatureReport`/`GetFeatureReport` (frame da
//! 64 B già costruiti lato JS, es. `[0x8F]` per GET_USB_VERSION) e `Write`
//! (poll BT). Senza questo servizio la webapp resta appesa su "Checking
//! Device". In W1 quindi: discovery + pass-through raw via hidapi (ioctl
//! sincroni, nessuna correlazione di protocollo), come nel vecchio driver,
//! che usa handle hidapi separati dal transport.
//!
//! Dettagli wire replicati dal vecchio driver (`hid_service_grpc.rs`):
//!   - `GetFeatureReport`: la risposta DEVE includere il report id iniziale
//!     (lo strips la webapp da sola); alcune versioni del firmware (M1 V5
//!     TMR) espongono un feature report a 65 byte → se il kernel risponde
//!     EOVERFLOW sul buffer da 64, si riprova con buffer più grande e si tronca.
//!   - `LockDevice`: i filtri della webapp non controllano interface_number.

use std::collections::{HashMap, HashSet};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::Stream;
use tokio::sync::broadcast;
use tonic::{Request, Response, Status};
use tracing::{debug, info, warn};

use crate::owner::{DeviceOwner, CMD_PROFONDITA};
use crate::traffic::{self, TrafficLog};

/// Finestra entro cui un `get_feature_report` è considerato read-back del
/// `send_feature_report` che lo ha preceduto (correlazione W2).
const CORR_WINDOW: Duration = Duration::from_millis(800);
/// Rate-limit dei report di input nel log, **per (percorso, tipo di report)**:
/// gli heartbeat `05 0f` (~10 Hz) collassano in una riga al secondo senza
/// ingoiare i report live `05 1b …`, che hanno una chiave propria.
const INPUT_RL: Duration = Duration::from_millis(1000);

/// Send recente, per correlare il read-back successivo.
struct LastSend {
    path: String,
    frame: Vec<u8>,
    at: Instant,
}

pub mod hid {
    tonic::include_proto!("hid");
}

pub use hid::hid_service_server::{HidService, HidServiceServer};
pub use hid::*;

/// Un dispositivo hidraw come enumerato da hidapi.
#[derive(Debug, Clone)]
pub struct RawHidDevice {
    /// Percorso canonico hidapi (stabile tra le aperture).
    pub path: String,
    pub vendor_id: u16,
    pub product_id: u16,
    pub product_string: Option<String>,
    pub manufacturer_string: Option<String>,
    pub interface_number: i32,
    pub usage_page: u16,
    pub usage: u16,
    pub release_number: u16,
    pub serial_number: Option<String>,
}

impl RawHidDevice {
    fn to_proto(&self, locked_by: u64) -> HidDevice {
        HidDevice {
            path: self.path.clone(),
            vendor_id: self.vendor_id as u32,
            product_id: self.product_id as u32,
            product_string: self.product_string.clone(),
            manufacturer_string: self.manufacturer_string.clone(),
            interface_number: Some(self.interface_number),
            usage_page: self.usage_page as u32,
            usage: self.usage as u32,
            locked_by_client_id: locked_by,
            release_number: self.release_number as u32,
            serial_number: self.serial_number.clone(),
        }
    }
}

fn probe_all(api: &mut hidapi::HidApi) -> Vec<RawHidDevice> {
    let _ = api.refresh_devices();
    api.device_list()
        .map(|d| RawHidDevice {
            path: d.path().to_string_lossy().to_string(),
            vendor_id: d.vendor_id(),
            product_id: d.product_id(),
            product_string: d.product_string().map(|s| s.to_string()),
            manufacturer_string: d.manufacturer_string().map(|s| s.to_string()),
            interface_number: d.interface_number(),
            usage_page: d.usage_page(),
            usage: d.usage(),
            release_number: d.release_number(),
            serial_number: d.serial_number().map(|s| s.to_string()),
        })
        .collect()
}

/// Matching dei filtri speculare al ricontrollo client-side della webapp,
/// senza interface_number (la M1 V5 mette l'interfaccia vendor feature sulla
/// porta USB 1 mentre i filtri dell'app dicono 2).
fn filter_matches(f: &DeviceFilter, d: &RawHidDevice) -> bool {
    if let Some(v) = f.vendor_id {
        if d.vendor_id as u32 != v {
            return false;
        }
    }
    if let Some(p) = f.product_id {
        if d.product_id as u32 != p {
            return false;
        }
    }
    if let Some(up) = f.usage_page {
        if d.usage_page as u32 != up {
            return false;
        }
    }
    if let Some(u) = f.usage {
        if d.usage as u32 != u {
            return false;
        }
    }
    true
}

fn apply_filters(filters: &[DeviceFilter], list: &[RawHidDevice]) -> Vec<RawHidDevice> {
    if filters.is_empty() {
        return list.to_vec();
    }
    list.iter()
        .filter(|d| filters.iter().any(|f| filter_matches(f, d)))
        .cloned()
        .collect()
}

pub struct HidServiceState {
    inner: Arc<Inner>,
}

struct Inner {
    api: Mutex<hidapi::HidApi>,
    /// Handle aperti, per percorso canonico.
    open: Mutex<HashMap<String, Arc<tokio::sync::Mutex<hidapi::HidDevice>>>>,
    /// path → client_id che detiene il lock.
    locks: Mutex<HashMap<String, u64>>,
    /// session_id → client_id (riempito da StartDeviceMonitoring).
    sessions: Mutex<HashMap<String, u64>>,
    /// Broadcast dello snapshot completo dei dispositivi a ogni hotplug.
    events: broadcast::Sender<Arc<Vec<RawHidDevice>>>,
    /// Logger del traffico (JSONL) per W2.
    traffic: TrafficLog,
    /// Ultimo send per percorso, per la correlazione con il read-back.
    last_send: Mutex<Option<LastSend>>,
    /// Rate-limit dei report di input: (path, tipo) → (ultimo log, scarti).
    input_rl: Mutex<HashMap<(String, u16), (Instant, u64)>>,
    /// Solo per avvisarlo dei comandi mandati da qui, che ha un handle suo.
    owner: DeviceOwner,
}

impl Inner {
    /// I comandi di questo servizio non passano dall'owner, quindi l'ultimo
    /// controllo sul salvataggio del keymap si ripete qui, subito prima di
    /// inviare: aprire il dispositivo può richiedere tempo, e intanto il
    /// controller può aver silenziato dei tasti.
    fn prima_di_inviare(&self, frame: &[u8]) -> Result<(), Status> {
        if traffic::salva_keymap(frame) {
            if traffic::keymap_bloccato() {
                return Err(Status::failed_precondition(traffic::MOTIVO_KEYMAP_BLOCCATO));
            }
            traffic::nota_salvataggio_keymap();
        }
        Ok(())
    }

    /// La webapp ufficiale spegne la profondità quando ha finito: se serve
    /// ancora al controller o alla nostra UI va riaccesa.
    fn dopo_l_invio(&self, frame: &[u8]) {
        let body = if frame.first() == Some(&0) { &frame[1..] } else { frame };
        if body.first() == Some(&CMD_PROFONDITA) && body.get(1) == Some(&0) {
            self.owner.riafferma_profondita();
        }
    }
}

impl HidServiceState {
    pub fn new(traffic: TrafficLog, owner: DeviceOwner) -> Result<Self, String> {
        let api = hidapi::HidApi::new().map_err(|e| e.to_string())?;
        let (events, _) = broadcast::channel(32);
        Ok(Self {
            inner: Arc::new(Inner {
                api: Mutex::new(api),
                open: Mutex::new(HashMap::new()),
                locks: Mutex::new(HashMap::new()),
                sessions: Mutex::new(HashMap::new()),
                events,
                traffic,
                last_send: Mutex::new(None),
                input_rl: Mutex::new(HashMap::new()),
                owner,
            }),
        })
    }

    /// Consuma l'eventuale send pendente se questo get è il suo read-back
    /// (stesso percorso, entro `CORR_WINDOW`).
    fn take_correlation(&self, path: &str) -> Option<(Vec<u8>, Duration)> {
        let mut ls = self.inner.last_send.lock().unwrap();
        match ls.as_ref() {
            Some(l) if l.path == path && l.at.elapsed() < CORR_WINDOW => {
                let frame = l.frame.clone();
                let age = l.at.elapsed();
                *ls = None;
                Some((frame, age))
            }
            _ => None,
        }
    }

    /// Registra un report di input rispettando il rate-limit per (percorso,
    /// tipo di report): gli heartbeat di stato non affollano il log e non
    /// mangiano più le righe degli altri report. Funzione libera perché gli
    /// stream di listen la chiamano via `Arc<Inner>` clonato.
    fn note_input(inner: &Arc<Inner>, path: &str, data: &[u8]) {
        let key = traffic::input_rl_key(data);
        let (suppressed, do_log) = {
            let mut rl = inner.input_rl.lock().unwrap();
            let now = Instant::now();
            match rl.get_mut(&(path.to_string(), key)) {
                Some((last, sup)) if now.duration_since(*last) < INPUT_RL => {
                    *sup += 1;
                    (0, false)
                }
                Some((last, sup)) => {
                    let s = *sup;
                    *last = now;
                    *sup = 0;
                    (s, true)
                }
                None => {
                    rl.insert((path.to_string(), key), (now, 0));
                    (0, true)
                }
            }
        };
        if do_log {
            let note = (suppressed > 0).then(|| format!("{suppressed} report soppressi"));
            inner.traffic.log("input", path, data, note);
        }
    }

    /// Poll hidraw ogni 2 s e broadcast dello snapshot sui cambiamenti: più
    /// semplice e affidabile quanto basta per l'hotplug della tastiera.
    pub fn spawn_monitor(&self) {
        let inner = Arc::clone(&self.inner);
        tokio::spawn(async move {
            let mut last: HashSet<String> = HashSet::new();
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let list = {
                    let mut api = match inner.api.lock() {
                        Ok(g) => g,
                        Err(_) => continue,
                    };
                    probe_all(&mut api)
                };
                let paths: HashSet<String> = list.iter().map(|d| d.path.clone()).collect();
                if paths != last {
                    debug!("hid: hotplug, {} dispositivo/i hidraw", list.len());
                    last = paths;
                    let _ = inner.events.send(Arc::new(list));
                }
            }
        });
    }

    /// Apre il device per percorso canonico, con fallback sul nome del nodo
    /// `hidrawN` finale (così anche i percorsi in stile /dev risolvono).
    async fn open_by_path(
        &self,
        path: &str,
    ) -> Result<Arc<tokio::sync::Mutex<hidapi::HidDevice>>, Status> {
        if let Some(dev) = self.inner.open.lock().unwrap().get(path) {
            return Ok(Arc::clone(dev));
        }

        let target = {
            let mut api = self
                .inner
                .api
                .lock()
                .map_err(|_| Status::internal("hidapi poisoned"))?;
            let _ = api.refresh_devices();
            let want = path.rsplit('/').next().unwrap_or(path).to_string();
            let info = api
                .device_list()
                .find(|d| {
                    d.path().to_string_lossy() == path
                        || d.path()
                            .to_string_lossy()
                            .rsplit('/')
                            .next()
                            .map(|n| n == want)
                            .unwrap_or(false)
                })
                .cloned();
            match info {
                Some(info) => Some(
                    info.open_device(&api)
                        .map_err(|e| Status::internal(format!("apertura {path} fallita: {e}")))?,
                ),
                None => None,
            }
        };

        let target = target
            .ok_or_else(|| Status::not_found(format!("dispositivo hidraw non trovato: {path}")))?;

        let handle = Arc::new(tokio::sync::Mutex::new(target));
        self.inner
            .open
            .lock()
            .unwrap()
            .insert(path.to_string(), Arc::clone(&handle));
        Ok(handle)
    }
}

/// Sessione in stile "fresh install", stessa forma di iot_manager.
fn fresh_ids() -> (u64, String) {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    (nanos as u64, format!("linux-{nanos}"))
}

#[tonic::async_trait]
impl HidService for HidServiceState {
    type StartDeviceMonitoringStream =
        Pin<Box<dyn Stream<Item = Result<MonitoringResponse, Status>> + Send>>;

    async fn start_device_monitoring(
        &self,
        request: Request<StartDeviceMonitoringRequest>,
    ) -> Result<Response<Self::StartDeviceMonitoringStream>, Status> {
        let filters = request.into_inner().filters;
        let (client_id, session_id) = fresh_ids();
        self.inner
            .sessions
            .lock()
            .unwrap()
            .insert(session_id.clone(), client_id);
        info!(
            "hid: start_device_monitoring ({} filtro/i), sessione {}",
            filters.len(),
            session_id
        );

        let initial = {
            let mut api = self
                .inner
                .api
                .lock()
                .map_err(|_| Status::internal("hidapi poisoned"))?;
            apply_filters(&filters, &probe_all(&mut api))
        };
        info!("hid: invio {} dispositivo/i iniziale/i", initial.len());
        for d in &initial {
            info!(
                "hid:   - {:04x}:{:04x} usage={:04x}/{:04x} iface={} path={}",
                d.vendor_id, d.product_id, d.usage_page, d.usage, d.interface_number, d.path
            );
        }

        let mut rx = self.inner.events.subscribe();
        let initial_paths: HashSet<String> = initial.iter().map(|d| d.path.clone()).collect();

        let stream = async_stream::try_stream! {
            // 1. Prima risposta: ClientInfo (la webapp fissa clientId/sessionId).
            yield MonitoringResponse {
                response: Some(monitoring_response::Response::ClientInfo(ClientInfo {
                    client_id,
                    session_id: session_id.clone(),
                })),
            };

            // 2. Snapshot iniziale come eventi CONNECT.
            if !initial.is_empty() {
                yield MonitoringResponse {
                    response: Some(monitoring_response::Response::DeviceEventList(
                        DeviceEventList {
                            events: initial
                                .iter()
                                .map(|d| DeviceEvent {
                                    event_type: device_event::EventType::Connect as i32,
                                    device: Some(d.to_proto(0)),
                                })
                                .collect(),
                        },
                    )),
                };
            }

            // 3. Diff hotplug (poll broadcast del monitor ogni 2 s).
            let mut sent = initial_paths;
            loop {
                match rx.recv().await {
                    Ok(list) => {
                        let matching = apply_filters(&filters, &list);
                        let now: HashSet<String> =
                            matching.iter().map(|d| d.path.clone()).collect();
                        let mut events = Vec::new();
                        for d in matching.iter().filter(|d| !sent.contains(&d.path)) {
                            events.push(DeviceEvent {
                                event_type: device_event::EventType::Connect as i32,
                                device: Some(d.to_proto(0)),
                            });
                        }
                        for gone in sent.difference(&now) {
                            events.push(DeviceEvent {
                                event_type: device_event::EventType::Disconnect as i32,
                                device: Some(HidDevice {
                                    path: gone.clone(),
                                    ..Default::default()
                                }),
                            });
                        }
                        if events.is_empty() {
                            continue;
                        }
                        sent = now;
                        yield MonitoringResponse {
                            response: Some(monitoring_response::Response::DeviceEventList(
                                DeviceEventList { events },
                            )),
                        };
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        };

        Ok(Response::new(Box::pin(stream)))
    }

    async fn write(&self, request: Request<WriteRequest>) -> Result<Response<Empty>, Status> {
        let msg = request.into_inner();
        debug!("hid: write path={} len={}", msg.path, msg.data.len());
        // Scritture: denylist + whitelist W3 (gli output report portano comandi).
        match traffic::write_verdict(&msg.data) {
            traffic::WriteVerdict::Denylisted(reason) | traffic::WriteVerdict::Malformed(reason) => {
                self.inner
                    .traffic
                    .log("blocked", &msg.path, &msg.data, Some(reason.to_string()));
                if traffic::blocking_enabled() {
                    return Err(Status::permission_denied(format!(
                        "m1c-web: comando bloccato ({reason})"
                    )));
                }
                warn!("hid: write {} CONSENTITO con M1C_WEB_UNSAFE ({reason})", msg.path);
            }
            traffic::WriteVerdict::OutsideWhitelist => {
                self.inner.traffic.log(
                    "blocked",
                    &msg.path,
                    &msg.data,
                    Some("fuori whitelist W3 (da analizzare prima di consentire)".to_string()),
                );
                if traffic::blocking_enabled() {
                    return Err(Status::permission_denied(
                        "m1c-web: scrittura fuori whitelist (opcode non verificato)",
                    ));
                }
                warn!("hid: write {} CONSENTITO con M1C_WEB_UNSAFE (fuori whitelist)", msg.path);
            }
            traffic::WriteVerdict::Allowed => {}
        }
        let dev = self.open_by_path(&msg.path).await?;
        self.inner.prima_di_inviare(&msg.data)?;
        let n = {
            let d = dev.lock().await;
            d.write(&msg.data)
                .map_err(|e| Status::internal(format!("hid write fallita: {e}")))?
        };
        self.inner.dopo_l_invio(&msg.data);
        self.inner
            .traffic
            .log("write", &msg.path, &msg.data, Some(format!("{n} byte scritti")));
        debug!("hid: scritti {n} byte");
        Ok(Response::new(Empty {}))
    }

    async fn get_feature_report(
        &self,
        request: Request<FeatureReportRequest>,
    ) -> Result<Response<FeatureReportResponse>, Status> {
        let msg = request.into_inner();
        debug!(
            "hid: get_feature_report path={} len={} first={:#04x}",
            msg.path,
            msg.data.len(),
            msg.data.first().copied().unwrap_or(0)
        );
        let dev = self.open_by_path(&msg.path).await?;
        let mut buf = msg.data;
        if buf.is_empty() {
            return Err(Status::invalid_argument("richiesta feature report vuota"));
        }
        // Il read-back del send precedente (se c'è) va preso PRIMA di leggere.
        let pending = self.take_correlation(&msg.path);
        // Alcuni modelli (es. M1 V5 TMR) espongono un feature report a 65 byte
        // (report id + 64 di payload): la webapp ne chiede 64 e il kernel
        // risponde EOVERFLOW. Si riprova una volta con buffer più grande e si
        // tronca alla lunghezza letta. (Replicato dal vecchio driver.)
        let n = {
            let d = dev.lock().await;
            match d.get_feature_report(&mut buf) {
                Ok(n) => n,
                Err(first_err) => {
                    let mut big = vec![0u8; 4096];
                    big[0] = buf[0];
                    match d.get_feature_report(&mut big) {
                        Ok(n) => {
                            buf = big;
                            n
                        }
                        Err(e) => {
                            self.inner.traffic.log(
                                "get",
                                &msg.path,
                                &buf,
                                Some(format!("errore: {first_err} / retry: {e}")),
                            );
                            return Err(Status::internal(format!(
                                "hid get_feature_report fallita: {first_err} / retry: {e}"
                            )));
                        }
                    }
                }
            }
        };
        let got = &buf[..n];
        match pending {
            Some((sent, age)) => {
                let ep = traffic::equal_prefix(&sent, got);
                let got_status = got.get(1).map(|b| format!("{b:#04x}")).unwrap_or_default();
                self.inner.traffic.log_with(
                    "correlate",
                    &msg.path,
                    got,
                    Some(format!(
                        "read-back di send dopo {} ms: prefisso uguale {ep}/{} byte",
                        age.as_millis(),
                        sent.len().min(n)
                    )),
                    vec![
                        ("sent", traffic::render_hex(&sent)),
                        ("equal_prefix", ep.to_string()),
                        ("got_status", got_status),
                    ],
                );
            }
            None => self.inner.traffic.log("get", &msg.path, got, None),
        }
        debug!(
            "hid: get_feature_report → {n} byte: {:02x?}",
            &buf[..n.min(20)]
        );
        Ok(Response::new(FeatureReportResponse {
            // Buffer grezzo INCLUSO il report id iniziale: lo toglie la webapp.
            data: buf[..n].to_vec(),
        }))
    }

    async fn send_feature_report(
        &self,
        request: Request<FeatureReportRequest>,
    ) -> Result<Response<Empty>, Status> {
        let msg = request.into_inner();
        debug!(
            "hid: send_feature_report path={} len={} first={:#04x}",
            msg.path,
            msg.data.len(),
            msg.data.first().copied().unwrap_or(0)
        );
        // Scritture: denylist catastrofici + whitelist W3. Un opcode nuovo
        // (es. il futuro remap) finisce bloccato nel log invece che a firmware.
        match traffic::write_verdict(&msg.data) {
            traffic::WriteVerdict::Denylisted(reason) | traffic::WriteVerdict::Malformed(reason) => {
                self.inner
                    .traffic
                    .log("blocked", &msg.path, &msg.data, Some(reason.to_string()));
                if traffic::blocking_enabled() {
                    return Err(Status::permission_denied(format!(
                        "m1c-web: comando bloccato ({reason})"
                    )));
                }
                warn!(
                    "hid: send_feature_report {} CONSENTITO con M1C_WEB_UNSAFE ({reason})",
                    msg.path
                );
            }
            traffic::WriteVerdict::OutsideWhitelist => {
                self.inner.traffic.log(
                    "blocked",
                    &msg.path,
                    &msg.data,
                    Some("fuori whitelist W3 (da analizzare prima di consentire)".to_string()),
                );
                if traffic::blocking_enabled() {
                    return Err(Status::permission_denied(
                        "m1c-web: scrittura fuori whitelist (opcode non verificato)",
                    ));
                }
                warn!(
                    "hid: send_feature_report {} CONSENTITO con M1C_WEB_UNSAFE (fuori whitelist)",
                    msg.path
                );
            }
            traffic::WriteVerdict::Allowed => {}
        }
        let dev = self.open_by_path(&msg.path).await?;
        // Eco-verify (W3): il firmware ri-echoa i SET accettati (log W2).
        // 0x65 per-tasto (flag=0): eco provata → mismatch = errore, così il
        // "salvataggio fantasma" del vecchio driver muore. Pagine (flag=1) e
        // 0x1B: eco non ancora osservata direttamente → solo log (W3.5).
        let body = if msg.data.first() == Some(&0x00) {
            &msg.data[1..]
        } else {
            &msg.data[..]
        };
        let cmd = body.first().copied().unwrap_or(0);
        let flag = body.get(2).copied().unwrap_or(0);
        let (verify, hard) = match cmd {
            0x65 => (true, flag == 0x00),
            0x1B => (true, false),
            // Keymap: eco non osservata, solo log (il frame arriva dalla
            // webapp ufficiale, formato catturato il 2026-12-11).
            0x0A => (true, false),
            // SET_LEDPARAM/SLEDPARAM: eco attesa (cmd o cmd|0x80), solo log.
            0x07 | 0x08 => (true, false),
            _ => (false, false),
        };
        enum Echo {
            None,
            Got(Vec<u8>),
            Failed(String),
        }
        self.inner.prima_di_inviare(&msg.data)?;
        let (sent, echo) = {
            let d = dev.lock().await;
            let sent = d.send_feature_report(&msg.data);
            let echo = match (&sent, verify) {
                (Ok(()), true) => {
                    let mut vbuf = vec![0u8; 128];
                    vbuf[0] = msg.data.first().copied().unwrap_or(0);
                    match d.get_feature_report(&mut vbuf) {
                        Ok(n) => Echo::Got(vbuf[..n].to_vec()),
                        Err(e) => Echo::Failed(e.to_string()),
                    }
                }
                _ => Echo::None,
            };
            (sent, echo)
        };
        match sent {
            Ok(()) => {
                self.inner.dopo_l_invio(&msg.data);
                *self.inner.last_send.lock().unwrap() = Some(LastSend {
                    path: msg.path.clone(),
                    frame: msg.data.clone(),
                    at: Instant::now(),
                });
                self.inner.traffic.log("send", &msg.path, &msg.data, None);
            }
            Err(e) => {
                self.inner.traffic.log(
                    "send",
                    &msg.path,
                    &msg.data,
                    Some(format!("errore: {e}")),
                );
                return Err(Status::internal(format!(
                    "hid send_feature_report fallita: {e}"
                )));
            }
        }
        match echo {
            Echo::Got(ref got) => {
                let ok = traffic::echo_matches(&msg.data, got);
                let prefix = traffic::echo_prefix(&msg.data, got);
                self.inner.traffic.log_with(
                    "verify",
                    &msg.path,
                    got,
                    Some(format!(
                        "eco del SET {cmd:#04x} (flag {flag}): {}",
                        if ok {
                            "confermata".to_string()
                        } else {
                            "NON combacia".to_string()
                        }
                    )),
                    vec![
                        ("echo_ok", ok.to_string()),
                        ("equal_prefix", prefix.to_string()),
                        ("hard", hard.to_string()),
                    ],
                );
                if hard && !ok && traffic::blocking_enabled() {
                    return Err(Status::internal(
                        "m1c-web: il firmware non ha confermato il SET (eco diversa dal frame inviato)",
                    ));
                }
                if hard && !ok {
                    warn!("hid: eco mismatch CONSENTITO con M1C_WEB_UNSAFE");
                }
            }
            Echo::Failed(e) => {
                self.inner.traffic.log(
                    "verify",
                    &msg.path,
                    &[],
                    Some(format!("lettura d'eco fallita dopo SET {cmd:#04x}: {e}")),
                );
                if hard && traffic::blocking_enabled() {
                    return Err(Status::internal(
                        "m1c-web: lettura d'eco fallita dopo il SET (conferma non ottenibile)",
                    ));
                }
            }
            Echo::None => {}
        }
        Ok(Response::new(Empty {}))
    }

    type ListenToReportsStream = Pin<Box<dyn Stream<Item = Result<InputReport, Status>> + Send>>;

    async fn listen_to_reports(
        &self,
        request: Request<ListenToReportsRequest>,
    ) -> Result<Response<Self::ListenToReportsStream>, Status> {
        let msg = request.into_inner();
        info!("hid: listen_to_reports path={}", msg.path);
        let dev = self.open_by_path(&msg.path).await?;
        let inner = Arc::clone(&self.inner);

        // Pass-through grezzo dei report di input: la webapp li parsa da sé
        // (in WebHID fa la stessa cosa sui report grezzi).
        let stream = async_stream::try_stream! {
            let mut buf = [0u8; 1024];
            loop {
                let n = {
                    let d = dev.lock().await;
                    match d.read_timeout(&mut buf, 50) {
                        Ok(n) => n,
                        Err(e) => {
                            debug!("hid: read error: {e}");
                            0
                        }
                    }
                };
                if n > 0 {
                    HidServiceState::note_input(&inner, &msg.path, &buf[..n]);
                    yield InputReport {
                        data: buf[..n].to_vec(),
                    };
                } else {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        };
        Ok(Response::new(Box::pin(stream)))
    }

    type ListenManyReportsStream =
        Pin<Box<dyn Stream<Item = Result<InputReportWithPath, Status>> + Send>>;

    async fn listen_many_reports(
        &self,
        request: Request<ListenManyReportsRequest>,
    ) -> Result<Response<Self::ListenManyReportsStream>, Status> {
        let msg = request.into_inner();
        info!("hid: listen_many_reports paths={:?}", msg.paths);

        let mut handles = Vec::new();
        for path in &msg.paths {
            match self.open_by_path(path).await {
                Ok(h) => handles.push((path.clone(), h)),
                Err(e) => warn!("hid: listen_many_reports: {e}"),
            }
        }
        let inner = Arc::clone(&self.inner);

        let stream = async_stream::try_stream! {
            let mut buf = [0u8; 1024];
            loop {
                let mut got = false;
                for (path, dev) in &handles {
                    let n = {
                        let d = dev.lock().await;
                        match d.read_timeout(&mut buf, 50) {
                            Ok(n) => n,
                            Err(_) => 0,
                        }
                    };
                    if n > 0 {
                        HidServiceState::note_input(&inner, path, &buf[..n]);
                        got = true;
                        yield InputReportWithPath {
                            data: buf[..n].to_vec(),
                            path: path.clone(),
                        };
                    }
                }
                if !got {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        };
        Ok(Response::new(Box::pin(stream)))
    }

    async fn lock_device(
        &self,
        request: Request<LockDeviceRequest>,
    ) -> Result<Response<LockDeviceResponse>, Status> {
        let msg = request.into_inner();
        info!("hid: lock_device path={} sessione={}", msg.path, msg.session_id);
        let client_id = self
            .inner
            .sessions
            .lock()
            .unwrap()
            .get(&msg.session_id)
            .copied()
            .unwrap_or(0);
        let mut locks = self.inner.locks.lock().unwrap();
        if let Some(&existing) = locks.get(&msg.path) {
            if existing == client_id && client_id != 0 {
                return Ok(Response::new(LockDeviceResponse {
                    success: true,
                    message: String::new(),
                }));
            }
            return Ok(Response::new(LockDeviceResponse {
                success: false,
                message: "Dispositivo già bloccato da un altro client".into(),
            }));
        }
        locks.insert(msg.path, client_id);
        Ok(Response::new(LockDeviceResponse {
            success: true,
            message: String::new(),
        }))
    }

    async fn unlock_device(
        &self,
        request: Request<UnlockDeviceRequest>,
    ) -> Result<Response<UnlockDeviceResponse>, Status> {
        let msg = request.into_inner();
        info!("hid: unlock_device path={}", msg.path);
        let removed = self.inner.locks.lock().unwrap().remove(&msg.path).is_some();
        Ok(Response::new(UnlockDeviceResponse {
            success: removed,
            message: String::new(),
        }))
    }

    async fn get_version(
        &self,
        _request: Request<Empty>,
    ) -> Result<Response<VersionResponse>, Status> {
        Ok(Response::new(VersionResponse {
            base_version: "0.1.8".into(),
            git_hash: String::new(),
            full_version: "0.1.8".into(),
        }))
    }

    async fn shutdown(
        &self,
        _request: Request<ShutdownRequest>,
    ) -> Result<Response<ShutdownResponse>, Status> {
        // La webapp lo chiama quando crede che ci sia un helper Windows vecchio;
        // fermarsi davvero danneggerebbe solo l'utente.
        info!("hid: shutdown richiesto — ignorato");
        Ok(Response::new(ShutdownResponse {
            message: "hid service: shutdown ignorato su linux".into(),
        }))
    }

    async fn kill_process_on_port(
        &self,
        request: Request<KillProcessOnPortRequest>,
    ) -> Result<Response<KillProcessOnPortResponse>, Status> {
        let port = request.into_inner().port;
        warn!("hid: kill_process_on_port({port}) ignorata");
        Ok(Response::new(KillProcessOnPortResponse {
            success: true,
            message: format!("hid service: kill_process_on_port({port}) ignorata"),
            killed_processes: Vec::new(),
        }))
    }
}
