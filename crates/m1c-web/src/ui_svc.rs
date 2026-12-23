//! Nuova UI (`ui/API.md`): file statici + WebSocket su 127.0.0.1:8090
//! (porta configurabile con `M1C_UI_PORT`, cartella statici con `UI_DIR`).
//!
//! Il protocollo JSON è volutamente sottile: il backend non conosce la
//! semantica dei comandi, applica però le stesse protezioni dei servizi gRPC
//! (`traffic::write_verdict`: denylist + whitelist + validazione `0x65`) e
//! logga tutto in `web-traffic.jsonl`.
//!
//! - client → server: `query` (send+read atomici via `owner.transact`),
//!   `set` (send via `owner.send_report`), `status`, `depth_stream`,
//!   `reactive` (luci reattive "musica"/"colore schermo") e `reactive_status`.
//! - server → client: risposte con `id`, eventi `device` (a ogni connessione
//!   WS e a ogni OwnerEvent) ed eventi `depth` coalescati ogni ~16 ms.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Request, State};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use futures::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::{broadcast, mpsc};
use tokio::task::JoinHandle;
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;
use tracing::warn;

use m1c_transport::ChecksumType;

use crate::calibration::{Calibrazione, Fase};
use crate::controller::Controller;
use crate::owner::{DeviceEntry, DeviceOwner, OwnerEvent, PresaProfondita};
use crate::reactive::{Modo, Reactive};
use crate::traffic::{self, TrafficLog};

/// Finestra di coalescenza degli eventi di profondità (ui/API.md: al massimo
/// ~60 messaggi/s anche con il firmware a 1 kHz).
const DEPTH_WINDOW: Duration = Duration::from_millis(16);

/// Ritmo massimo degli eventi `controller` (~30 al secondo).
const CONTROLLER_EVERY: Duration = Duration::from_millis(33);

/// Cartella dei file statici della UI: env `UI_DIR`, default `<repo>/ui`.
pub fn ui_dir() -> PathBuf {
    std::env::var("UI_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../ui")))
}

/// Avvia il server HTTP+WS della UI su `addr` (bloccante: di solito in un
/// `tokio::spawn`, come gli altri server di `main.rs`).
pub async fn serve(
    addr: SocketAddr,
    state: UiState,
    dir: PathBuf,
    ports: Vec<String>,
    allowed: Vec<String>,
) -> Result<(), std::io::Error> {
    let app = router(state, dir, ports, allowed);
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await
}

/// Router della UI: `/ws` (WebSocket) + file statici da `dir` (ServeDir non
/// permette path fuori dalla cartella e serve `index.html` per `/`). Il
/// middleware applica gli stessi controlli Host/Origin di `main.rs`: 403,
/// anche sull'upgrade WebSocket.
fn router(state: UiState, dir: PathBuf, ports: Vec<String>, allowed: Vec<String>) -> Router {
    let security = Arc::new(Security { ports, allowed });
    Router::new()
        .route("/ws", get(ws_upgrade))
        // no-cache: file locali e piccoli; dopo un aggiornamento della UI il
        // browser rivalida invece di usare moduli JS vecchi dalla cache.
        .fallback_service(ServeDir::new(dir))
        .layer(SetResponseHeaderLayer::overriding(
            http::header::CACHE_CONTROL,
            http::HeaderValue::from_static("no-cache"),
        ))
        .layer(middleware::from_fn_with_state(security, security_mw))
        .with_state(state)
}

/// Ciò che serve a ogni connessione.
#[derive(Clone)]
pub struct UiState {
    pub owner: DeviceOwner,
    pub traffic: TrafficLog,
    /// Stato delle luci reattive ("musica"/"colore schermo"): vive nel server,
    /// quindi lo streaming continua anche se il browser si chiude.
    pub reactive: Reactive,
    /// Calibrazione della corsa (sequenza 0x1C/0x1E eseguita dal server).
    pub calibration: Calibrazione,
    /// Controller virtuale: anche lui vive nel server.
    pub controller: Controller,
}

/// Inoltro della profondità a UN client. Finché vive tiene acceso lo stream
/// sulla tastiera (`PresaProfondita`); quando cade si ferma tutto da solo.
struct InoltroProfondita {
    task: JoinHandle<()>,
    _presa: PresaProfondita,
}

impl Drop for InoltroProfondita {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Task legati a UNA connessione: finiscono con lei.
#[derive(Default)]
struct Inoltri {
    profondita: Option<InoltroProfondita>,
    controller: Option<JoinHandle<()>>,
}

impl Drop for Inoltri {
    fn drop(&mut self) {
        if let Some(t) = self.controller.take() {
            t.abort();
        }
    }
}

/// Liste ammesse per i controlli Host/Origin (riusi da `main.rs`).
struct Security {
    ports: Vec<String>,
    allowed: Vec<String>,
}

/// Middleware di sicurezza: `Host` loopback sulla porta UI e `Origin` in
/// allowlist, altrimenti 403 (vale anche per la richiesta di upgrade WS).
async fn security_mw(
    State(sec): State<Arc<Security>>,
    req: Request,
    next: Next,
) -> Response {
    let host = req
        .headers()
        .get(http::header::HOST)
        .and_then(|v| v.to_str().ok());
    let origin = req
        .headers()
        .get(http::header::ORIGIN)
        .and_then(|v| v.to_str().ok());
    if !crate::origin_ok(origin, &sec.allowed) {
        warn!("ui: richiesta rifiutata: Origin non autorizzato ({origin:?})");
        return http::StatusCode::FORBIDDEN.into_response();
    }
    if !crate::host_ok(host, &sec.ports) {
        warn!("ui: richiesta rifiutata: Host non di loopback ({host:?})");
        return http::StatusCode::FORBIDDEN.into_response();
    }
    next.run(req).await
}

/// Upgrade del WebSocket `/ws`.
async fn ws_upgrade(State(state): State<UiState>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

/// Una connessione WebSocket: legge i messaggi client, inoltra gli eventi
/// `device` dell'owner e gestisce il task `depth_stream` di QUESTO client.
async fn handle_socket(socket: WebSocket, state: UiState) {
    let (mut sink, mut stream) = socket.split();
    // Tutte le risposte/eventi passano da qui al writer task.
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        while let Some(text) = rx.recv().await {
            if sink.send(Message::Text(text)).await.is_err() {
                break;
            }
        }
    });

    // Stato attuale subito all'apertura + un evento a ogni OwnerEvent.
    let mut events = state.owner.subscribe();
    let snapshot = state.owner.snapshot().await;
    let _ = tx.send(device_event_json(&snapshot));

    let mut inoltri = Inoltri::default();

    loop {
        tokio::select! {
            result = stream.next() => {
                let text = match result {
                    Some(Ok(Message::Text(t))) => t,
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => continue, // binari/ping: ignorati
                    Some(Err(_)) => break,
                };
                handle_client_text(&text, &state, &tx, &mut inoltri).await;
            }
            ev = events.recv() => {
                match ev {
                    Ok(OwnerEvent::Connected(e)) => {
                        let _ = tx.send(json!({
                            "ev": "device", "connected": true, "device_id": e.device_id,
                        }).to_string());
                    }
                    Ok(OwnerEvent::Disconnected(_)) => {
                        let _ = tx.send(json!({
                            "ev": "device", "connected": false,
                        }).to_string());
                    }
                    // Lagged: l'evento successivo risistema lo stato del client.
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    // Owner offline: chiudi la connessione.
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }

    drop(inoltri);
    writer.abort();
}

/// Messaggio client → server del protocollo UI (ui/API.md). Tutti i campi
/// sono opzionali: la validazione semantica sta nel dispatch.
#[derive(Debug, Deserialize)]
struct ClientMsg {
    id: Option<u64>,
    op: Option<String>,
    frame: Option<Vec<u8>>,
    checksum: Option<String>,
    on: Option<bool>,
    /// Modo richiesto dall'op `reactive`: `music`, `screen` o `off`.
    mode: Option<String>,
    /// Durata della fase a riposo per `calibration_start` (ms, 1500..=5000).
    rest_ms: Option<u64>,
    /// Configurazione completa per `controller_set`.
    config: Option<serde_json::Value>,
}

/// Risposta con lo stato della calibrazione: `phase` = idle | rest | press.
fn calibration_json(id: Option<u64>, c: &Calibrazione) -> String {
    let (fase, secondi) = c.stato();
    json!({"id": id, "ok": true, "phase": fase.as_str(), "elapsed": secondi}).to_string()
}

/// Parsing di un messaggio client. Se il JSON è leggibile ma lo schema no,
/// l'`id` viene comunque estratto, così l'errore può ripetere l'id.
fn parse_client_msg(text: &str) -> Result<ClientMsg, (Option<u64>, String)> {
    let value: serde_json::Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(e) => return Err((None, format!("JSON non valido: {e}"))),
    };
    let id = value.get("id").and_then(|v| v.as_u64());
    serde_json::from_value(value).map_err(|e| (id, format!("messaggio non valido: {e}")))
}

/// Converte `"checksum"` del protocollo UI in `ChecksumType`: assente →
/// Bit7 (come `checksum_from_proto` in driver_svc); un valore sconosciuto è un
/// errore, così un refuso nella UI non manda un frame col checksum sbagliato.
fn checksum_from_str(s: Option<&str>) -> Option<ChecksumType> {
    match s {
        None | Some("bit7") => Some(ChecksumType::Bit7),
        Some("bit8") => Some(ChecksumType::Bit8),
        Some("none") => Some(ChecksumType::None),
        Some(_) => None,
    }
}

/// Esito del controllo di un frame in ingresso (`query` o `set`: il verdetto
/// vale per entrambi, come in ui/API.md).
enum Gate {
    /// Frame lecito: si può inviare.
    Pass,
    /// Frame vuoto o più lungo di 64 byte.
    Invalid(String),
    /// Bloccato da `write_verdict`: (messaggio per il client, motivo per il log).
    Blocked(String, String),
}

/// Validazione + whitelist/denylist di un frame UI: le stesse protezioni dei
/// servizi gRPC. Funzione pura (i test non toccano la tastiera).
fn gate_frame(frame: &[u8]) -> Gate {
    if frame.is_empty() {
        return Gate::Invalid("frame vuoto".to_string());
    }
    if frame.len() > 64 {
        return Gate::Invalid("frame più lungo di 64 byte".to_string());
    }
    match traffic::write_verdict(frame) {
        traffic::WriteVerdict::Allowed => Gate::Pass,
        traffic::WriteVerdict::Denylisted(reason) | traffic::WriteVerdict::Malformed(reason) => {
            Gate::Blocked(
                format!("m1c-web: comando bloccato ({reason})"),
                reason.to_string(),
            )
        }
        traffic::WriteVerdict::OutsideWhitelist => Gate::Blocked(
            "m1c-web: scrittura fuori whitelist (opcode non verificato)".to_string(),
            "fuori whitelist W3 (da analizzare prima di consentire)".to_string(),        ),
    }
}

/// Dispatch di un messaggio client: risponde sullo stesso canale degli
/// eventi, attivando/disattivando il task `depth_stream` di questa connessione.
async fn handle_client_text(
    text: &str,
    state: &UiState,
    tx: &mpsc::UnboundedSender<String>,
    inoltri: &mut Inoltri,
) {
    let msg = match parse_client_msg(text) {
        Ok(m) => m,
        Err((id, error)) => {
            let _ = tx.send(err_json(id, &error));
            return;
        }
    };
    let id = msg.id;
    match msg.op.as_deref() {
        Some("query") | Some("set") => {
            let is_query = msg.op.as_deref() == Some("query");
            let Some(frame) = msg.frame.clone() else {
                let _ = tx.send(err_json(id, "frame mancante"));
                return;
            };
            match gate_frame(&frame) {
                Gate::Invalid(error) => {
                    let _ = tx.send(err_json(id, &error));
                }
                Gate::Blocked(error, reason) => {
                    // Stesso logging "blocked" dei servizi gRPC (driver_svc).
                    let path = device_path(&state.owner).await;
                    state
                        .traffic
                        .log("blocked", &path, &frame, Some(reason.clone()));
                    if traffic::blocking_enabled() {
                        let _ = tx.send(blocked_json(id, &error));
                    } else {
                        warn!("ui: frame CONSENTITO con M1C_WEB_UNSAFE ({reason})");
                        send_io_op(state, tx, id, &msg, &frame, is_query).await;
                    }
                }
                Gate::Pass => send_io_op(state, tx, id, &msg, &frame, is_query).await,
            }
        }
        Some("status") => {
            let snapshot = state.owner.snapshot().await;
            let _ = tx.send(status_json(id, &snapshot));
        }
        Some("reactive") => {
            // Luci reattive: avvia il modo richiesto (fermando l'altro) o
            // ferma tutto con "off". Gli errori di setup (PulseAudio assente,
            // portale negato, tastiera staccata) tornano come `error` chiari.
            let Some(modo) = msg.mode.as_deref().and_then(Modo::da_nome) else {
                let _ = tx.send(err_json(id, "mode mancante o sconosciuta (music, screen, off)"));
                return;
            };
            let risultato = if modo == Modo::Off {
                state.reactive.ferma().await;
                Ok(())
            } else {
                state.reactive.avvia(modo).await
            };
            match risultato {
                Ok(()) => {
                    let _ = tx.send(json!({"id": id, "ok": true, "mode": modo.as_str()}).to_string());
                }
                Err(e) => {
                    let _ = tx.send(err_json(id, &e));
                }
            }
        }
        Some("calibration_start") => {
            // Le luci reattive inviano a ~30 Hz: si fermano prima di calibrare.
            state.reactive.ferma().await;
            // Premere tutti i tasti a fondo manderebbe comandi al gioco.
            if let Err(e) = state.controller.spegni().await {
                let _ = tx.send(err_json(id, &e));
                return;
            }
            let r = state.calibration.avvia(msg.rest_ms.unwrap_or(2000)).await;
            let _ = tx.send(match r {
                Ok(()) => calibration_json(id, &state.calibration),
                Err(e) => err_json(id, &e),
            });
        }
        Some("calibration_finish") => {
            let r = state.calibration.termina().await;
            let _ = tx.send(match r {
                Ok(()) => calibration_json(id, &state.calibration),
                Err(e) => err_json(id, &e),
            });
        }
        Some("calibration_status") => {
            let _ = tx.send(calibration_json(id, &state.calibration));
        }
        Some("reactive_status") => {
            let (modo, hz) = state.reactive.stato();
            let _ = tx.send(
                json!({"id": id, "ok": true, "mode": modo.as_str(), "hz": hz}).to_string(),
            );
        }
        Some("depth_stream") => {
            if !msg.on.unwrap_or(false) {
                inoltri.profondita = None;
            } else if inoltri.profondita.is_none() {
                inoltri.profondita = Some(InoltroProfondita {
                    task: tokio::spawn(depth_forward(state.owner.subscribe_depth(), tx.clone())),
                    _presa: state.owner.tieni_profondita(),
                });
            }
            let _ = tx.send(json!({"id": id, "ok": true}).to_string());
        }
        Some("controller_get") => {
            let (config, rev) = state.controller.config();
            let stato = state.controller.stato();
            let _ = tx.send(json!({"id": id, "ok": true, "config": config, "rev": rev, "state": stato}).to_string());
        }
        Some("controller_set") => {
            let r = match msg.config {
                Some(c) => state.controller.imposta(c).await,
                None => Err("config mancante".into()),
            };
            let _ = tx.send(match r {
                Ok((config, rev)) => json!({"id": id, "ok": true, "config": config, "rev": rev}).to_string(),
                Err(e) => err_json(id, &e),
            });
        }
        Some(op @ ("controller_power" | "controller_mouse" | "controller_silence")) => {
            let Some(on) = msg.on else {
                let _ = tx.send(err_json(id, "manca \"on\""));
                return;
            };
            let c = &state.controller;
            let r = match op {
                "controller_power" if on && state.calibration.stato().0 != Fase::Inattiva => {
                    Err("calibrazione in corso".into())
                }
                "controller_power" if on => c.accendi().await,
                "controller_power" => c.spegni().await,
                "controller_mouse" => c.mouse(on),
                _ => c.silenziamento(on).await,
            };
            let _ = tx.send(match r {
                Ok(()) => json!({"id": id, "ok": true, "state": c.stato()}).to_string(),
                Err(e) => err_json(id, &e),
            });
        }
        Some("controller_stream") => {
            if let Some(t) = inoltri.controller.take() {
                t.abort();
            }
            if msg.on.unwrap_or(false) {
                inoltri.controller = Some(tokio::spawn(controller_forward(state.controller.clone(), tx.clone())));
            }
            let _ = tx.send(json!({"id": id, "ok": true}).to_string());
        }
        Some(other) => {
            let _ = tx.send(err_json(id, &format!("op sconosciuta: {other}")));
        }
        None => {
            let _ = tx.send(err_json(id, "op mancante"));
        }
    }
}

/// Invio effective di `query` (transazione atomica) o `set` (solo send),
/// dopo il via libera di `gate_frame`.
async fn send_io_op(
    state: &UiState,
    tx: &mpsc::UnboundedSender<String>,
    id: Option<u64>,
    msg: &ClientMsg,
    frame: &[u8],
    is_query: bool,
) {
    // gate_frame ha già scartato i frame vuoti.
    let Some(&cmd) = frame.first() else {
        let _ = tx.send(err_json(id, "frame vuoto"));
        return;
    };
    let data = frame[1..].to_vec();
    let Some(checksum) = checksum_from_str(msg.checksum.as_deref()) else {
        let _ = tx.send(err_json(id, "checksum sconosciuto (bit7, bit8, none)"));
        return;
    };
    let response = if is_query {
        match state.owner.transact(cmd, data, checksum).await {
            Ok(bytes) => json!({"id": id, "ok": true, "data": bytes}).to_string(),
            Err(e) => err_json(id, &e),
        }
    } else {
        match state.owner.send_report(cmd, data, checksum).await {
            Ok(()) => json!({"id": id, "ok": true}).to_string(),
            Err(e) => err_json(id, &e),
        }
    };
    let _ = tx.send(response);
}

/// Task di inoltro delle profondità per UNA connessione con `depth_stream`
/// on: coalesce per indice tasto e manda al massimo un messaggio ogni 16 ms.
async fn depth_forward(
    mut rx: broadcast::Receiver<(u8, u16)>,
    tx: mpsc::UnboundedSender<String>,
) {
    let mut pending: Vec<(u8, u16)> = Vec::new();
    let mut window = tokio::time::interval(DEPTH_WINDOW);
    loop {
        tokio::select! {
            ev = rx.recv() => {
                match ev {
                    Ok(kd) => pending.push(kd),
                    // Lagged: si ignorano gli eventi persi, si riparte dai nuovi.
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            _ = window.tick() => {
                if !pending.is_empty() {
                    let keys = coalesce_depth(&pending);
                    pending.clear();
                    let _ = tx.send(json!({"ev": "depth", "keys": keys}).to_string());
                }
            }
        }
    }
}

/// Situazione del controller per UNA connessione: subito, poi a ogni cambiamento
/// ma al massimo ogni ~33 ms.
async fn controller_forward(controller: Controller, tx: mpsc::UnboundedSender<String>) {
    let mut ultimo = serde_json::Value::Null;
    let mut ogni = tokio::time::interval(CONTROLLER_EVERY);
    ogni.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ogni.tick().await;
        let mut stato = controller.stato();
        if stato == ultimo {
            continue;
        }
        ultimo = stato.clone();
        stato["ev"] = "controller".into();
        if tx.send(stato.to_string()).is_err() {
            return;
        }
    }
}

/// Coalescenza delle profondità in una finestra: per ogni indice tasto vale
/// l'ultimo valore ricevuto; il risultato è ordinato per indice. Funzione
/// pura (testata).
fn coalesce_depth(events: &[(u8, u16)]) -> Vec<(u8, u16)> {
    let mut last: HashMap<u8, u16> = HashMap::new();
    for &(k, d) in events {
        last.insert(k, d);
    }
    let mut out: Vec<(u8, u16)> = last.into_iter().collect();
    out.sort_unstable();
    out
}

/// Percorso hidraw del dispositivo connesso (per il log "blocked"), o `"ui"`.
async fn device_path(owner: &DeviceOwner) -> String {
    owner
        .snapshot()
        .await
        .first()
        .map(|e| e.path_key.clone())
        .unwrap_or_else(|| "ui".to_string())
}

/// Risposta di errore per un messaggio client.
fn err_json(id: Option<u64>, error: &str) -> String {
    json!({"id": id, "ok": false, "error": error}).to_string()
}

/// Risposta di errore per un frame bloccato (ui/API.md: flag `blocked`).
fn blocked_json(id: Option<u64>, error: &str) -> String {
    json!({"id": id, "ok": false, "error": error, "blocked": true}).to_string()
}

/// Evento `device` con lo stato attuale (all'apertura del WS).
fn device_event_json(snapshot: &[DeviceEntry]) -> String {
    match snapshot.first() {
        Some(e) => json!({
            "ev": "device", "connected": true, "device_id": e.device_id,
        })
        .to_string(),
        None => json!({"ev": "device", "connected": false}).to_string(),
    }
}

/// Risposta a `{"op":"status"}` (ui/API.md).
fn status_json(id: Option<u64>, snapshot: &[DeviceEntry]) -> String {
    match snapshot.first() {
        Some(e) => json!({
            "id": id,
            "ok": true,
            "connected": true,
            "device_id": e.device_id,
            "vid": e.vid,
            "pid": e.pid,
            "path": e.path_key,
        })
        .to_string(),
        None => json!({"id": id, "ok": true, "connected": false}).to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parsing_messaggi_json() {
        // query completa
        let m = parse_client_msg(
            r#"{"id": 1, "op": "query", "frame": [229, 0, 1, 0], "checksum": "bit7"}"#,
        )
        .expect("query valida");
        assert_eq!(m.id, Some(1));
        assert_eq!(m.op.as_deref(), Some("query"));
        assert_eq!(m.frame, Some(vec![229, 0, 1, 0]));
        assert_eq!(m.checksum.as_deref(), Some("bit7"));
        // set
        let m = parse_client_msg(r#"{"id": 2, "op": "set", "frame": [101], "checksum": "none"}"#)
            .expect("set valida");
        assert_eq!(m.op.as_deref(), Some("set"));
        assert_eq!(m.checksum.as_deref(), Some("none"));
        // status: solo id+op
        let m = parse_client_msg(r#"{"id": 3, "op": "status"}"#).expect("status valida");
        assert_eq!(m.id, Some(3));
        assert!(m.frame.is_none());
        // depth_stream
        let m =
            parse_client_msg(r#"{"id": 4, "op": "depth_stream", "on": true}"#).expect("depth_stream");
        assert_eq!(m.on, Some(true));
        // reactive: con modo
        let m = parse_client_msg(r#"{"id": 5, "op": "reactive", "mode": "music"}"#)
            .expect("reactive valida");
        assert_eq!(m.op.as_deref(), Some("reactive"));
        assert_eq!(m.mode.as_deref(), Some("music"));
        // reactive_status: solo id+op
        let m = parse_client_msg(r#"{"id": 6, "op": "reactive_status"}"#)
            .expect("reactive_status valida");
        assert_eq!(m.op.as_deref(), Some("reactive_status"));
        assert!(m.mode.is_none());
        // i modi riconosciuti dall'op reactive
        assert_eq!(Modo::da_nome("off"), Some(Modo::Off));
        assert_eq!(Modo::da_nome("music"), Some(Modo::Music));
        assert_eq!(Modo::da_nome("screen"), Some(Modo::Screen));
        assert_eq!(Modo::da_nome("disco"), None);
        // JSON non valido: errore senza id
        let Err((id, _)) = parse_client_msg("non json") else {
            panic!("JSON invalido doveva essere rifiutato")
        };
        assert_eq!(id, None);
        // JSON valido ma schema errato: errore CON id estratto
        let Err((id, _)) = parse_client_msg(r#"{"id": 7, "frame": "nope"}"#) else {
            panic!("schema invalido doveva essere rifiutato")
        };
        assert_eq!(id, Some(7));
    }

    #[test]
    fn conversione_checksum() {
        assert_eq!(checksum_from_str(Some("bit7")), Some(ChecksumType::Bit7));
        assert_eq!(checksum_from_str(Some("bit8")), Some(ChecksumType::Bit8));
        assert_eq!(checksum_from_str(Some("none")), Some(ChecksumType::None));
        // Assente: default Bit7 (come checksum_from_proto); ignoto: errore.
        assert_eq!(checksum_from_str(None), Some(ChecksumType::Bit7));
        assert_eq!(checksum_from_str(Some("boh")), None);
    }

    #[test]
    fn rifiuto_frame_vuoto_o_tropo_lungo() {
        assert!(matches!(gate_frame(&[]), Gate::Invalid(_)));
        assert!(matches!(gate_frame(&[0u8; 65]), Gate::Invalid(_)));
        // Un frame lecito nel range 1..=64 passa (0x8F è in QUERY_SEEN).
        assert!(matches!(gate_frame(&[0x8F]), Gate::Pass));
        assert!(matches!(gate_frame(&[0x1B]), Gate::Pass));
    }

    #[test]
    fn opcode_fuori_whitelist_bloccato_in_query_e_set() {
        // query e set passano entrambi da gate_frame (ui/API.md: il verdetto
        // vale per entrambi). 0x7F = FACTORY_RESET (denylist), 0x17 = SET non
        // gestito dal V501 (fuori whitelist), 0x8C con immagine fuori range.
        for frame in [vec![0x7F, 0x55, 0xAA, 0x55, 0xAA], vec![0x17, 0x00], vec![0x8C, 9, 0xFF, 0]] {
            assert!(
                matches!(gate_frame(&frame), Gate::Blocked(_, _)),
                "{frame:02x?} doveva essere bloccato"
            );
        }
        // La risposta blocked porta id, ok:false e il flag blocked.
        let response = blocked_json(Some(2), "m1c-web: comando bloccato");
        let v: serde_json::Value = serde_json::from_str(&response).expect("JSON risposta");
        assert_eq!(v["id"], 2);
        assert_eq!(v["ok"], false);
        assert_eq!(v["blocked"], true);
        assert!(v["error"].is_string());
    }

    #[test]
    fn coalescenza_profondita_ultimo_valore_per_tasto() {
        // Stesso tasto più volte nella finestra: vale solo l'ultimo valore.
        let events = [(14, 67), (15, 0), (14, 68), (14, 69)];
        assert_eq!(coalesce_depth(&events), vec![(14, 69), (15, 0)]);
        assert!(coalesce_depth(&[]).is_empty());
        // Output ordinato per indice, indipendentemente dall'ordine di arrivo.
        assert_eq!(coalesce_depth(&[(3, 1), (1, 2)]), vec![(1, 2), (3, 1)]);
    }
}
