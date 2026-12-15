//! `driver.DriverGrpc` su 127.0.0.1:3814.
//!
//! W1 (per specifica WEBDRIVER-PLAN): `watchDevList` + `getVersion`, più
//! `sendMsg`/`readMsg` perché m1c-transport li espone già in modo banale
//! (send feature / read feature 64 B — la correlazione evoluta è W2).
//! Tutto il resto: stub `Status::unimplemented`.
//!
//! Valori wire replicati dal vecchio driver (`iot_driver_linux/src/grpc.rs`),
//! che è dimostrato compatibile con la webapp.

use std::pin::Pin;

use futures::{Stream, StreamExt};
use tokio_stream::wrappers::BroadcastStream;
use tonic::{Request, Response, Status};
use tracing::{info, warn};

use crate::owner::{DeviceEntry, DeviceOwner, OwnerEvent};
use crate::traffic::{self, TrafficLog};
use m1c_transport::ChecksumType;

#[allow(non_camel_case_types)] // i nomi generati seguono i .proto (watchDevList…)
pub mod driver {
    tonic::include_proto!("driver");
}

pub use driver::driver_grpc_server::{DriverGrpc, DriverGrpcServer};

use driver::{
    dj_dev, dangle_status, DangleCommon, DangleStatus, DeviceList, DeviceListChangeType,
    DeviceType, DjDev, Empty, ResRead, ResSend, SendMsg, Status24, Version, ReadMsg,
};

pub struct DriverService {
    owner: DeviceOwner,
    /// Logger del traffico per i comandi bloccati dalla denylist (gli altri
    /// eventi driver li registra l'owner task, che è l'unico a parlare col
    /// transport).
    traffic: TrafficLog,
}

impl DriverService {
    pub fn new(owner: DeviceOwner, traffic: TrafficLog) -> Self {
        Self { owner, traffic }
    }
}

/// Mappa una `DeviceEntry` dell'owner nel messaggio proto `DjDev`
/// (wired/BT → `Device`, dongle → `DangleCommon`, come il vecchio driver).
fn entry_to_djdev(e: &DeviceEntry) -> DjDev {
    if e.is_dongle {
        let keyboard = DangleStatus {
            dangle_dev: Some(dangle_status::DangleDev::Status(Status24 {
                battery: e.battery,
                is_online: e.is_online,
            })),
        };
        let mouse = DangleStatus {
            dangle_dev: Some(dangle_status::DangleDev::Empty(Empty {})),
        };
        DjDev {
            oneof_dev: Some(dj_dev::OneofDev::DangleCommonDev(DangleCommon {
                keyboard: Some(keyboard),
                mouse: Some(mouse),
                path: e.path_key.clone(),
                keyboard_id: e.device_id.max(0) as u32,
                mouse_id: 0,
                vid: e.vid as u32,
                pid: e.pid as u32,
            })),
        }
    } else {
        DjDev {
            oneof_dev: Some(dj_dev::OneofDev::Dev(driver::Device {
                dev_type: DeviceType::YzwKeyboard as i32,
                is24: false,
                path: e.path_key.clone(),
                id: e.device_id,
                battery: e.battery,
                is_online: e.is_online,
                vid: e.vid as u32,
                pid: e.pid as u32,
            })),
        }
    }
}

/// Mappa l'enum proto sul `ChecksumType` del transport (stessa semantica
/// del vecchio driver; default Bit7).
fn checksum_from_proto(v: i32) -> ChecksumType {
    match driver::CheckSumType::try_from(v) {
        Ok(driver::CheckSumType::Bit8) => ChecksumType::Bit8,
        Ok(driver::CheckSumType::None) => ChecksumType::None,
        _ => ChecksumType::Bit7,
    }
}

type DeviceListStream = Pin<Box<dyn Stream<Item = Result<DeviceList, Status>> + Send>>;

#[tonic::async_trait]
#[allow(non_camel_case_types)] // i nomi degli stream generati seguono i .proto
impl DriverGrpc for DriverService {
    type watchDevListStream = DeviceListStream;

    async fn watch_dev_list(
        &self,
        _request: Request<Empty>,
    ) -> Result<Response<Self::watchDevListStream>, Status> {
        info!("watchDevList: client connesso");

        let snapshot = self.owner.snapshot().await;
        info!("watchDevList: {} dispositivo(i) iniziale/i", snapshot.len());

        let init = DeviceList {
            dev_list: snapshot.iter().map(entry_to_djdev).collect(),
            r#type: DeviceListChangeType::Init as i32,
        };

        // Cambiamenti (connesso/scollegata) via broadcast dell'owner.
        let updates = BroadcastStream::new(self.owner.subscribe()).filter_map(|ev| async move {
            match ev {
                Ok(OwnerEvent::Connected(e)) => Some(Ok(DeviceList {
                    dev_list: vec![entry_to_djdev(&e)],
                    r#type: DeviceListChangeType::Add as i32,
                })),
                Ok(OwnerEvent::Disconnected(e)) => Some(Ok(DeviceList {
                    dev_list: vec![entry_to_djdev(&e)],
                    r#type: DeviceListChangeType::Remove as i32,
                })),
                Err(_) => None, // Lagged: l'evento successivo risistema la lista
            }
        });

        let stream = futures::stream::once(async move { Ok(init) }).chain(updates);
        Ok(Response::new(Box::pin(stream)))
    }

    async fn send_msg(&self, request: Request<SendMsg>) -> Result<Response<ResSend>, Status> {
        let msg = request.into_inner();
        if msg.msg.is_empty() {
            return Ok(Response::new(ResSend {
                err: "comando vuoto".into(),
            }));
        }
        // Scritture: denylist catastrofici + whitelist W3 (stessa di
        // hid.HidService). L'errore va in ResSend.err, che è il canale che la
        // webapp si aspetta per i fallimenti send.
        match traffic::write_verdict(&msg.msg) {
            traffic::WriteVerdict::Denylisted(reason) | traffic::WriteVerdict::Malformed(reason) => {
                self.traffic.log(
                    "blocked",
                    &msg.device_path,
                    &msg.msg,
                    Some(reason.to_string()),
                );
                if traffic::blocking_enabled() {
                    return Ok(Response::new(ResSend {
                        err: format!("m1c-web: comando bloccato ({reason})"),
                    }));
                }
                warn!("driver: sendMsg CONSENTITO con M1C_WEB_UNSAFE ({reason})");
            }
            traffic::WriteVerdict::OutsideWhitelist => {
                self.traffic.log(
                    "blocked",
                    &msg.device_path,
                    &msg.msg,
                    Some("fuori whitelist W3 (da analizzare prima di consentire)".to_string()),
                );
                if traffic::blocking_enabled() {
                    return Ok(Response::new(ResSend {
                        err: "m1c-web: scrittura fuori whitelist (opcode non verificato)".into(),
                    }));
                }
                warn!("driver: sendMsg CONSENTITO con M1C_WEB_UNSAFE (fuori whitelist)");
            }
            traffic::WriteVerdict::Allowed => {}
        }
        let checksum = checksum_from_proto(msg.check_sum_type);
        let cmd = msg.msg[0];
        let payload = msg.msg[1..].to_vec();

        match self.owner.send_report(cmd, payload, checksum).await {
            Ok(()) => Ok(Response::new(ResSend { err: String::new() })),
            Err(e) => Ok(Response::new(ResSend { err: e })),
        }
    }

    async fn read_msg(&self, request: Request<ReadMsg>) -> Result<Response<ResRead>, Status> {
        let msg = request.into_inner();
        let _ = &msg.device_path;
        match self.owner.read_report().await {
            Ok(data) => Ok(Response::new(ResRead {
                err: String::new(),
                msg: data,
            })),
            Err(e) => Ok(Response::new(ResRead { err: e, msg: vec![] })),
        }
    }

    async fn get_version(
        &self,
        _request: Request<Empty>,
    ) -> Result<Response<Version>, Status> {
        // Valori replicati identici dal vecchio driver (wire-compatibilità).
        Ok(Response::new(Version {
            base_version: "222".to_string(),
            time_stamp: "2024-12-29".to_string(),
        }))
    }

}
