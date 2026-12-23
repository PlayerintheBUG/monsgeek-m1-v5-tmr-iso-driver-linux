//! Mapper: profondità Hall (raw) → stato del pad.
//!
//! Matematica stick:
//!   t = clamp((raw − TRAVEL_LO)/(TRAVEL_HI − TRAVEL_LO), 0, 1) → LUT
//!   (deadzone+saturation+curva) → X = destra−sinistra, Y = giù−su →
//!   clamp circolare (se !square) → smoothing a costante di tempo.
//! Pulsanti e dpad: soglia con isteresi press/release. Trigger analogici con
//! la stessa LUT. rx/ry restano 0: li fusionna l'engine con l'output mouse.

use crate::profile::{Profile, Response};
use crate::vpad::{btn, PadState, AXIS_MAX};

pub const RAW_PER_MM: f32 = 200.0;
/// Corsa "zero" reale in raw (misurato: ~20).
pub const TRAVEL_LO: f32 = 20.0;
/// Fondo corsa in raw: dopo la calibrazione i tasti arrivano a 699–720, così
/// il fondo vale sempre 100% (non 720, che alcune unità non raggiungono).
pub const TRAVEL_HI: f32 = 690.0;

const LUT_SIZE: usize = 1024;
/// Indici depth oltre questo valore non esistono sulla M1: vengono ignorati.
const DEPTH_SLOTS: usize = 128;

pub struct Mapper {
    response: Response,
    stick_only: bool,
    lut: Vec<f32>,
    depths: [u16; DEPTH_SLOTS],
    // mapping risolto dal profilo (indici già filtrati < DEPTH_SLOTS)
    stick: [Option<u8>; 4], // up, down, left, right
    buttons: Vec<(u32, u8)>,
    lt: Option<u8>,
    rt: Option<u8>,
    dpad: [Option<u8>; 4], // up, down, left, right
    dpad_pressed: [bool; 4],
    press_raw: u16,
    release_raw: u16,
    pressed: u32,
    // smoothing in unità evdev; target = stick pre-smoothing
    smooth: (f32, f32),
    target: (f32, f32),
    /// stick grezzo (−1..1) pre-clamp/smoothing, per la GUI
    raw: (f32, f32),
}

impl Mapper {
    pub fn new(p: &Profile) -> Self {
        let mut m = Self {
            response: p.response,
            stick_only: p.stick_only,
            lut: Vec::new(),
            depths: [0; DEPTH_SLOTS],
            stick: [p.stick.up, p.stick.down, p.stick.left, p.stick.right],
            buttons: resolve_buttons(p),
            lt: p.triggers.get("LT").copied(),
            rt: p.triggers.get("RT").copied(),
            dpad: [p.dpad.up, p.dpad.down, p.dpad.left, p.dpad.right],
            dpad_pressed: [false; 4],
            press_raw: 0,
            release_raw: 0,
            pressed: 0,
            smooth: (0.0, 0.0),
            target: (0.0, 0.0),
            raw: (0.0, 0.0),
        };
        m.apply_thresholds(p);
        m.sanitize_indices();
        m.rebuild_lut();
        m
    }

    /// Cambia profilo tenendo le profondità lette: azzera smoothing e pulsanti
    /// premuti (stato fresco; se si attiva "solo stick" i pulsanti premuti si
    /// rilasciano, perché il loop non li tocca più).
    pub fn set_profile(&mut self, p: &Profile) {
        self.response = p.response;
        self.stick_only = p.stick_only;
        self.stick = [p.stick.up, p.stick.down, p.stick.left, p.stick.right];
        self.buttons = resolve_buttons(p);
        self.lt = p.triggers.get("LT").copied();
        self.rt = p.triggers.get("RT").copied();
        self.dpad = [p.dpad.up, p.dpad.down, p.dpad.left, p.dpad.right];
        self.apply_thresholds(p);
        self.sanitize_indices();
        self.smooth = (0.0, 0.0);
        self.target = (0.0, 0.0);
        self.pressed = 0;
        self.dpad_pressed = [false; 4];
        self.rebuild_lut();
    }

    /// Aggiorna la profondità di un tasto. Indici >= 128 ignorati: non
    /// corrispondono a nessun tasto della matrice.
    pub fn set_depth(&mut self, index: u8, raw: u16) {
        if let Some(d) = self.depths.get_mut(index as usize) {
            *d = raw;
        }
    }

    pub fn depth(&self, index: u8) -> u16 {
        self.depths.get(index as usize).copied().unwrap_or(0)
    }

    /// Risincronizzazione completa: il vettore è lo stato intero della
    /// matrice; il resto dei slot viene azzerato.
    pub fn set_all(&mut self, raw: &[u16]) {
        self.depths = [0; DEPTH_SLOTS];
        for (i, &d) in raw.iter().enumerate().take(DEPTH_SLOTS) {
            self.depths[i] = d;
        }
    }

    /// Tutto a riposo: depths, pulsanti, dpad e smoothing.
    pub fn reset(&mut self) {
        self.depths = [0; DEPTH_SLOTS];
        self.pressed = 0;
        self.dpad_pressed = [false; 4];
        self.smooth = (0.0, 0.0);
        self.target = (0.0, 0.0);
        self.raw = (0.0, 0.0);
    }

    /// Ricalcola lo stato del pad. `dt_ms` è il tempo dall'ultimo compute: il
    /// smoothing è a costante di tempo, indipendente dalla frequenza degli
    /// eventi.
    pub fn compute(&mut self, dt_ms: f32) -> PadState {
        // --- stick
        let t_up = self.lut(self.travel(self.stick[0]));
        let t_dn = self.lut(self.travel(self.stick[1]));
        let t_lf = self.lut(self.travel(self.stick[2]));
        let t_rt = self.lut(self.travel(self.stick[3]));

        let xin = t_rt - t_lf;
        let yin = t_dn - t_up;
        self.raw = (xin, yin);

        let mut x = xin * AXIS_MAX as f32;
        let mut y = yin * AXIS_MAX as f32;
        if !self.response.square {
            // clamp circolare: in diagonale ogni asse arriva a ~0.707
            let mag = (x * x + y * y).sqrt();
            if mag > AXIS_MAX as f32 {
                let k = AXIS_MAX as f32 / mag;
                x *= k;
                y *= k;
            }
        }
        // square: risposta "quadrata", nessun clamp — ogni asse è già in
        // −1..1 (differenza di due corse 0..1) ed è analogico anche a fondo.
        self.target = (x, y);
        if self.response.smoothing_ms > 0.0 {
            // costante di tempo: a = 1 − exp(−dt/tau); 0 = spento
            let a = 1.0 - (-dt_ms.max(0.0) / self.response.smoothing_ms).exp();
            self.smooth.0 += a * (x - self.smooth.0);
            self.smooth.1 += a * (y - self.smooth.1);
            // sotto 0.5 unità scatta sul bersaglio: così settling() finisce
            if (x - self.smooth.0).abs() < 0.5 {
                self.smooth.0 = x;
            }
            if (y - self.smooth.1).abs() < 0.5 {
                self.smooth.1 = y;
            }
            x = self.smooth.0;
            y = self.smooth.1;
        } else {
            self.smooth = (x, y);
        }

        // --- trigger, pulsanti, dpad: spenti in modalità "solo stick"
        let (lt, rt, buttons, hat_x, hat_y) = if self.stick_only {
            (0, 0, 0, 0, 0)
        } else {
            let lt = (self.lut(self.travel(self.lt)) * AXIS_MAX as f32).round() as i32;
            let rt = (self.lut(self.travel(self.rt)) * AXIS_MAX as f32).round() as i32;

            // pulsanti con isteresi press/release
            for &(bit, idx) in &self.buttons {
                let d = self.depths[idx as usize];
                if d >= self.press_raw {
                    self.pressed |= bit;
                } else if d <= self.release_raw {
                    self.pressed &= !bit;
                }
            }

            // dpad con la stessa isteresi (prima mancava: tremolava sulla soglia)
            for (i, slot) in self.dpad.iter().enumerate() {
                if let Some(idx) = slot {
                    let d = self.depths[*idx as usize];
                    if d >= self.press_raw {
                        self.dpad_pressed[i] = true;
                    } else if d <= self.release_raw {
                        self.dpad_pressed[i] = false;
                    }
                }
            }
            let hat_x = self.dpad_pressed[3] as i32 - self.dpad_pressed[2] as i32;
            let hat_y = self.dpad_pressed[1] as i32 - self.dpad_pressed[0] as i32;
            (lt, rt, self.pressed, hat_x, hat_y)
        };

        PadState {
            lx: x.round() as i32,
            ly: y.round() as i32,
            rx: 0,
            ry: 0,
            lt,
            rt,
            hat_x,
            hat_y,
            buttons,
        }
    }

    /// true se lo smoothing non ha ancora raggiunto il bersaglio: lo stream
    /// della tastiera è change-only, quindi dopo l'ultimo evento il motore deve
    /// continuare a chiamare `compute()` a ogni tick.
    pub fn settling(&self) -> bool {
        self.response.smoothing_ms > 0.0
            && (self.smooth.0 != self.target.0 || self.smooth.1 != self.target.1)
    }

    /// Stick grezzo (−1..1) prima di clamp e smoothing.
    pub fn raw_stick(&self) -> (f32, f32) {
        self.raw
    }

    fn apply_thresholds(&mut self, p: &Profile) {
        // soglie sane anche da profilo non normalizzato: senza questo,
        // press_raw=0 farebbe risultare tutti i pulsanti premuti a riposo
        let press_mm = if p.press_mm.is_finite() {
            p.press_mm.clamp(0.05, 3.4)
        } else {
            0.2
        };
        let release_mm = if p.release_mm.is_finite() {
            p.release_mm.clamp(0.0, press_mm - 0.01)
        } else {
            press_mm - 0.05
        };
        self.press_raw = (press_mm * RAW_PER_MM) as u16;
        self.release_raw = (release_mm * RAW_PER_MM) as u16;
    }

    /// Indici fuori dalla matrice (>= 128) → non assegnati: il profilo potrebbe
    /// non essere passato da normalize.
    fn sanitize_indices(&mut self) {
        let ok = |i: &Option<u8>| matches!(i, Some(v) if (*v as usize) < DEPTH_SLOTS);
        for s in &mut self.stick {
            if !ok(s) {
                *s = None;
            }
        }
        for s in &mut self.dpad {
            if !ok(s) {
                *s = None;
            }
        }
        self.buttons.retain(|(_, i)| (*i as usize) < DEPTH_SLOTS);
        if !ok(&self.lt) {
            self.lt = None;
        }
        if !ok(&self.rt) {
            self.rt = None;
        }
    }

    fn rebuild_lut(&mut self) {
        // deadzone sane anche con un profilo TOML scritto a mano
        let lo = if self.response.deadzone.is_finite() {
            self.response.deadzone.clamp(0.0, 0.9)
        } else {
            0.05
        };
        let hi = if self.response.saturation.is_finite() {
            self.response.saturation.clamp(lo + 0.01, 1.0)
        } else {
            0.97
        };
        let gamma = if self.response.gamma.is_finite() {
            self.response.gamma
        } else {
            1.0
        };
        let curve = self.response.curve;
        self.lut = (0..LUT_SIZE)
            .map(|i| {
                let t = i as f32 / (LUT_SIZE - 1) as f32;
                let t = if t <= lo {
                    0.0
                } else if t >= hi {
                    1.0
                } else {
                    (t - lo) / (hi - lo)
                };
                curve.apply(t, gamma)
            })
            .collect();
    }

    fn lut(&self, t: f32) -> f32 {
        let i = (t.clamp(0.0, 1.0) * (LUT_SIZE - 1) as f32).round() as usize;
        self.lut[i]
    }

    fn travel(&self, idx: Option<u8>) -> f32 {
        match idx {
            Some(i) => {
                let d = self.depths[i as usize] as f32;
                ((d - TRAVEL_LO) / (TRAVEL_HI - TRAVEL_LO)).clamp(0.0, 1.0)
            }
            None => 0.0,
        }
    }
}

/// Pulsanti del profilo → (bit, indice tasto); nomi sconosciuti saltati.
fn resolve_buttons(p: &Profile) -> Vec<(u32, u8)> {
    p.buttons
        .iter()
        .filter_map(|(name, &idx)| btn::bit(name).map(|bit| (bit, idx)))
        .collect()
}

#[cfg(test)]
mod tests {
    // nei test è più leggibile partire dal default e modificare i campi
    #![allow(clippy::field_reassign_with_default)]

    use super::*;

    const W: u8 = 14;
    const A: u8 = 9;
    const D: u8 = 21;
    const F: u8 = 27;
    const V: u8 = 34;
    const UP: u8 = 82;

    /// raw a metà corsa con i nuovi TRAVEL_LO/HI
    const HALF: u16 = 355;
    const FULL: u16 = 720; // oltre TRAVEL_HI: satura a 100%

    /// Profilo con pulsanti/trigger/dpad attivi (il default è stick_only).
    fn base() -> Profile {
        let mut p = Profile::default();
        p.stick_only = false;
        p
    }

    #[test]
    fn button_f_maps_to_a_with_hysteresis() {
        let mut m = Mapper::new(&base());
        // pressione sotto soglia (0.2 mm = 40 raw): niente
        let st = {
            m.set_depth(F, 30);
            m.compute(2.0)
        };
        assert_eq!(st.buttons & btn::A, 0);
        // sopra soglia: A premuto
        m.set_depth(F, 100);
        let st = m.compute(2.0);
        assert_ne!(st.buttons & btn::A, 0);
        // tra release (30 raw) e press: resta premuto (isteresi)
        m.set_depth(F, 35);
        let st = m.compute(2.0);
        assert_ne!(st.buttons & btn::A, 0, "isteresi: tra le soglie resta premuto");
        // sotto release: rilasciato
        m.set_depth(F, 30);
        let st = m.compute(2.0);
        assert_eq!(st.buttons & btn::A, 0);
    }

    #[test]
    fn stick_analog_full_travel() {
        let mut m = Mapper::new(&Profile::default());
        // W a fondo corsa → stick tutto in su
        m.set_depth(W, FULL);
        let st = m.compute(2.0);
        assert_eq!(st.ly, -AXIS_MAX);
        // rilascio graduale → valore proporzionale: t=(355-20)/670=0.5
        m.set_depth(W, HALF);
        let st = m.compute(2.0);
        assert!((st.ly - (-AXIS_MAX / 2)).abs() < AXIS_MAX / 20, "ly={}", st.ly);
        // W rilasciato (lo stato persiste: change-only), poi D a fondo → destra
        m.set_depth(W, 0);
        m.set_depth(D, FULL);
        let st = m.compute(2.0);
        assert_eq!(st.lx, AXIS_MAX);
        // opposti si cancellano
        m.set_depth(A, FULL);
        let st = m.compute(2.0);
        assert_eq!(st.lx, 0);
        // diagonale W+D a fondo → raggio clampato a 1
        m.set_depth(A, 0);
        m.set_depth(W, FULL);
        let st = m.compute(2.0);
        let mag = ((st.lx.pow(2) + st.ly.pow(2)) as f32).sqrt();
        assert!(mag <= AXIS_MAX as f32 + 1.0);
        assert!(mag > AXIS_MAX as f32 * 0.9);
    }

    #[test]
    fn square_diagonals_stay_full() {
        let mut p = Profile::default();
        p.response.square = true;
        let mut m = Mapper::new(&p);
        m.set_depth(D, FULL);
        m.set_depth(W, FULL);
        let st = m.compute(2.0);
        assert_eq!((st.lx, st.ly), (AXIS_MAX, -AXIS_MAX));
        // senza square: clamp circolare (~0.707 per asse)
        let mut m = Mapper::new(&Profile::default());
        m.set_depth(D, FULL);
        m.set_depth(W, FULL);
        let st = m.compute(2.0);
        assert!((st.lx - 23170).abs() < 50 && (st.ly + 23170).abs() < 50);
    }

    #[test]
    fn trigger_analog_sweep() {
        let mut m = Mapper::new(&base());
        m.set_depth(V, HALF);
        let st = m.compute(2.0);
        let half = st.lt;
        assert!(half > AXIS_MAX / 3 && half < 2 * AXIS_MAX / 3, "lt={half}");
        m.set_depth(V, FULL);
        let st = m.compute(2.0);
        assert_eq!(st.lt, AXIS_MAX);
        assert_eq!(st.rt, 0, "RT non toccato");
    }

    #[test]
    fn dpad_has_hysteresis() {
        let mut m = Mapper::new(&base());
        // su soglia di pressione: premuto
        m.set_depth(UP, 40);
        let st = m.compute(2.0);
        assert_eq!(st.hat_y, -1);
        // scende tra le due soglie: resta premuto (prima tremolava)
        m.set_depth(UP, 35);
        let st = m.compute(2.0);
        assert_eq!(st.hat_y, -1, "isteresi dpad");
        // sotto release: rilasciato
        m.set_depth(UP, 30);
        let st = m.compute(2.0);
        assert_eq!(st.hat_y, 0);
    }

    #[test]
    fn stick_only_disables_everything_but_stick() {
        let mut p = Profile::default();
        p.stick_only = true;
        let mut m = Mapper::new(&p);
        m.set_depth(F, FULL); // bind di A
        m.set_depth(V, FULL); // bind di LT
        m.set_depth(UP, FULL); // bind dpad su
        let st = m.compute(2.0);
        assert_eq!(st.buttons, 0);
        assert_eq!((st.lt, st.rt), (0, 0));
        assert_eq!((st.hat_x, st.hat_y), (0, 0));
        assert_eq!((st.rx, st.ry), (0, 0));

        // WASD continua a funzionare
        m.set_depth(W, FULL);
        let st = m.compute(2.0);
        assert_eq!(st.ly, -AXIS_MAX);

        // attivazione a runtime: pulsante premuto → toggle → rilasciato
        let mut m = Mapper::new(&base());
        m.set_depth(F, FULL);
        let st = m.compute(2.0);
        assert_ne!(st.buttons & btn::A, 0);
        m.set_profile(&p);
        let st = m.compute(2.0);
        assert_eq!(st.buttons, 0);
    }

    #[test]
    fn smoothing_is_time_based_and_settles() {
        let mut p = Profile::default();
        p.response.smoothing_ms = 40.0;
        let mut m = Mapper::new(&p);
        m.set_depth(W, FULL);
        let st = m.compute(2.0);
        assert!(st.ly != -AXIS_MAX, "un solo passo non basta");
        assert!(m.settling());
        // il motore ricalcola a ogni tick finché serve
        let mut n = 0;
        while m.settling() {
            m.compute(2.0);
            n += 1;
            assert!(n < 1000, "lo smoothing deve convergere");
        }
        let st = m.compute(2.0);
        assert_eq!(st.ly, -AXIS_MAX, "a regime il valore è esatto");

        // rilascio senza nuovi eventi: converge al centro e settling termina
        m.set_depth(W, 0);
        let st = m.compute(2.0);
        assert!(st.ly != 0);
        assert!(m.settling());
        let mut n = 0;
        while m.settling() {
            m.compute(2.0);
            n += 1;
            assert!(n < 1000);
        }
        let st = m.compute(2.0);
        assert_eq!((st.lx, st.ly), (0, 0));

        // smoothing spento: mai in assestamento
        let mut m = Mapper::new(&Profile::default());
        m.set_depth(W, FULL);
        m.compute(2.0);
        m.set_depth(W, 0);
        m.compute(2.0);
        assert!(!m.settling());
    }

    #[test]
    fn smoothing_same_result_for_same_elapsed_time() {
        // stessa costante di tempo: passi da 1 ms e da 10 ms su 40 ms totali
        // devono dare lo stesso risultato (tolleranza 1%)
        let mut p = Profile::default();
        p.response.smoothing_ms = 40.0;
        let run = |dt: f32, n: usize| {
            let mut m = Mapper::new(&p);
            m.set_depth(W, FULL);
            let mut st = PadState::default();
            for _ in 0..n {
                st = m.compute(dt);
            }
            st.ly
        };
        let fine = run(1.0, 40); // 40 × 1 ms
        let coarse = run(10.0, 4); // 4 × 10 ms
        let tol = AXIS_MAX as f32 * 0.01;
        assert!(
            ((fine - coarse) as f32).abs() <= tol,
            "fine={fine} coarse={coarse}"
        );
        // valore atteso: resto exp(−40/40) = exp(−1) → 63.2% del tragitto
        let expected = -AXIS_MAX as f32 * (1.0 - (-1.0f32).exp());
        assert!((fine - expected as i32).abs() < AXIS_MAX / 50, "fine={fine}");
    }

    #[test]
    fn set_depth_ignores_out_of_range_and_set_all_resyncs() {
        let mut m = Mapper::new(&Profile::default());
        m.set_depth(200, 999); // ignorato: niente panic
        assert_eq!(m.depth(200), 0);
        m.set_depth(W, 123);
        assert_eq!(m.depth(W), 123);
        m.set_all(&[1, 2, 3]);
        assert_eq!(m.depth(0), 1);
        assert_eq!(m.depth(1), 2);
        assert_eq!(m.depth(2), 3);
        assert_eq!(m.depth(W), 0, "risync completo: lo stato precedente è azzerato");
        // reset: tutto a riposo
        m.set_depth(W, FULL);
        m.reset();
        assert_eq!(m.depth(W), 0);
        let st = m.compute(2.0);
        assert_eq!(st, PadState::default());
    }

    #[test]
    fn raw_stick_is_before_clamp_and_smoothing() {
        let mut p = Profile::default();
        p.response.smoothing_ms = 40.0;
        let mut m = Mapper::new(&p);
        m.set_depth(W, FULL);
        m.set_depth(D, FULL);
        let _ = m.compute(2.0);
        let (rx, ry) = m.raw_stick();
        // grezzo: −1..1 su entrambi, senza clamp circolare né smoothing
        assert!((rx - 1.0).abs() < 1e-6 && (ry + 1.0).abs() < 1e-6);
    }

    #[test]
    fn shared_key_presses_both_controls() {
        // stesso tasto su due controlli: entrambi premuti
        let mut p = base();
        p.buttons.insert("P2".into(), F);
        let mut m = Mapper::new(&p);
        m.set_depth(F, 100);
        let st = m.compute(2.0);
        assert_ne!(st.buttons & btn::A, 0);
        assert_ne!(st.buttons & btn::P2, 0);
    }
}
