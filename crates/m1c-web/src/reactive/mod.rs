//! Luci reattive "musica" e "colore dello schermo" per la MonsGeek M1 V5 TMR.
//!
//! Adattato da monsgeek-akko-linux (iot_driver_linux/src/audio_reactive.rs,
//! pulse.rs, screen_capture.rs, screen_calib.rs, protocol.rs), GPL-3.0.
//!
//! Due modalità, attivate dalla WebSocket della UI (op `reactive`):
//! - `music`: cattura audio da PulseAudio/PipeWire-pulse (monitor dell'uscita
//!   predefinita), FFT a 16 bande e invio del comando 0x0D SET_AUDIO_VIZ
//!   (~30 frame/s);
//! - `screen`: colore medio dello schermo via portale ScreenCast (ashpd) +
//!   PipeWire e invio di 0x0E SET_SCREEN_COLOR (~25 frame/s).
//!
//! Lo stato vive qui, condiviso via UiState: lo streaming continua anche se il
//! browser si chiude. Avviare una modalità ferma l'altra; prima dello streaming
//! si imposta la modalità luci sulla tastiera (0x07 SET_LEDPARAM: 22 per la
//! musica, 21 per lo schermo), riusando luminosità/colore correnti come fa il
//! codice a monte. Se la tastiera si scollega, il loop di invio si ferma da solo
//! (send_report restituisce errore) e lo stato torna "off".
//!
//! I frame 0x0D/0x0E NON vengono registrati nel traffic log da questo modulo
//! (troppi, ~30/s): passano solo per DeviceOwner::send_report.
//!
//! Le due catture stanno dietro feature Cargo: `music` (audio) e `screen`
//! (schermo), entrambe nei default. Senza nessuna delle due il modulo è uno
//! stub che risponde con un errore chiaro.

use crate::owner::DeviceOwner;

#[cfg(any(feature = "music", feature = "screen"))]
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
#[cfg(any(feature = "music", feature = "screen"))]
use std::sync::{Arc, Mutex};

#[cfg(any(feature = "music", feature = "screen"))]
use tokio::task::JoinHandle;

#[cfg(feature = "music")]
mod music;
#[cfg(feature = "screen")]
mod screen;

/// Frame del protocollo reattivo e parametri LED (funzioni pure, testate).
#[cfg(any(feature = "music", feature = "screen"))]
mod protocol;

/// Modalità reattiva.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Modo {
    Off,
    Music,
    Screen,
}

impl Modo {
    /// Nome nel protocollo WebSocket (`off`, `music`, `screen`).
    pub fn as_str(&self) -> &'static str {
        match self {
            Modo::Off => "off",
            Modo::Music => "music",
            Modo::Screen => "screen",
        }
    }

    /// Dalla stringa del protocollo WebSocket.
    pub fn da_nome(nome: &str) -> Option<Modo> {
        match nome {
            "off" => Some(Modo::Off),
            "music" => Some(Modo::Music),
            "screen" => Some(Modo::Screen),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// Implementazione completa (almeno una feature attiva).
// ---------------------------------------------------------------------------

/// Sessione reattiva attiva (una sola alla volta).
#[cfg(any(feature = "music", feature = "screen"))]
struct Sessione {
    /// Flag di stop letto dai task/thread della sessione.
    stop: Arc<AtomicBool>,
    /// Task tokio che invia i frame alla tastiera.
    invio: JoinHandle<()>,
    /// Sessione del portale ScreenCast (solo modalità screen): va chiusa allo
    /// stop, altrimenti l'indicatore di "registrazione" resta acceso e la
    /// sessione del portale resta aperta.
    #[cfg(feature = "screen")]
    portale: Option<screen::PortaleSessione>,
}

/// Stato interno condiviso.
#[cfg(any(feature = "music", feature = "screen"))]
struct Stato {
    /// Generazione della sessione: i task in uscita controllano di essere
    /// ancora la sessione corrente prima di azzerare lo stato.
    generazione: u64,
    modo: Modo,
    sessione: Option<Sessione>,
}

/// Stato condiviso del modulo: l'owner del transport, i frame/s misurati e lo
/// stato della sessione corrente.
#[cfg(any(feature = "music", feature = "screen"))]
struct Interno {
    owner: DeviceOwner,
    /// Frame/s effettivamente inviati dall'ultimo loop di invio (0 quando off).
    hz: AtomicU32,
    stato: Mutex<Stato>,
}

#[cfg(any(feature = "music", feature = "screen"))]
impl Interno {
    /// Chiamato dal task di invio a fine loop (errore di invio → tastiera
    /// scollegata, oppure flag di stop): se siamo ancora la sessione corrente,
    /// lo stato torna "off".
    fn sessione_terminata(&self, generazione: u64) {
        let sessione = {
            let mut stato = self.stato.lock().unwrap();
            if stato.generazione != generazione {
                return; // una sessione più nuova ha già preso il posto
            }
            stato.modo = Modo::Off;
            self.hz.store(0, Ordering::Relaxed);
            stato.sessione.take()
        };
        if let Some(s) = sessione {
            s.stop.store(true, Ordering::SeqCst);
            // Il JoinHandle di questo stesso task viene solo detached
            // droppandolo (nessun abort: il task sta già terminando).
            #[cfg(feature = "screen")]
            if let Some(portale) = s.portale {
                // Chiusura in background: siamo nel task che si sta chiudendo.
                tokio::spawn(async move { portale.chiudi().await; });
            }
        }
    }
}

/// Handle clonabile del modulo reattivo: lo stato vive nel server, non nel
/// client WebSocket.
#[cfg(any(feature = "music", feature = "screen"))]
#[derive(Clone)]
pub struct Reactive {
    interno: Arc<Interno>,
    /// Serializza `avvia`/`ferma`: la negoziazione col portale attende il
    /// dialogo dell'utente e può essere lenta; non vogliamo switch contemporanei.
    operazione: Arc<tokio::sync::Mutex<()>>,
}

#[cfg(any(feature = "music", feature = "screen"))]
impl Reactive {
    /// Nuovo stato reattivo agganciato all'owner del transport.
    pub fn new(owner: DeviceOwner) -> Self {
        Self {
            interno: Arc::new(Interno {
                owner,
                hz: AtomicU32::new(0),
                stato: Mutex::new(Stato {
                    generazione: 0,
                    modo: Modo::Off,
                    sessione: None,
                }),
            }),
            operazione: Arc::new(tokio::sync::Mutex::new(())),
        }
    }

    /// Stato corrente: (modalità, frame/s misurati).
    pub fn stato(&self) -> (Modo, u32) {
        let stato = self.interno.stato.lock().unwrap();
        (stato.modo, self.interno.hz.load(Ordering::Relaxed))
    }

    /// Avvia `modo`, fermando prima l'altra modalità. `Modo::Off` ferma tutto.
    ///
    /// Gli errori di setup (PulseAudio assente, portale ScreenCast negato,
    /// tastiera scollegata) tornano come `Err` con un messaggio chiaro.
    pub async fn avvia(&self, modo: Modo) -> Result<(), String> {
        let _op = self.operazione.lock().await;
        self.ferma_sessione().await;
        let sessione = match modo {
            Modo::Off => return Ok(()),
            Modo::Music => {
                #[cfg(feature = "music")]
                {
                    music::avvia(self.interno.clone()).await?
                }
                #[cfg(not(feature = "music"))]
                {
                    return Err(
                        "modalità \"music\" non compilata: feature cargo `music` disattivata"
                            .into(),
                    );
                }
            }
            Modo::Screen => {
                #[cfg(feature = "screen")]
                {
                    screen::avvia(self.interno.clone()).await?
                }
                #[cfg(not(feature = "screen"))]
                {
                    return Err(
                        "modalità \"screen\" non compilata: feature cargo `screen` disattivata"
                            .into(),
                    );
                }
            }
        };
        self.interno.stato.lock().unwrap().sessione = Some(sessione);
        Ok(())
    }

    /// Ferma la modalità corrente, se c'è.
    pub async fn ferma(&self) {
        let _op = self.operazione.lock().await;
        self.ferma_sessione().await;
    }

    /// Ferma la sessione corrente (chiamato con il lock `operazione` tenuto).
    async fn ferma_sessione(&self) {
        let sessione = {
            let mut stato = self.interno.stato.lock().unwrap();
            // Generazione nuova SUBITO: i task in via di uscita vedranno una
            // generazione diversa e non toccheranno più lo stato.
            stato.generazione += 1;
            stato.modo = Modo::Off;
            self.interno.hz.store(0, Ordering::Relaxed);
            stato.sessione.take()
        };
        let Some(s) = sessione else { return };
        // Segnale di stop: i task/thread escono al giro successivo (≤ ~50 ms);
        // il loro percorso di uscita non tocca lo stato (generazione diversa).
        s.stop.store(true, Ordering::SeqCst);
        drop(s.invio); // detached: il task di invio esce da solo al prossimo giro
        #[cfg(feature = "screen")]
        if let Some(portale) = s.portale {
            portale.chiudi().await;
        }
    }
}

// ---------------------------------------------------------------------------
// Stub senza feature `music`/`screen`: le op WebSocket rispondono errore chiaro.
// ---------------------------------------------------------------------------

/// Handle del modulo reattivo quando nessuna cattura è compilata.
#[cfg(not(any(feature = "music", feature = "screen")))]
#[derive(Clone)]
pub struct Reactive;

#[cfg(not(any(feature = "music", feature = "screen")))]
impl Reactive {
    pub fn new(_owner: DeviceOwner) -> Self {
        Reactive
    }

    pub fn stato(&self) -> (Modo, u32) {
        (Modo::Off, 0)
    }

    pub async fn avvia(&self, _modo: Modo) -> Result<(), String> {
        Err("luci reattive non compilate: attiva le feature cargo `music` o `screen`".into())
    }

    pub async fn ferma(&self) {}
}
