//! Calibrazione della corsa dei tasti magnetici (M1 V5 TMR, firmware V501).
//!
//! I comandi grezzi `0x1C` (calibrazione a riposo) e `0x1E` (calibrazione a
//! tasto premuto) restano VIETATI nel percorso `set` (traffic.rs): li manda solo
//! questo modulo, sempre nell'ordine giusto. Motivo (analisi del firmware, vedi
//! ui/CALIBRAZIONE-E-SWITCH.md): lo "stop" del riposo (`0x1C 0`) salva in flash
//! la media somma/conteggi per tasto **senza controllare che i conteggi siano
//! diversi da zero** (0x0800DA54); uno stop senza un avvio che abbia raccolto
//! campioni salverebbe valori nulli. Allo stesso modo `0x1E 0` senza `0x1E 1`
//! salverebbe minimi non inizializzati.
//!
//! Sequenza (come la webapp ufficiale, con il riposo tenuto più a lungo come il
//! driver open source):
//! 1. `0x1C 1`, attesa `riposo_ms` a tasti rilasciati, `0x1C 0` → il firmware
//!    salva la tabella "riposo" (0x08032000);
//! 2. attesa del salvataggio, poi `0x1E 1` → fase "premuto": l'utente preme ogni
//!    tasto fino in fondo; l'avanzamento si legge con `0xE5` sub `0xFE`;
//! 3. `0x1E 0` (op `calibration_finish`) → il firmware salva la tabella
//!    "premuto" (0x08032800). I tasti non premuti a sufficienza tengono il valore
//!    precedente (0x0800DC60).
//!
//! La sequenza gira in un task separato: se il client WebSocket si chiude a metà
//! non viene interrotta tra `0x1C 1` e `0x1C 0`. Se la fase "premuto" resta
//! aperta per più di [`TIMEOUT_PREMUTO`] il modulo la chiude da solo.
//!
//! Scollegamento: ogni evento connesso/scollegato dell'owner incrementa
//! un'"epoca". Avvio e stop vengono inviati solo se l'epoca è la stessa del
//! loro avvio: se la tastiera è stata scollegata (anche se poi ricollegata) il
//! firmware ha perso la calibrazione in RAM, quindi la fase si annulla SENZA
//! mandare lo stop (che finirebbe a un firmware non in calibrazione).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use m1c_transport::ChecksumType;
use tracing::{info, warn};

use crate::owner::DeviceOwner;

/// SET_MAGNETISM_CAL: calibrazione a riposo.
pub const CMD_CAL_RIPOSO: u8 = 0x1C;
/// SET_MAGNETISM_MAXIMUM_CALIBRATION: calibrazione a tasto premuto.
pub const CMD_CAL_PREMUTO: u8 = 0x1E;

/// Durata minima/massima della fase a riposo.
pub const RIPOSO_MIN_MS: u64 = 1500;
pub const RIPOSO_MAX_MS: u64 = 5000;
/// Attesa dopo lo stop del riposo (salvataggio di una pagina flash).
const ATTESA_SALVATAGGIO: Duration = Duration::from_millis(1000);
/// Chiusura automatica della fase "premuto".
pub const TIMEOUT_PREMUTO: Duration = Duration::from_secs(10 * 60);

/// Fase della calibrazione.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fase {
    Inattiva,
    Riposo,
    Premuto,
}

impl Fase {
    pub fn as_str(&self) -> &'static str {
        match self {
            Fase::Inattiva => "idle",
            Fase::Riposo => "rest",
            Fase::Premuto => "press",
        }
    }
}

struct Stato {
    fase: Fase,
    inizio: Option<Instant>,
    /// Cambia a ogni nuova calibrazione: il timeout di una vecchia fase non
    /// chiude quella nuova.
    generazione: u64,
    /// Epoca della connessione all'avvio della calibrazione.
    epoca: u64,
    /// Sessione dell'owner all'avvio: ogni invio è legato a questa sessione e
    /// l'owner lo scarta se nel frattempo la tastiera è stata ricollegata.
    sessione: u64,
}

/// Payload di `send_report` per `0x1C`/`0x1E`: `[acceso]` + padding, con lo slot
/// del checksum Bit7 in `data[6]` (stesso formato degli altri SET a 8 byte).
pub fn payload(acceso: bool) -> Vec<u8> {
    vec![u8::from(acceso), 0, 0, 0, 0, 0, 0]
}

/// Handle clonabile: lo stato vive nel server.
#[derive(Clone)]
pub struct Calibrazione {
    owner: DeviceOwner,
    stato: Arc<Mutex<Stato>>,
    /// Incrementata a ogni evento connesso/scollegato della tastiera.
    epoca: Arc<AtomicU64>,
    /// Serializza avvio e fine.
    op: Arc<tokio::sync::Mutex<()>>,
}

impl Calibrazione {
    pub fn new(owner: DeviceOwner) -> Self {
        let me = Self {
            stato: Arc::new(Mutex::new(Stato {
                fase: Fase::Inattiva,
                inizio: None,
                generazione: 0,
                epoca: 0,
                sessione: 0,
            })),
            epoca: Arc::new(AtomicU64::new(0)),
            op: Arc::new(tokio::sync::Mutex::new(())),
            owner,
        };
        // Sorveglia connessioni/scollegamenti: cambia epoca e annulla la fase.
        let mut eventi = me.owner.subscribe();
        let sorv = me.clone();
        tokio::spawn(async move {
            loop {
                match eventi.recv().await {
                    Ok(_) | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        sorv.epoca.fetch_add(1, Ordering::SeqCst);
                        let mut s = sorv.stato.lock().unwrap();
                        if s.fase != Fase::Inattiva {
                            warn!("calibrazione annullata: tastiera scollegata o ricollegata");
                            s.fase = Fase::Inattiva;
                            s.inizio = None;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });
        me
    }

    /// Vero se dalla partenza della calibrazione non ci sono stati
    /// collegamenti/scollegamenti e la fase è quella attesa.
    fn ancora_valida(&self, fase: Fase) -> bool {
        let s = self.stato.lock().unwrap();
        s.fase == fase && s.epoca == self.epoca.load(Ordering::SeqCst)
    }

    /// (fase, secondi dall'inizio della fase).
    pub fn stato(&self) -> (Fase, u64) {
        let s = self.stato.lock().unwrap();
        (s.fase, s.inizio.map(|t| t.elapsed().as_secs()).unwrap_or(0))
    }

    fn imposta(&self, fase: Fase) -> u64 {
        let mut s = self.stato.lock().unwrap();
        s.fase = fase;
        s.inizio = if fase == Fase::Inattiva { None } else { Some(Instant::now()) };
        if fase == Fase::Riposo {
            s.generazione += 1;
            s.epoca = self.epoca.load(Ordering::SeqCst);
            s.sessione = self.owner.session();
        }
        s.generazione
    }

    async fn invia(&self, cmd: u8, acceso: bool) -> Result<(), String> {
        let sessione = self.stato.lock().unwrap().sessione;
        self.owner
            .send_report_in_session(cmd, payload(acceso), ChecksumType::Bit7, sessione)
            .await
            .map_err(|e| format!("invio di 0x{cmd:02X} {} non riuscito: {e}", u8::from(acceso)))
    }

    /// Fase a riposo completa e avvio della fase "premuto". Ritorna quando la
    /// tastiera è in fase "premuto" (dopo circa `riposo_ms` + 1 s).
    pub async fn avvia(&self, riposo_ms: u64) -> Result<(), String> {
        let riposo = Duration::from_millis(riposo_ms.clamp(RIPOSO_MIN_MS, RIPOSO_MAX_MS));
        let me = self.clone();
        // Task separato: non deve essere interrotto a metà se il client chiude.
        tokio::spawn(async move { me.sequenza_avvio(riposo).await })
            .await
            .map_err(|e| format!("calibrazione interrotta: {e}"))?
    }

    async fn sequenza_avvio(&self, riposo: Duration) -> Result<(), String> {
        let _op = self.op.lock().await;
        if self.stato().0 != Fase::Inattiva {
            return Err("calibrazione già in corso".into());
        }
        if self.owner.snapshot().await.is_empty() {
            return Err("tastiera non collegata".into());
        }
        let generazione = self.imposta(Fase::Riposo);
        info!("calibrazione: fase a riposo ({} ms)", riposo.as_millis());
        if let Err(e) = self.invia(CMD_CAL_RIPOSO, true).await {
            // L'avvio non è arrivato: il firmware non è in calibrazione.
            self.imposta(Fase::Inattiva);
            return Err(e);
        }
        tokio::time::sleep(riposo).await;
        if !self.ancora_valida(Fase::Riposo) {
            // Scollegata durante il riposo: NON mandare lo stop.
            self.imposta(Fase::Inattiva);
            return Err("tastiera scollegata durante la misura a riposo: niente salvato".into());
        }
        if let Err(e) = self.invia(CMD_CAL_RIPOSO, false).await {
            // Tastiera staccata: i flag del firmware sono in RAM, non salva nulla.
            self.imposta(Fase::Inattiva);
            return Err(e);
        }
        tokio::time::sleep(ATTESA_SALVATAGGIO).await;
        if !self.ancora_valida(Fase::Riposo) {
            self.imposta(Fase::Inattiva);
            return Err("tastiera scollegata dopo la misura a riposo".into());
        }
        if let Err(e) = self.invia(CMD_CAL_PREMUTO, true).await {
            self.imposta(Fase::Inattiva);
            return Err(e);
        }
        {
            // Passa a "premuto" mantenendo generazione ed epoca dell'avvio.
            let mut st = self.stato.lock().unwrap();
            st.fase = Fase::Premuto;
            st.inizio = Some(Instant::now());
        }
        info!("calibrazione: fase a tasto premuto");
        // Chiusura automatica se nessuno termina la fase.
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(TIMEOUT_PREMUTO).await;
            let ancora = {
                let s = me.stato.lock().unwrap();
                s.fase == Fase::Premuto && s.generazione == generazione
            };
            if ancora {
                warn!("calibrazione: fase a tasto premuto chiusa per timeout");
                let _ = me.termina().await;
            }
        });
        Ok(())
    }

    /// Chiude la fase "premuto" (il firmware salva). Errore se non è aperta.
    pub async fn termina(&self) -> Result<(), String> {
        let me = self.clone();
        tokio::spawn(async move {
            let _op = me.op.lock().await;
            if !me.ancora_valida(Fase::Premuto) {
                return Err("nessuna calibrazione da terminare".to_string());
            }
            let r = me.invia(CMD_CAL_PREMUTO, false).await;
            // Riuscito: il firmware salva. Fallito: tastiera staccata, i flag
            // in RAM sono persi e non salva nulla. In entrambi i casi è finita.
            me.imposta(Fase::Inattiva);
            if r.is_ok() {
                tokio::time::sleep(ATTESA_SALVATAGGIO).await;
                info!("calibrazione: terminata");
            }
            r
        })
        .await
        .map_err(|e| format!("fine calibrazione interrotta: {e}"))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payload_acceso_spento() {
        assert_eq!(payload(true), vec![1, 0, 0, 0, 0, 0, 0]);
        assert_eq!(payload(false), vec![0, 0, 0, 0, 0, 0, 0]);
    }

    #[test]
    fn nomi_delle_fasi() {
        assert_eq!(Fase::Inattiva.as_str(), "idle");
        assert_eq!(Fase::Riposo.as_str(), "rest");
        assert_eq!(Fase::Premuto.as_str(), "press");
    }

    #[test]
    fn comandi_grezzi_restano_vietati_nel_percorso_set() {
        use crate::traffic::{write_verdict, WriteVerdict};
        for cmd in [CMD_CAL_RIPOSO, CMD_CAL_PREMUTO] {
            for v in [0u8, 1] {
                assert!(
                    !matches!(write_verdict(&[cmd, v]), WriteVerdict::Allowed),
                    "0x{cmd:02X} {v} non deve passare dal percorso set"
                );
            }
        }
    }
}
