//! `iot_manager.IotManager` su 127.0.0.1:6015 — handshake della webapp.
//!
//! Le webapp MonsGeek/Akko attuali eseguono prima di tutto l'handshake contro
//! questo servizio, poi parlano con driver/hid:
//!   1. `GetVersion`            → `usage_environment="Web"` obbligatorio
//!   2. `StartClientMonitoring` → consegna `ClientInfo` (sessione)
//!   3. `AddDeviceFilter`       → deve riuscire
//!
//! Senza questo servizio la webapp resta per sempre su "Searching for
//! Devices". Tutto il resto è no-op esplicito (semantica replicata dal vecchio
//! driver, dimostrata compatibile: la webapp tratta i no-op come ok, mentre
//! UNIMPLEMENTED su questi metodi è più rischioso).

use std::pin::Pin;
use std::time::{SystemTime, UNIX_EPOCH};

use futures::{Stream, StreamExt};
use tonic::{Request, Response, Status};
use tracing::{info, warn};

pub mod iot_manager {
    tonic::include_proto!("iot_manager");
}

pub use iot_manager::iot_manager_server::{IotManager, IotManagerServer};
pub use iot_manager::*;

/// Sessione in stile "fresh install": la webapp tratta le risposte vuote
/// esattamente come il driver pulito prima di aver salvato dati.
fn fresh_session_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("linux-{nanos}")
}

#[derive(Default)]
pub struct IotManagerService;

#[tonic::async_trait]
impl IotManager for IotManagerService {
    type StartClientMonitoringStream =
        Pin<Box<dyn Stream<Item = Result<ClientMonitoringResponse, Status>> + Send>>;

    async fn control_service(
        &self,
        _request: Request<ControlServiceRequest>,
    ) -> Result<Response<ControlServiceResponse>, Status> {
        Ok(Response::new(ControlServiceResponse {
            success: true,
            message: "iot_manager: controllo servizio non necessario su linux".into(),
            process_id: 0,
        }))
    }

    async fn set_autostart(
        &self,
        _request: Request<SetAutostartRequest>,
    ) -> Result<Response<GeneralResponse>, Status> {
        Ok(Response::new(GeneralResponse {
            success: true,
            message: String::new(),
        }))
    }

    async fn get_autostart(
        &self,
        _request: Request<GetAutostartRequest>,
    ) -> Result<Response<GetAutostartResponse>, Status> {
        Ok(Response::new(GetAutostartResponse { enabled: false }))
    }

    async fn insert_db(
        &self,
        _request: Request<InsertDbRequest>,
    ) -> Result<Response<GeneralResponse>, Status> {
        // Ack senza persistenza (comportamento del vecchio driver vendor):
        // le impostazioni reali vivono sul DEVICE, scritte via comandi SET;
        // il DB del driver (3814) non è implementato e NON è fonte di verità.
        Ok(Response::new(GeneralResponse {
            success: true,
            message: String::new(),
        }))
    }

    async fn delete_item_from_db(
        &self,
        _request: Request<DeleteItemRequest>,
    ) -> Result<Response<GeneralResponse>, Status> {
        Ok(Response::new(GeneralResponse {
            success: true,
            message: String::new(),
        }))
    }

    async fn get_item_from_db(
        &self,
        _request: Request<GetItemRequest>,
    ) -> Result<Response<GetItemResponse>, Status> {
        // Fresh-install: "non trovato".
        Ok(Response::new(GetItemResponse {
            success: false,
            value: Vec::new(),
        }))
    }

    async fn get_all_keys_from_db(
        &self,
        _request: Request<GetAllRequest>,
    ) -> Result<Response<GetAllResponse>, Status> {
        Ok(Response::new(GetAllResponse {
            items: Vec::new(),
            message: String::new(),
        }))
    }

    async fn get_all_values_from_db(
        &self,
        _request: Request<GetAllRequest>,
    ) -> Result<Response<GetAllResponse>, Status> {
        Ok(Response::new(GetAllResponse {
            items: Vec::new(),
            message: String::new(),
        }))
    }

    async fn control_feature(
        &self,
        _request: Request<ControlFeatureRequest>,
    ) -> Result<Response<GeneralResponse>, Status> {
        Ok(Response::new(GeneralResponse {
            success: true,
            message: String::new(),
        }))
    }

    async fn is_running(
        &self,
        _request: Request<Empty>,
    ) -> Result<Response<Empty>, Status> {
        Ok(Response::new(Empty {}))
    }

    async fn control_device_loop_check_status(
        &self,
        _request: Request<ControlDeviceLoopCheckStatusInfo>,
    ) -> Result<Response<GeneralResponse>, Status> {
        Ok(Response::new(GeneralResponse {
            success: true,
            message: String::new(),
        }))
    }

    async fn control_all_device_loop_check_status(
        &self,
        _request: Request<ControlDeviceLoopCheckStatusInfo>,
    ) -> Result<Response<GeneralResponse>, Status> {
        Ok(Response::new(GeneralResponse {
            success: true,
            message: String::new(),
        }))
    }

    async fn control_device_light(
        &self,
        _request: Request<ControlDeviceLightInfo>,
    ) -> Result<Response<GeneralResponse>, Status> {
        Ok(Response::new(GeneralResponse {
            success: true,
            message: String::new(),
        }))
    }

    async fn start_client_monitoring(
        &self,
        _request: Request<Empty>,
    ) -> Result<Response<Self::StartClientMonitoringStream>, Status> {
        let session_id = fresh_session_id();
        info!("iot_manager: client connesso, sessione {session_id}");

        let first = ClientMonitoringResponse {
            response: Some(client_monitoring_response::Response::ClientInfo(
                ClientInfo {
                    client_id: SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_nanos() as u64)
                        .unwrap_or(1),
                    session_id,
                },
            )),
        };

        // Consegna la sessione, poi tiene lo stream aperto finché il client
        // non si disconnette (eventi device: futuro, se servisse).
        let stream = futures::stream::once(async move { Ok(first) })
            .chain(futures::stream::pending::<Result<ClientMonitoringResponse, Status>>());
        Ok(Response::new(Box::pin(stream)))
    }

    async fn get_version(
        &self,
        _request: Request<Empty>,
    ) -> Result<Response<VersionResponse>, Status> {
        // Replica la versione IotManager del bundle web corrente (0.1.8): se
        // base_version fosse più bassa, la webapp chiede l'aggiornamento del
        // driver; usage_environment DEVE essere "Web" altrimenti la webapp
        // prova a lanciare il driver Windows via iotmanager://.
        Ok(Response::new(VersionResponse {
            base_version: "0.1.8".into(),
            git_hash: String::new(),
            full_version: "0.1.8".into(),
            usage_environment: "Web".into(),
        }))
    }

    async fn kill_process_on_port(
        &self,
        request: Request<KillProcessOnPortRequest>,
    ) -> Result<Response<KillProcessOnPortResponse>, Status> {
        // Lo IotManager Windows lo usa per ripulire processi driver vecchi; su
        // linux uccidere il processo sulla porta 3814 ucciderebbe noi stessi.
        let port = request.into_inner().port;
        warn!("iot_manager: kill_process_on_port({port}) ignorata");
        Ok(Response::new(KillProcessOnPortResponse {
            success: true,
            message: "no-op su linux".into(),
            killed_processes: Vec::new(),
        }))
    }

    async fn add_device_filter(
        &self,
        _request: Request<AddDeviceFilterRequest>,
    ) -> Result<Response<AddDeviceFilterResponse>, Status> {
        Ok(Response::new(AddDeviceFilterResponse {
            success: true,
            message: String::new(),
        }))
    }

    async fn shutdown(
        &self,
        _request: Request<Empty>,
    ) -> Result<Response<ShutdownResponse>, Status> {
        Ok(Response::new(ShutdownResponse {
            message: "shutdown ignorato dal driver linux".into(),
        }))
    }
}
