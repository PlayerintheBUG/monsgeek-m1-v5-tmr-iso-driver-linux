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

mod driver_svc;
mod hid_svc;
mod iot_manager_svc;
mod owner;
mod traffic;

use tonic::transport::Server;
use tower_http::cors::{Any, CorsLayer};
use tower_http::validate_request::ValidateRequestHeaderLayer;
use tracing::{error, info, warn};

/// CORS limitato alla webapp servita su 127.0.0.1:8088: qualunque pagina web
/// aperta nel browser non deve poter parlare gRPC-Web con i servizi di
/// controllo della tastiera (comandi remap/LED in whitelist).
fn cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin([
            "http://127.0.0.1:8088".parse().expect("origin valido"),
            "http://localhost:8088".parse().expect("origin valido"),
        ])
        .allow_headers(Any)
        .allow_methods(Any)
        .expose_headers(Any)
}

/// `true` se l'header `Host` è un nome di loopback (`127.0.0.1`, `localhost`,
/// `[::1]`) con una delle porte del driver o della webapp. Difende dal DNS
/// rebinding: una pagina su `evil.example` che risolve a 127.0.0.1 invia
/// `Host: evil.example:3814` e `Origin` uguale → per `tonic_web` (same-origin)
/// e per il CORS sarebbe una richiesta lecita. Senza `Host` valido, 403.
fn host_ok(host: Option<&str>) -> bool {
    const PORTS: [&str; 4] = ["3814", "6015", "3838", "8088"];
    let Some(h) = host else { return false };
    let (name, port) = match h.rsplit_once(':') {
        Some((n, p)) if !n.ends_with(']') || n.starts_with('[') => (n, p),
        _ => return false,
    };
    matches!(name, "127.0.0.1" | "localhost" | "[::1]") && PORTS.contains(&port)
}

/// Layer che rifiuta le richieste con `Host` non di loopback.
fn host_guard<B>() -> ValidateRequestHeaderLayer<
    impl Fn(&mut http::Request<B>) -> Result<(), http::Response<tonic::body::BoxBody>> + Clone,
> {
    ValidateRequestHeaderLayer::custom(|req: &mut http::Request<B>| {
        let host = req
            .headers()
            .get(http::header::HOST)
            .and_then(|v| v.to_str().ok());
        if host_ok(host) {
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
    let hid_state = hid_svc::HidServiceState::new(traffic_log.clone())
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
                .layer(host_guard())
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
                .layer(host_guard())
                .add_service(hid_svc)
                .serve(hid_addr)
                .await
            {
                error!("hid.HidService su {hid_addr} fallito: {e}");
            }
        });
    }
    info!("hid.HidService in ascolto su {hid_addr}");

    info!("server pronti con gRPC-Web + CORS");
    Server::builder()
        .accept_http1(true)
        .tcp_nodelay(true)
        .layer(cors())
        .layer(host_guard())
        .add_service(driver_svc)
        .serve(driver_addr)
        .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::host_ok;

    #[test]
    fn host_ok_accetta_solo_loopback_con_porte_note() {
        for h in ["127.0.0.1:3814", "localhost:8088", "127.0.0.1:3838", "[::1]:6015"] {
            assert!(host_ok(Some(h)), "{h}");
        }
        for h in [
            "evil.example:3814",
            "127.0.0.1.evil.example:3814",
            "127.0.0.1:9999",
            "127.0.0.1",
            "localhost.evil.com:8088",
            "",
        ] {
            assert!(!host_ok(Some(h)), "{h}");
        }
        assert!(!host_ok(None));
    }
}
