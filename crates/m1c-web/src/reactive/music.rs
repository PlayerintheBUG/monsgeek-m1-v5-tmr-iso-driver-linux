//! Modalità "music": cattura audio da PulseAudio/PipeWire-pulse (sorgente
//! monitor dell'uscita predefinita), analisi FFT a 16 bande e invio del
//! comando 0x0D SET_AUDIO_VIZ alla tastiera (~30 frame/s).
//!
//! Adattato da monsgeek-akko-linux (iot_driver_linux/src/audio_reactive.rs e
//! pulse.rs), GPL-3.0.
//!
//! Architettura (semplificata rispetto a monte): un thread di cattura fa le
//! letture PulseAudio bloccanti in un buffer ad anello; il task tokio di invio
//! legge gli ultimi FFT_SIZE campioni, fa FFT + AGC + bande e spedisce i
//! livelli con 0x0D a ~30 Hz. Se il send fallisce (tastiera scollegata) il loop
//! si ferma da solo e ferma anche il thread di cattura.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use libpulse_binding::callbacks::ListResult;
use libpulse_binding::context::{Context, FlagSet, State as ContextState};
use libpulse_binding::def::BufferAttr;
use libpulse_binding::mainloop::standard::{IterateResult, Mainloop};
use libpulse_binding::operation::{Operation, State as OpState};
use libpulse_binding::sample::{Format, Spec};
use libpulse_binding::stream::Direction;
use libpulse_simple_binding::Simple;
use spectrum_analyzer::scaling::divide_by_N_sqrt;
use spectrum_analyzer::windows::hann_window;
use spectrum_analyzer::{samples_fft_to_spectrum, FrequencyLimit};

use m1c_transport::ChecksumType;

use super::protocol;
use super::{Interno, Modo, Sessione};

/// Frequenza di invio dei frame alla tastiera (~30 Hz).
const HZ_INVIO: u64 = 30;
/// Frequenza di cattura fissa; il percorso FFT assume mono f32 a questo rate.
const SAMPLE_RATE: u32 = 44100;
/// Numero di bande di frequenza analizzate: 1:1 con le 16 bande audio-viz del
/// dispositivo (il firmware somma ogni coppia di bande adiacenti in una delle
/// 8 colonne).
const NUM_BANDE: usize = 16;
/// Dimensione FFT (potenza di 2): 2048 ≈ 21 Hz/bin a 44,1 kHz, come l'app
/// ufficiale; dà la risoluzione del basso di cui il beat ha bisogno.
const FFT_SIZE: usize = 2048;
/// Finestra di frequenza delle bande: come la viz "musica" ufficiale si guarda
/// il basso (kick/bass/low-mids) — 16 bande lineari su questo intervallo.
const BANDA_LO_HZ: f32 = 20.0;
const BANDA_HI_HZ: f32 = 720.0;

/// AGC di volume: il riferimento segue i picchi all'istante (nessuna banda può
/// superarlo → niente clipping) e decade piano tra un colpo e l'altro, così i
/// passagei tranquilli restano bassi. Auto-calibrante, niente costante assoluta.
const AGC_RELEASE: f32 = 0.99;
/// Piccolo floor per evitare divide-by-zero (il silenzio vero dà zeri).
const AGC_EPS: f32 = 1e-6;
/// Curva percettiva (<1 solleva le bande più quiete per visibilità), dato che
/// non siamo in un vero dominio dB.
const LEVEL_CURVE: f32 = 0.6;
/// Decadimento per frame del peak-hold: le barre salgono all'istante (attacco
/// veloce) e scendono di questo fattore a ogni frame FFT, per un beat punchy.
const DECAY: f32 = 0.85;

/// Avvia la modalità musica: apre la cattura audio, imposta la modalità luci 22
/// (MusicBars) riusando la luminosità corrente, avvia il thread di cattura e il
/// task di invio. Restituisce la Sessione da registrare nello stato condiviso.
pub(crate) async fn avvia(interno: Arc<Interno>) -> Result<Sessione, String> {
    // 1. Cattura audio: la sorgente è il monitor dell'uscita predefinita (come
    //    a monte). Apertura bloccante → spawn_blocking.
    let simple = tokio::task::spawn_blocking(apri_cattura)
        .await
        .map_err(|e| format!("thread di apertura audio interrotto: {e}"))??;

    // 2. Modalità luci 22 (MusicBars), riusando la luminosità corrente (fallback
    //    4 se la query GET_LEDPARAM fallisce, come a monte).
    let luminosita = protocol::leggi_parametri_led(&interno.owner)
        .await
        .luminosita;
    interno
        .owner
        .send_report(
            protocol::CMD_SET_LEDPARAM,
            protocol::frame_ledparam_musica(luminosita),
            ChecksumType::Bit8,
        )
        .await
        .map_err(|e| format!("impostazione della modalità musica fallita: {e}"))?;

    // 3. Thread di cattura: letture PulseAudio bloccanti → buffer ad anello.
    let stop = Arc::new(AtomicBool::new(false));
    let buffer: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::with_capacity(FFT_SIZE * 2)));
    {
        let stop = Arc::clone(&stop);
        let buffer = Arc::clone(&buffer);
        std::thread::Builder::new()
            .name("m1c-reactive-audio".into())
            .spawn(move || thread_cattura(simple, buffer, stop))
            .map_err(|e| format!("avvio del thread di cattura fallito: {e}"))?;
    }

    // 4. Stato "music" PRIMA di spawnare il task di invio: se il task muore
    //    subito (tastiera staccata), la sua uscita rimette lo stato a "off".
    let generazione = {
        let mut stato = interno.stato.lock().unwrap();
        stato.modo = Modo::Music;
        stato.generazione
    };

    // 5. Task di invio (tokio): FFT + AGC + bande → 0x0D a ~30 Hz.
    let invio = {
        let interno = Arc::clone(&interno);
        let stop = Arc::clone(&stop);
        let buffer = Arc::clone(&buffer);
        tokio::spawn(async move { task_invio(interno, generazione, buffer, stop).await })
    };

    Ok(Sessione {
        stop,
        invio,
        #[cfg(feature = "screen")]
        portale: None,
    })
}

/// Loop di invio della modalità musica (task tokio).
async fn task_invio(
    interno: Arc<Interno>,
    generazione: u64,
    buffer: Arc<Mutex<Vec<f32>>>,
    stop: Arc<AtomicBool>,
) {
    let intervallo = Duration::from_millis(1000 / HZ_INVIO);
    let mut bande = [0.0f32; NUM_BANDE];
    let mut riferimento = 0.0f32; // AGC peak follower
    let mut contati = 0u32;
    let mut contatore_inizio = Instant::now();

    while !stop.load(Ordering::SeqCst) {
        let inizio = Instant::now();

        // Ultimi FFT_SIZE campioni dal buffer ad anello (zeri se non ce n'è
        // ancora abbastanza).
        let campioni = {
            let b = buffer.lock().unwrap();
            if b.len() >= FFT_SIZE {
                b[b.len() - FFT_SIZE..].to_vec()
            } else {
                vec![0.0; FFT_SIZE]
            }
        };

        let grezzo = analizza_spettro(&campioni, SAMPLE_RATE);

        // AGC: il riferimento segue il picco del frame all'istante e decade
        // piano; poi normalizzazione + curva percettiva + peak-hold con
        // decadimento (attacco istantaneo, caduta esponenziale).
        let picco = grezzo.iter().copied().fold(0.0f32, f32::max);
        riferimento = picco.max(riferimento * AGC_RELEASE);
        let rif = riferimento.max(AGC_EPS);
        for (b, &g) in bande.iter_mut().zip(grezzo.iter()) {
            let norm = (g / rif).clamp(0.0, 1.0);
            let v = norm.powf(LEVEL_CURVE).clamp(0.0, 1.0);
            *b = if v > *b { v } else { *b * DECAY };
        }

        let livelli = protocol::bande_a_livelli(&bande);
        let data = protocol::frame_audio_viz(&livelli);
        if interno
            .owner
            .send_report(protocol::CMD_SET_AUDIO_VIZ, data, ChecksumType::Bit7)
            .await
            .is_err()
        {
            // Tastiera scollegata (o owner offline): il loop si ferma da solo
            // e ferma anche il thread di cattura.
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

/// Thread di cattura: letture PulseAudio bloccanti → buffer ad anello di
/// campioni f32 (come `AudioCapture::start` a monte).
fn thread_cattura(simple: Simple, buffer: Arc<Mutex<Vec<f32>>>, stop: Arc<AtomicBool>) {
    // ~6 ms di audio per lettura: bassa latenza pur pollando `stop`.
    const READ_SAMPLES: usize = 256;
    let mut byte_buf = vec![0u8; READ_SAMPLES * 4];
    while !stop.load(Ordering::SeqCst) {
        if simple.read(&mut byte_buf).is_err() {
            break;
        }
        if let Ok(mut b) = buffer.lock() {
            b.extend(
                byte_buf
                    .chunks_exact(4)
                    .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])),
            );
            if b.len() > FFT_SIZE * 4 {
                let drain_to = b.len() - FFT_SIZE * 2;
                b.drain(..drain_to);
            }
        }
    }
}

/// Analizza i campioni in [`NUM_BANDE`] magnitudini medie (lineari).
///
/// Come a monte: finestra di Hann, FFT e bande lineari tra [`BANDA_LO_HZ`] e
/// [`BANDA_HI_HZ`]; restituisce zeri sul silenzio. La AGC e la curva le
/// applica il chiamante.
fn analizza_spettro(campioni: &[f32], sample_rate: u32) -> [f32; NUM_BANDE] {
    let mut bande = [0.0f32; NUM_BANDE];

    if campioni.len() < FFT_SIZE {
        return bande;
    }
    let picco = campioni.iter().map(|s| s.abs()).fold(0.0f32, f32::max);
    if picco < 0.001 {
        return bande; // silenzio
    }

    let finestrati: Vec<f32> = hann_window(&campioni[..FFT_SIZE]).to_vec();
    let limite = FrequencyLimit::Range(BANDA_LO_HZ, BANDA_HI_HZ);
    let spettro = match samples_fft_to_spectrum(
        &finestrati,
        sample_rate,
        limite,
        Some(&divide_by_N_sqrt),
    ) {
        Ok(s) => s,
        Err(_) => return bande,
    };

    // Magnitudine media per banda lineare.
    let passo = (BANDA_HI_HZ - BANDA_LO_HZ) / NUM_BANDE as f32;
    let mut conteggi = [0u32; NUM_BANDE];
    for (freq, magnitudine) in spettro.data().iter() {
        let idx = ((freq.val() - BANDA_LO_HZ) / passo) as usize;
        if idx < NUM_BANDE {
            bande[idx] += magnitudine.val();
            conteggi[idx] += 1;
        }
    }
    for (banda, &c) in bande.iter_mut().zip(conteggi.iter()) {
        if c > 0 {
            *banda /= c as f32;
        }
    }
    bande
}

// ---------------------------------------------------------------------------
// PulseAudio: risoluzione della sorgente e apertura dello stream (adattato da
// pulse.rs a monte; solo il percorso "predefinito", senza selettore devices).
// ---------------------------------------------------------------------------

/// Nome dell'applicazione e dello stream (come a monte).
const APP_NAME: &str = "m1c-web";
const STREAM_NAME: &str = "audio-reactive";

/// Una sorgente di cattura (input o monitor di sink).
#[derive(Clone)]
struct Sorgente {
    name: String,
    is_monitor: bool,
}

/// Apre la cattura sulla sorgente predefinita: monitor dell'uscita
/// predefinita, altrimenti il primo monitor, altrimenti la prima sorgente.
fn apri_cattura() -> Result<Simple, String> {
    let sorgente = risolvi_sorgente()?;
    apri_record(&sorgente.name)
}

/// Crea un context, esegue `azione`, poi disconnette.
fn con_context<T>(
    azione: impl FnOnce(&mut Mainloop, &Context) -> Result<T, String>,
) -> Result<T, String> {
    let mut mainloop = Mainloop::new().ok_or("mainloop PulseAudio non creabile")?;
    let mut context =
        Context::new(&mainloop, APP_NAME).ok_or("context PulseAudio non creabile")?;
    context
        .connect(None, FlagSet::NOFLAGS, None)
        .map_err(|e| format!("connessione PulseAudio fallita: {e}"))?;

    loop {
        pompa(&mut mainloop)?;
        match context.get_state() {
            ContextState::Ready => break,
            ContextState::Failed => return Err("context PulseAudio in errore".into()),
            ContextState::Terminated => return Err("context PulseAudio terminato".into()),
            _ => {}
        }
    }

    let risultato = azione(&mut mainloop, &context);
    context.disconnect();
    risultato
}

/// Un'iterazione bloccante del mainloop, con errore mappato.
fn pompa(mainloop: &mut Mainloop) -> Result<(), String> {
    match mainloop.iterate(true) {
        IterateResult::Success(_) => Ok(()),
        IterateResult::Quit(_) => Err("mainloop PulseAudio chiuso".into()),
        IterateResult::Err(e) => Err(format!("mainloop PulseAudio in errore: {e}")),
    }
}

/// Pompa il mainloop finché `op` non è finita.
fn attendi_op<T: ?Sized>(mainloop: &mut Mainloop, op: &Operation<T>) -> Result<(), String> {
    loop {
        pompa(mainloop)?;
        match op.get_state() {
            OpState::Done => return Ok(()),
            OpState::Cancelled => return Err("operazione PulseAudio annullata".into()),
            OpState::Running => {}
        }
    }
}

/// Elenca tutte le sorgenti di cattura (input + monitor di sink).
fn lista_sorgenti() -> Result<Vec<Sorgente>, String> {
    con_context(|mainloop, context| {
        let sorgenti = Rc::new(RefCell::new(Vec::new()));
        let collected = Rc::clone(&sorgenti);
        let op = context.introspect().get_source_info_list(move |res| {
            if let ListResult::Item(info) = res {
                collected.borrow_mut().push(Sorgente {
                    name: info.name.as_deref().unwrap_or_default().to_string(),
                    is_monitor: info.monitor_of_sink.is_some(),
                });
            }
        });
        attendi_op(mainloop, &op)?;
        let collected = sorgenti.borrow().clone();
        Ok(collected)
    })
}

/// Il monitor della sink predefinita (`<sink>.monitor`), se scopribile.
fn monitor_predefinito() -> Option<String> {
    con_context(|mainloop, context| {
        let nome = Rc::new(RefCell::new(None));
        let collected = Rc::clone(&nome);
        let op = context.introspect().get_server_info(move |info| {
            *collected.borrow_mut() = info.default_sink_name.as_deref().map(str::to_string);
        });
        attendi_op(mainloop, &op)?;
        let risolto = nome.borrow().clone();
        Ok(risolto)
    })
    .ok()
    .flatten()
    .map(|sink| format!("{sink}.monitor"))
}

/// Risolve la sorgente di cattura predefinita (come `resolve_source(None)` a
/// monte): monitor dell'uscita predefinita, altrimenti il primo monitor,
/// altrimenti la prima sorgente.
fn risolvi_sorgente() -> Result<Sorgente, String> {
    let sorgenti = lista_sorgenti()?;
    if sorgenti.is_empty() {
        return Err("nessuna sorgente di cattura PulseAudio trovata".into());
    }

    if let Some(def) = monitor_predefinito() {
        if let Some(s) = sorgenti.iter().find(|s| s.name == def) {
            return Ok(s.clone());
        }
    }
    if let Some(s) = sorgenti.iter().find(|s| s.is_monitor) {
        return Ok(s.clone());
    }
    Ok(sorgenti[0].clone())
}

/// Apre uno stream di registrazione bloccante (mono f32 @ [`SAMPLE_RATE`])
/// sulla sorgente `source`.
fn apri_record(source: &str) -> Result<Simple, String> {
    let spec = Spec {
        format: Format::F32le,
        channels: 1,
        rate: SAMPLE_RATE,
    };
    if !spec.is_valid() {
        return Err("specifiche di campionamento PulseAudio non valide".into());
    }
    // Fragmenti piccoli così il monitor avanza in modo continuo. Il default del
    // server può essere molto grande (~centinaia di ms), che farebbe avanzare
    // l'audio — e quindi la viz — solo qualche volta al secondo.
    // ~10 ms di mono f32.
    let frag = (SAMPLE_RATE / 100) * 4;
    let attr = BufferAttr {
        maxlength: frag * 4,
        tlength: u32::MAX,
        prebuf: u32::MAX,
        minreq: u32::MAX,
        fragsize: frag,
    };
    Simple::new(
        None,         // server predefinito
        APP_NAME,     // nome applicazione
        Direction::Record,
        Some(source), // nome sorgente
        STREAM_NAME,  // descrizione stream
        &spec,
        None,        // mappa canali predefinita
        Some(&attr), // frammenti piccoli per cattura a bassa latenza
    )
    .map_err(|e| format!("apertura della sorgente PulseAudio '{source}' fallita: {e}"))
}
