//! m1c-web — espone la tastiera MonsGeek M1 V5 TMR alla webapp ufficiale
//! dumpata e offline (`monsgeek-webapp-portable`, 127.0.0.1:8088).
//!
//! Replica i 3 servizi gRPC-Web del driver vendor sulle porte loopback:
//!   - 127.0.0.1:3814  `driver.DriverGrpc`      lista dispositivi, send/readMsg
//!   - 127.0.0.1:6015  `iot_manager.IotManager` handshake iniziale della webapp
//!   - 127.0.0.1:3838  `hid.HidService`         discovery hidraw + I/O feature
//!
//! I .proto sono riusati identici dal vecchio driver (wire-compatibilità).
//! Architettura: WEBDRIVER-PLAN.md §4 — owner task singola del transport
//! (`owner.rs`), i servizi gRPC parlano solo con lei via mailbox.

mod calibration;
mod controller;
mod driver_svc;
mod hid_svc;
mod iot_manager_svc;
mod owner;
mod reactive;
mod schermo;
mod silence;
mod traffic;
mod ui_svc;

use tonic::transport::Server;
use tower_http::cors::{Any, CorsLayer};
use tower_http::validate_request::ValidateRequestHeaderLayer;
use tracing::{error, info, warn};

/// Porte loopback dei servizi gRPC(-Web) e della webapp offline, ammesse
/// dall'header `Host`.
fn driver_ports() -> Vec<String> {
    ["3814", "6015", "3838", "8088"]
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// Origin extra da `M1C_WEB_EXTRA_ORIGINS="https://a,https://b"` (comune a
/// tutti i server).
fn extra_origins() -> Vec<String> {
    match std::env::var("M1C_WEB_EXTRA_ORIGINS") {
        Ok(extra) => extra
            .split(',')
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// Origin web autorizzate a parlare con i servizi gRPC: la webapp offline
/// locale e la webapp ufficiale online (`https://app.monsgeek.com`, che da
/// HTTPS chiama il loopback). Altre origini con `M1C_WEB_EXTRA_ORIGINS`.
fn allowed_origins() -> Vec<String> {
    let mut v: Vec<String> = [
        "http://127.0.0.1:8088",
        "http://localhost:8088",
        "https://app.monsgeek.com",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    v.extend(extra_origins());
    v
}

/// Origin autorizzate per la nuova UI (ui/API.md): solo il loopback della
/// porta UI + `M1C_WEB_EXTRA_ORIGINS`. La webapp ufficiale online non ha
/// motivo di parlare con la UI locale.
fn ui_origins(port: u16) -> Vec<String> {
    let mut v = vec![
        format!("http://127.0.0.1:{port}"),
        format!("http://localhost:{port}"),
    ];
    v.extend(extra_origins());
    v
}

/// `true` se la richiesta non ha `Origin` (client nativi, curl) o se è
/// in allowlist. `tonic_web::enable` riflette QUALUNQUE origine con
/// credenziali: l'allowlist va quindi imposta qui, non dal solo CorsLayer.
fn origin_ok(origin: Option<&str>, allowed: &[String]) -> bool {
    match origin {
        None => true,
        Some(o) => allowed.iter().any(|a| a == o),
    }
}

/// CORS (preflight) ristretto alle origini autorizzate, con il permesso
/// Private Network Access richiesto da Chrome per le pagine HTTPS pubbliche
/// che chiamano il loopback.
fn cors() -> CorsLayer {
    let origins: Vec<http::HeaderValue> = allowed_origins()
        .iter()
        .filter_map(|o| o.parse().ok())
        .collect();
    CorsLayer::new()
        .allow_origin(origins)
        .allow_private_network(true)
        .allow_headers(Any)
        .allow_methods(Any)
        .expose_headers(Any)
}

/// `true` se l'header `Host` è un nome di loopback (`127.0.0.1`, `localhost`,
/// `[::1]`) con una delle porte in `ports`. Difende dal DNS rebinding: una
/// pagina su `evil.example` che risolve a 127.0.0.1 invia
/// `Host: evil.example:3814` e `Origin` uguale → per `tonic_web` (same-origin)
/// e per il CORS sarebbe una richiesta lecita. Senza `Host` valido, 403.
fn host_ok(host: Option<&str>, ports: &[String]) -> bool {
    let Some(h) = host else { return false };
    let (name, port) = match h.rsplit_once(':') {
        Some((n, p)) if !n.ends_with(']') || n.starts_with('[') => (n, p),
        _ => return false,
    };
    matches!(name, "127.0.0.1" | "localhost" | "[::1]") && ports.iter().any(|p| p == port)
}

/// Layer che rifiuta le richieste con `Host` non di loopback (su una delle
/// `ports`) o `Origin` non in `allowed`.
fn host_guard<B>(
    ports: Vec<String>,
    allowed: Vec<String>,
) -> ValidateRequestHeaderLayer<
    impl Fn(&mut http::Request<B>) -> Result<(), http::Response<tonic::body::BoxBody>> + Clone,
> {
    ValidateRequestHeaderLayer::custom(move |req: &mut http::Request<B>| {
        let host = req
            .headers()
            .get(http::header::HOST)
            .and_then(|v| v.to_str().ok());
        let origin = req
            .headers()
            .get(http::header::ORIGIN)
            .and_then(|v| v.to_str().ok());
        if !origin_ok(origin, &allowed) {
            warn!("richiesta rifiutata: Origin non autorizzato ({origin:?})");
            let mut r = http::Response::new(tonic::body::empty_body());
            *r.status_mut() = http::StatusCode::FORBIDDEN;
            return Err(r);
        }
        if host_ok(host, &ports) {
            Ok(())
        } else {
            warn!("richiesta rifiutata: Host non di loopback ({host:?})");
            let mut r = http::Response::new(tonic::body::empty_body());
            *r.status_mut() = http::StatusCode::FORBIDDEN;
            Err(r)
        }
    })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Log su stderr; RUST_LOG sovrascrive (default info).
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info".into()),
        )
        .init();

    info!("m1c-web: avvio");

    // Logger del traffico (W2): ogni send/get/write/input della webapp finisce
    // su JSONL; da W3 le scritture passano solo se in whitelist
    // (M1C_WEB_UNSAFE=1 per disattivare il blocco a scopo di verifica,
    // M1C_WEB_ALLOW_EXTRA="0x03,…" per ammettere opcode extra in test).
    let traffic_log = traffic::TrafficLog::open();
    info!(
        "traffic log: {} (whitelist scritture attiva: {})",
        traffic::log_path().display(),
        traffic::blocking_enabled()
    );
    if !traffic::blocking_enabled() {
        warn!("M1C_WEB_UNSAFE attivo: le scritture bloccate NON vengono bloccate");
    }

    // Owner task del transport: l'unico luogo che parla con la tastiera
    // tramite m1c-transport (discovery, apertura, I/O protocollo).
    let owner = owner::DeviceOwner::spawn(traffic_log.clone());

    // Monitor hidraw grezzo per hid.HidService (enumerazione + hotplug 2 s).
    let hid_state = hid_svc::HidServiceState::new(traffic_log.clone(), owner.clone())
        .map_err(|e| format!("hidapi init fallita: {e}"))?;
    hid_state.spawn_monitor();

    // ---- driver.DriverGrpc su 3814 (server principale: blocca il main)
    let driver_addr: std::net::SocketAddr = "127.0.0.1:3814".parse()?;
    let driver_svc = tonic_web::enable(driver_svc::DriverGrpcServer::new(
        driver_svc::DriverService::new(owner.clone(), traffic_log.clone()),
    ));

    // ---- iot_manager.IotManager su 6015: senza l'handshake la webapp resta
    // per sempre su "Searching for Devices".
    let mgr_addr: std::net::SocketAddr = "127.0.0.1:6015".parse()?;
    let mgr_svc = tonic_web::enable(iot_manager_svc::IotManagerServer::new(
        iot_manager_svc::IotManagerService,
    ));
    {
        let cors = cors();
        tokio::spawn(async move {
            if let Err(e) = Server::builder()
                .accept_http1(true)
                .tcp_nodelay(true)
                .layer(cors)
                .layer(host_guard(driver_ports(), allowed_origins()))
                .add_service(mgr_svc)
                .serve(mgr_addr)
                .await
            {
                error!("iot_manager su {mgr_addr} fallito: {e}");
            }
        });
    }
    info!("iot_manager.IotManager in ascolto su {mgr_addr}");

    // ---- hid.HidService su 3838: nel bundle della webapp è la via principale
    // per discovery e I/O grezzo; senza resta appesa su "Checking Device".
    let hid_addr: std::net::SocketAddr = "127.0.0.1:3838".parse()?;
    let hid_svc = tonic_web::enable(hid_svc::HidServiceServer::new(hid_state));
    {
        let cors = cors();
        tokio::spawn(async move {
            if let Err(e) = Server::builder()
                .accept_http1(true)
                .tcp_nodelay(true)
                .layer(cors)
                .layer(host_guard(driver_ports(), allowed_origins()))
                .add_service(hid_svc)
                .serve(hid_addr)
                .await
            {
                error!("hid.HidService su {hid_addr} fallito: {e}");
            }
        });
    }
    info!("hid.HidService in ascolto su {hid_addr}");

    // Controller virtuale: vive nel driver, quindi va anche col browser chiuso.
    // Creato sempre: al primo avvio ripristina gli eventuali tasti rimasti
    // silenziati da un driver chiuso male.
    let controller = controller::Controller::new(owner.clone());

    // ---- Nuova UI (ui/API.md): file statici + WebSocket su 127.0.0.1:8090.
    // La porta si cambia con M1C_UI_PORT; Host/Origin ammessi seguono la porta.
    let ui_port: u16 = std::env::var("M1C_UI_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8090);
    let ui_addr: std::net::SocketAddr = format!("127.0.0.1:{ui_port}").parse()?;
    {
        // Tutto lo stato vive nel server ed è condiviso con la UI: luci reattive,
        // calibrazione e controller continuano anche se il browser si chiude.
        let state = ui_svc::UiState {
            owner: owner.clone(),
            traffic: traffic_log.clone(),
            reactive: reactive::Reactive::new(owner.clone()),
            calibration: calibration::Calibrazione::new(owner.clone()),
            controller: controller.clone(),
        };
        tokio::spawn(async move {
            if let Err(e) = ui_svc::serve(
                ui_addr,
                state,
                ui_svc::ui_dir(),
                vec![ui_port.to_string()],
                ui_origins(ui_port),
            )
            .await
            {
                error!("ui su {ui_addr} fallito: {e}");
            }
        });
    }
    info!("nuova UI in ascolto su http://{ui_addr} (WebSocket su ws://{ui_addr}/ws)");

    info!("server pronti con gRPC-Web + CORS + UI");
    let server = Server::builder()
        .accept_http1(true)
        .tcp_nodelay(true)
        .layer(cors())
        .layer(host_guard(driver_ports(), allowed_origins()))
        .add_service(driver_svc)
        .serve(driver_addr);

    let esito = tokio::select! {
        r = server => r.map_err(Into::into),
        _ = segnale_di_stop() => {
            info!("arresto richiesto");
            Ok(())
        }
    };
    // Mai uscire lasciando dei tasti muti.
    if let Err(e) = controller.spegni().await {
        warn!("tasti silenziati non ripristinati: {e} (lo farà il prossimo avvio)");
    }
    esito
}

/// `systemctl stop/restart` (SIGTERM) o Ctrl-C.
async fn segnale_di_stop() {
    use tokio::signal::unix::{signal, SignalKind};
    match signal(SignalKind::terminate()) {
        Ok(mut term) => {
            tokio::select! {
                _ = term.recv() => {}
                _ = tokio::signal::ctrl_c() => {}
            }
        }
        Err(e) => {
            warn!("SIGTERM non intercettato: {e}");
            let _ = tokio::signal::ctrl_c().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{host_ok, origin_ok, ui_origins};

    #[test]
    fn origin_ok_ammette_solo_allowlist_o_nessuna_origin() {
        let a = vec![
            "http://127.0.0.1:8088".to_string(),
            "https://app.monsgeek.com".to_string(),
        ];
        assert!(origin_ok(None, &a));
        assert!(origin_ok(Some("https://app.monsgeek.com"), &a));
        assert!(origin_ok(Some("http://127.0.0.1:8088"), &a));
        assert!(!origin_ok(Some("https://web.monsgeek.com"), &a));
        assert!(!origin_ok(Some("https://app.monsgeek.com.evil.com"), &a));
        assert!(!origin_ok(Some("https://evil.com"), &a));
    }

    #[test]
    fn host_ok_accetta_solo_loopback_con_porte_note() {
        let ports = super::driver_ports();
        for h in ["127.0.0.1:3814", "localhost:8088", "127.0.0.1:3838", "[::1]:6015"] {
            assert!(host_ok(Some(h), &ports), "{h}");
        }
        for h in [
            "evil.example:3814",
            "127.0.0.1.evil.example:3814",
            "127.0.0.1:9999",
            "127.0.0.1",
            "localhost.evil.com:8088",
            "",
        ] {
            assert!(!host_ok(Some(h), &ports), "{h}");
        }
        assert!(!host_ok(None, &ports));
    }

    #[test]
    fn host_e_origin_della_porta_ui() {
        // La porta UI (default 8090, sobrescrivibile con M1C_UI_PORT): Host e
        // Origin ammessi seguono la porta stessa.
        let ports = vec!["8090".to_string()];
        for h in ["127.0.0.1:8090", "localhost:8090", "[::1]:8090"] {
            assert!(host_ok(Some(h), &ports), "{h}");
        }
        for h in ["127.0.0.1:3814", "127.0.0.1:8088", "evil.example:8090", "127.0.0.1"] {
            assert!(!host_ok(Some(h), &ports), "{h}");
        }
        let allowed = ui_origins(8090);
        assert!(origin_ok(Some("http://127.0.0.1:8090"), &allowed));
        assert!(origin_ok(Some("http://localhost:8090"), &allowed));
        assert!(origin_ok(None, &allowed));
        // Le origini dei servizi gRPC / webapp ufficiale NON valgono per la UI.
        assert!(!origin_ok(Some("http://127.0.0.1:8088"), &allowed));
        assert!(!origin_ok(Some("https://app.monsgeek.com"), &allowed));
        assert!(!origin_ok(Some("https://evil.com"), &allowed));
    }
}
