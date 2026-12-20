//! Modalità "screen": colore medio dello schermo via portale ScreenCast
//! (ashpd) + PipeWire, e invio di 0x0E SET_SCREEN_COLOR alla tastiera
//! (~25 frame/s).
//!
//! Adattato da monsgeek-akko-linux (iot_driver_linux/src/screen_capture.rs e
//! screen_calib.rs), GPL-3.0.
//!
//! Flusso: prima si imposta la modalità luci 21 (ScreenSync) riusando i
//! parametri LED correnti; poi si negozia col portale ScreenCast (il dialogo
//! dell'utente: se rifiuta o il portale non c'è, si restituisce un errore
//! chiaro senza crash); infine un thread PipeWire cattura i frame e calcola il
//! colore medio, mentre il task tokio di invio lo spedisce con 0x0E a ~25 Hz.
//!
//! La sessione del portale va tenuta viva per tutta la cattura e chiusa allo
//! stop (altrimenti l'indicatore di "registrazione" resta acceso).

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ashpd::desktop::screencast::{CursorMode, Screencast, SourceType};
use ashpd::desktop::{PersistMode, Session};

use m1c_transport::ChecksumType;
use tracing::warn;

use super::protocol;
use super::{Interno, Modo, Sessione};

/// Frequenza di invio dei frame alla tastiera (~25 Hz).
const HZ_INVIO: u64 = 25;
/// FPS richiesti al compositor via PipeWire (il compositor può fornirne meno:
/// il passo di invio resta quello di [`HZ_INVIO`]).
const FPS_PIPEWIRE: u32 = 30;
/// Griglia di campionamento per la media colore (16x16 = 256 pixel invece di
/// milioni).
const GRIGLIA: u32 = 16;
/// Timeout massimo per la risposta di chiusura della sessione portale: il
/// Close viene mandato al primo poll, questo limita solo l'attesa.
const CHIUSURA_TIMEOUT: Duration = Duration::from_millis(1500);
/// Pausa di assestamento dopo la chiusura: il compositor impiega un po' a
/// fermare lo stream; riaprire subito col token di restore darebbe frame
/// stale/neri (osservato a monte).
const ASSESTAMENTO: Duration = Duration::from_millis(300);

/// Token di restore del portale, tenuto in memoria di processo: evita di
/// riprompare il selettore a ogni riavvio della modalità dentro lo stesso
/// processo (non c'è settings.toml come a monte).
static TOKEN_RESTORE: Mutex<Option<String>> = Mutex::new(None);

/// Sessione ScreenCast attiva: tiene vivi il proxy del portale e la sessione
/// del portale (senza la quale lo stream PipeWire non resta valido).
pub(crate) struct PortaleSessione {
    _screencast: Screencast<'static>,
    sessione: Session<'static, Screencast<'static>>,
    /// Nodo PipeWire dello stream, per il thread di cattura.
    node_id: u32,
}

impl PortaleSessione {
    /// Chiusura ordinata: ferma lo screencast lato compositor con attesa
    /// bounded, poi la pausa di assestamento (vedi [`ASSESTAMENTO`]).
    pub(crate) async fn chiudi(self) {
        let _ = tokio::time::timeout(CHIUSURA_TIMEOUT, self.sessione.close()).await;
        tokio::time::sleep(ASSESTAMENTO).await;
    }
}

/// Avvia la modalità "colore schermo": imposta la modalità luci 21
/// (ScreenSync), negozia col portale ScreenCast, avvia il thread PipeWire e il
/// task di invio. Restituisce la Sessione da registrare nello stato condiviso.
pub(crate) async fn avvia(interno: Arc<Interno>) -> Result<Sessione, String> {
    // 1. Modalità luci 21 (ScreenSync), riusando luminosità/velocità/colore
    //    correnti come a monte (fallback se la query GET_LEDPARAM fallisce).
    let params = protocol::leggi_parametri_led(&interno.owner).await;
    interno
        .owner
        .send_report(
            protocol::CMD_SET_LEDPARAM,
            protocol::frame_ledparam_screen(&params),
            ChecksumType::Bit8,
        )
        .await
        .map_err(|e| format!("impostazione della modalità colore schermo fallita: {e}"))?;

    // 2. Negoziazione col portale ScreenCast. Errori chiari, niente crash:
    //    portale assente, utente che rifiuta, ecc. arrivano qui come Err.
    //    `start` attende la risposta del portale (il dialogo dell'utente).
    let portale = negozia_portale().await?;

    // 3. Thread PipeWire: cattura i frame e calcola il colore medio.
    let stop = Arc::new(AtomicBool::new(false));
    let colore: Arc<Mutex<(u8, u8, u8)>> = Arc::new(Mutex::new((0, 0, 0)));
    {
        let stop = Arc::clone(&stop);
        let colore = Arc::clone(&colore);
        let node_id = portale.node_id;
        std::thread::Builder::new()
            .name("m1c-reactive-screen".into())
            .spawn(move || {
                if let Err(e) = thread_pipewire(node_id, colore, stop) {
                    warn!("cattura PipeWire terminata con errore: {e}");
                }
            })
            .map_err(|e| format!("avvio del thread PipeWire fallito: {e}"))?;
    }

    // Lascia a PipeWire il tempo di negoziare il formato prima di streammare
    // (come a monte); durante l'attesa si invierebbe solo nero.
    tokio::time::sleep(Duration::from_millis(300)).await;

    // 4. Stato "screen" PRIMA di spawnare il task di invio (vedi music.rs).
    let generazione = {
        let mut stato = interno.stato.lock().unwrap();
        stato.modo = Modo::Screen;
        stato.generazione
    };

    // 5. Task di invio (tokio): colore medio → 0x0E a ~25 Hz.
    let invio = {
        let interno = Arc::clone(&interno);
        let stop = Arc::clone(&stop);
        let colore = Arc::clone(&colore);
        tokio::spawn(async move { task_invio(interno, generazione, colore, stop).await })
    };

    Ok(Sessione {
        stop,
        invio,
        #[cfg(feature = "screen")]
        portale: Some(portale),
    })
}

/// Negozia la cattura col portale ScreenCast (ashpd): sessione, sorgente
/// "monitor", start. Restituisce la sessione da tenere viva + il nodo PipeWire.
async fn negozia_portale() -> Result<PortaleSessione, String> {
    let screencast: Screencast<'static> = Screencast::new()
        .await
        .map_err(|e| format!("portale ScreenCast non disponibile: {e}"))?;

    let sessione = screencast
        .create_session()
        .await
        .map_err(|e| format!("creazione della sessione ScreenCast fallita: {e}"))?;

    // Riusa il token di restore (in memoria di processo): salta il selettore.
    let token = TOKEN_RESTORE.lock().unwrap().clone();
    screencast
        .select_sources(
            &sessione,
            CursorMode::Hidden,
            SourceType::Monitor.into(),
            false,            // una sola sorgente
            token.as_deref(), // token di restore (se c'è)
            PersistMode::ExplicitlyRevoked,
        )
        .await
        .map_err(|e| format!("scelta della sorgente ScreenCast fallita: {e}"))?;

    // Start: attende la risposta del portale. Se l'utente rifiuta, ashpd
    // restituisce Err qui (Response::Err del portale).
    let richiesta = screencast
        .start(&sessione, None)
        .await
        .map_err(|e| format!("autorizzazione ScreenCast negata o fallita: {e}"))?;
    let risposta = richiesta
        .response()
        .map_err(|e| format!("risposta ScreenCast non valida: {e}"))?;

    // Salva il (eventualmente nuovo) token di restore per il prossimo avvio.
    if let Some(t) = risposta.restore_token() {
        *TOKEN_RESTORE.lock().unwrap() = Some(t.to_string());
    }

    let streams = risposta.streams();
    if streams.is_empty() {
        return Err("nessuno stream restituito dal portale ScreenCast".into());
    }
    let node_id = streams[0].pipe_wire_node_id();

    Ok(PortaleSessione {
        _screencast: screencast,
        sessione,
        node_id,
    })
}

/// Loop di invio della modalità screen (task tokio).
async fn task_invio(
    interno: Arc<Interno>,
    generazione: u64,
    colore: Arc<Mutex<(u8, u8, u8)>>,
    stop: Arc<AtomicBool>,
) {
    let intervallo = Duration::from_millis(1000 / HZ_INVIO);
    let mut contati = 0u32;
    let mut contatore_inizio = Instant::now();

    while !stop.load(Ordering::SeqCst) {
        let inizio = Instant::now();

        let (r, g, b) = *colore.lock().unwrap();
        let data = protocol::frame_screen_color(r, g, b);
        if interno
            .owner
            .send_report(protocol::CMD_SET_SCREEN_COLOR, data, ChecksumType::Bit7)
            .await
            .is_err()
        {
            // Tastiera scollegata (o owner offline): il loop si ferma da solo
            // e ferma anche il thread PipeWire.
            stop.store(true, Ordering::SeqCst);
            break;
        }

        contati += 1;
        if contatore_inizio.elapsed() >= Duration::from_secs(1) {
            let hz = (contati as f64 / contatore_inizio.elapsed().as_secs_f64()).round() as u32;
            interno.hz.store(hz, Ordering::Relaxed);
            contati = 0;
            contatore_inizio = Instant::now();
        }

        let trascorso = inizio.elapsed();
        if trascorso < intervallo {
            tokio::time::sleep(intervallo - trascorso).await;
        }
    }

    interno.sessione_terminata(generazione);
}

/// Thread di cattura PipeWire (blocking): si connette al nodo dello screencast,
/// richiede formati video raw e calcola il colore medio di ogni frame nella
/// shared state `colore`. Si ferma al flag `stop`.
fn thread_pipewire(
    node_id: u32,
    colore: Arc<Mutex<(u8, u8, u8)>>,
    stop: Arc<AtomicBool>,
) -> Result<(), String> {
    use pipewire as pw;
    use pipewire::context::ContextBox;
    use pipewire::main_loop::MainLoopBox;
    use pipewire::spa::utils::Direction;
    use pipewire::stream::{StreamBox, StreamFlags};

    // MainLoopBox::new inizializza PipeWire automaticamente.
    let main_loop =
        MainLoopBox::new(None).map_err(|e| format!("main loop PipeWire: {e:?}"))?;
    let context = ContextBox::new(main_loop.loop_(), None)
        .map_err(|e| format!("contesto PipeWire: {e:?}"))?;
    let core = context
        .connect(None)
        .map_err(|e| format!("connessione a PipeWire: {e:?}"))?;

    // Proprietà dello stream.
    let props = pipewire::properties::properties! {
        *pipewire::keys::MEDIA_TYPE => "Video",
        *pipewire::keys::MEDIA_CATEGORY => "Capture",
        *pipewire::keys::MEDIA_ROLE => "Screen",
    };

    let stream = StreamBox::new(&core, "colore-schermo-capture", props)
        .map_err(|e| format!("stream PipeWire: {e:?}"))?;

    // Formato video negoziato (larghezza/altezza).
    let formato_larghezza: Rc<RefCell<u32>> = Rc::new(RefCell::new(0));
    let formato_altezza: Rc<RefCell<u32>> = Rc::new(RefCell::new(0));
    let fw = Rc::clone(&formato_larghezza);
    let fh = Rc::clone(&formato_altezza);
    let colore_cb = Arc::clone(&colore);

    let _listener = stream
        .add_local_listener_with_user_data(())
        .state_changed(|_, _, _old, _new| {
            // Cambio di stato dello stream (Connecting → Paused → Streaming).
        })
        .param_changed(move |_, _, id, pod| {
            use pipewire::spa::param::ParamType;
            if id != ParamType::Format.as_raw() {
                return;
            }
            if let Some(pod) = pod {
                if let Some((w, h)) = analizza_formato(pod) {
                    *fw.borrow_mut() = w;
                    *fh.borrow_mut() = h;
                }
            }
        })
        .process(move |stream, _| {
            if let Some(mut buffer) = stream.dequeue_buffer() {
                let larghezza = *formato_larghezza.borrow();
                let altezza = *formato_altezza.borrow();

                let datas = buffer.datas_mut();
                if !datas.is_empty() {
                    if let Some(data) = datas[0].data() {
                        if larghezza > 0 && altezza > 0 {
                            // Assume BGRx (formato comune, come a monte).
                            let (r, g, b) = colore_medio(data, larghezza, altezza, true);
                            if let Ok(mut c) = colore_cb.lock() {
                                *c = (r, g, b);
                            }
                        }
                    }
                }
            }
        })
        .register()
        .map_err(|e| format!("listener PipeWire: {e:?}"))?;

    // Parametri del formato video (BGRx comune; RGBx/RGBA/BGRA come fallback).
    let mut params_buffer = vec![0u8; 1024];
    let obj = pw::spa::pod::object!(
        pw::spa::utils::SpaTypes::ObjectParamFormat,
        pw::spa::param::ParamType::EnumFormat,
        pw::spa::pod::property!(
            pw::spa::param::format::FormatProperties::MediaType,
            Id,
            pw::spa::param::format::MediaType::Video
        ),
        pw::spa::pod::property!(
            pw::spa::param::format::FormatProperties::MediaSubtype,
            Id,
            pw::spa::param::format::MediaSubtype::Raw
        ),
        pw::spa::pod::property!(
            pw::spa::param::format::FormatProperties::VideoFormat,
            Choice,
            Enum,
            Id,
            pw::spa::param::video::VideoFormat::BGRx,
            pw::spa::param::video::VideoFormat::BGRx,
            pw::spa::param::video::VideoFormat::RGBx,
            pw::spa::param::video::VideoFormat::RGBA,
            pw::spa::param::video::VideoFormat::BGRA
        ),
        pw::spa::pod::property!(
            pw::spa::param::format::FormatProperties::VideoSize,
            Choice,
            Range,
            Rectangle,
            pw::spa::utils::Rectangle {
                width: 320,
                height: 240
            },
            pw::spa::utils::Rectangle {
                width: 1,
                height: 1
            },
            pw::spa::utils::Rectangle {
                width: 4096,
                height: 4096
            }
        ),
        pw::spa::pod::property!(
            pw::spa::param::format::FormatProperties::VideoFramerate,
            Choice,
            Range,
            Fraction,
            pw::spa::utils::Fraction {
                num: FPS_PIPEWIRE,
                denom: 1
            },
            pw::spa::utils::Fraction { num: 0, denom: 1 },
            pw::spa::utils::Fraction { num: 60, denom: 1 }
        )
    );

    let pod = pw::spa::pod::serialize::PodSerializer::serialize(
        std::io::Cursor::new(&mut params_buffer),
        &pw::spa::pod::Value::Object(obj),
    )
    .map_err(|e| format!("serializzazione dei parametri PipeWire: {e:?}"))?
    .0
    .into_inner();

    let pod = pw::spa::pod::Pod::from_bytes(pod).ok_or("pod PipeWire non creabile")?;

    // Collega lo stream al nodo dello screencast.
    stream
        .connect(
            Direction::Input,
            Some(node_id),
            StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS,
            &mut [pod],
        )
        .map_err(|e| format!("connessione dello stream PipeWire: {e:?}"))?;

    // Loop del mainloop: processa gli eventi PipeWire (che guidano i callback
    // dello stream) finché non arriva lo stop.
    let loop_ = main_loop.loop_();
    while !stop.load(Ordering::SeqCst) {
        let n_eventi = loop_.iterate(Duration::from_millis(50));
        if n_eventi < 0 {
            return Err(format!("iterate PipeWire fallito: {n_eventi}"));
        }
    }
    Ok(())
}

/// Legge la dimensione video da un pod di formato SPA.
fn analizza_formato(pod: &pipewire::spa::pod::Pod) -> Option<(u32, u32)> {
    use pipewire::spa::param::video::VideoInfoRaw;

    let mut info = VideoInfoRaw::new();
    if info.parse(pod).is_ok() {
        let size = info.size();
        if size.width > 0 && size.height > 0 {
            return Some((size.width, size.height));
        }
    }
    None
}

/// Colore medio RGB campionando una griglia di pixel sul frame intero
/// (16x16 = 256 campioni invece di milioni). Assume BGRA o RGBA (4 byte per
/// pixel), come `compute_average_color` a monte con region a schermo intero.
fn colore_medio(data: &[u8], larghezza: u32, altezza: u32, e_bgra: bool) -> (u8, u8, u8) {
    if larghezza == 0 || altezza == 0 || data.len() < (larghezza * altezza * 4) as usize {
        return (0, 0, 0);
    }

    let stride = larghezza * 4; // byte per riga
    let (mut r_sum, mut g_sum, mut b_sum) = (0u32, 0u32, 0u32);
    let mut conteggio = 0u32;

    // Campiona una griglia di punti attraverso il frame.
    for gy in 0..GRIGLIA {
        let y = (gy * altezza / GRIGLIA) as usize;
        let offset_riga = y * stride as usize;

        for gx in 0..GRIGLIA {
            let x = (gx * larghezza / GRIGLIA) as usize;
            let offset_pixel = offset_riga + x * 4;

            if offset_pixel + 3 < data.len() {
                if e_bgra {
                    b_sum += data[offset_pixel] as u32;
                    g_sum += data[offset_pixel + 1] as u32;
                    r_sum += data[offset_pixel + 2] as u32;
                } else {
                    r_sum += data[offset_pixel] as u32;
                    g_sum += data[offset_pixel + 1] as u32;
                    b_sum += data[offset_pixel + 2] as u32;
                }
                conteggio += 1;
            }
        }
    }

    if conteggio == 0 {
        return (0, 0, 0);
    }

    (
        (r_sum / conteggio) as u8,
        (g_sum / conteggio) as u8,
        (b_sum / conteggio) as u8,
    )
}
