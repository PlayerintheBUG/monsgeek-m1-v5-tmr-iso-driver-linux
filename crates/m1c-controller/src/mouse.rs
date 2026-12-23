//! SOLO la matematica "mouse → stick destro": niente evdev, niente thread.
//!
//! Pipeline (come l'originale): velocità → denoiser EMA → deadzone → curva →
//! inseguimento esponenziale del target → peak-hold → ritorno a molla →
//! stabilizzatore → invert_y. Due differenze rispetto all'originale:
//! 1. la velocità si misura su una finestra SCORREVOLE di 8 ms, aggiornata a
//!    ogni step (coda di (dt, dx, dy)), non su finestre separate dal polling;
//! 2. il tempo arriva solo da `dt_ms`, mai da Instant: è testabile.

use std::collections::VecDeque;

use crate::profile::{MouseButtons, MouseParams};
use crate::vpad::btn;

/// Destinazione di un pulsante del mouse.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Target {
    Lt,
    Rt,
    Button(u32),
}

/// Risolve il nome salvato nel profilo ("LT", "RT" o un nome di btn::NAMES).
pub fn target(name: &str) -> Option<Target> {
    match name.trim() {
        "LT" => Some(Target::Lt),
        "RT" => Some(Target::Rt),
        n => btn::bit(n).map(Target::Button),
    }
}

/// Uscita fusa dall'engine nel PadState a ogni tick.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct MouseOutput {
    /// deflessioni -1..1 dello stick destro
    pub rx: f32,
    pub ry: f32,
    /// override trigger (click → trigger pieno)
    pub lt: bool,
    pub rt: bool,
    /// pulsanti mappati (bit btn::*)
    pub buttons: u32,
}

/// Pulsanti del mouse premuti [sinistro, destro, centrale] → (lt, rt, bit).
/// Più pulsanti sullo stesso trigger: vale OR.
pub fn buttons_output(pressed: [bool; 3], b: &MouseButtons) -> (bool, bool, u32) {
    let mut lt = false;
    let mut rt = false;
    let mut bits = 0u32;
    let apply = |down: bool, dest: &Option<String>, lt: &mut bool, rt: &mut bool, bits: &mut u32| {
        let Some(name) = dest else { return };
        match target(name) {
            Some(Target::Lt) => *lt |= down,
            Some(Target::Rt) => *rt |= down,
            Some(Target::Button(bit)) if down => *bits |= bit,
            _ => {}
        }
    };
    apply(pressed[0], &b.left, &mut lt, &mut rt, &mut bits);
    apply(pressed[1], &b.right, &mut lt, &mut rt, &mut bits);
    apply(pressed[2], &b.middle, &mut lt, &mut rt, &mut bits);
    (lt, rt, bits)
}

/// Deflessione per un asse: velocità → deadzone → t=v/vmax → curva → segno.
fn deflect(v: f32, p: &MouseParams) -> f32 {
    if v.abs() <= p.deadzone {
        return 0.0;
    }
    let t = (v.abs() / p.vmax.max(1.0)).min(1.0);
    p.curve.apply(t, p.gamma) * v.signum()
}

/// Inseguimento esponenziale: avvicina `cur` a `target` con costante di tempo
/// `tau_ms` (ms per avvicinarsi al ~63% del resto).
fn chase(cur: f32, target: f32, tau_ms: f32, dt_ms: f32) -> f32 {
    let a = 1.0 - (-dt_ms.max(0.0) / tau_ms.max(1.0)).exp();
    cur + a * (target - cur)
}

/// Larghezza della finestra scorrevole di misura della velocità (ms).
const WINDOW_MS: f32 = 8.0;
/// Sotto questa ampiezza l'uscita diventa 0 esatto (niente residui infinimali).
const EPS: f32 = 0.0005;

pub struct MouseFilter {
    /// finestra scorrevole: (dt_ms, dx, dy) degli ultimi step
    queue: VecDeque<(f32, f32, f32)>,
    /// delta accumulati da `motion` in attesa del prossimo step
    pend: (i32, i32),
    vel_ema: (f32, f32),
    out: (f32, f32),
    stab: (f32, f32),
    /// ms accumulati dall'ultima attività: conta la tenuta (hold_ms)
    since_move_ms: f32,
}

impl Default for MouseFilter {
    fn default() -> Self {
        Self::new()
    }
}

impl MouseFilter {
    pub fn new() -> Self {
        Self {
            queue: VecDeque::new(),
            pend: (0, 0),
            vel_ema: (0.0, 0.0),
            out: (0.0, 0.0),
            stab: (0.0, 0.0),
            since_move_ms: 0.0,
        }
    }

    /// Accumula un delta di movimento (da eventi REL_X/REL_Y).
    pub fn motion(&mut self, dx: i32, dy: i32) {
        self.pend.0 += dx;
        self.pend.1 += dy;
    }

    /// Un passo del filtro (~2 ms). Restituisce la deflessione (rx, ry) -1..1.
    /// Il tempo arriva SOLO da dt_ms.
    pub fn step(&mut self, dt_ms: f32, p: &MouseParams) -> (f32, f32) {
        let dt_ms = dt_ms.max(0.0);

        // --- finestra scorrevole di 8 ms: si aggiunge lo step corrente e si
        // scartano le voci più vecchie (sempre almeno l'ultima rimane)
        self.queue
            .push_back((dt_ms, self.pend.0 as f32, self.pend.1 as f32));
        self.pend = (0, 0);
        let mut window_dt: f32 = self.queue.iter().map(|e| e.0).sum();
        while self.queue.len() > 1 && window_dt > WINDOW_MS {
            if let Some((dt, _, _)) = self.queue.pop_front() {
                window_dt -= dt;
            }
        }
        let (sum_dx, sum_dy) = self
            .queue
            .iter()
            .fold((0.0, 0.0), |(x, y), e| (x + e.1, y + e.2));
        // unità evdev al secondo sulla finestra
        let (vx_raw, vy_raw) = if window_dt > 0.0 {
            (sum_dx / (window_dt / 1000.0), sum_dy / (window_dt / 1000.0))
        } else {
            (0.0, 0.0)
        };

        // --- denoiser: EMA sulla velocità, costante di tempo equivalente
        // all'originale con passo 8 ms: k = d^(dt/8)
        let d = p.denoise.clamp(0.0, 0.95);
        let k = d.powf(dt_ms / 8.0);
        self.vel_ema.0 = vx_raw + (self.vel_ema.0 - vx_raw) * k;
        self.vel_ema.1 = vy_raw + (self.vel_ema.1 - vy_raw) * k;
        let (vx, mut vy) = self.vel_ema;

        if p.invert_y {
            vy = -vy;
        }

        // --- moto e tenuta: hold_ms conta in ms accumulati dall'ultimo moto
        let moving = vx.abs() > 0.01 || vy.abs() > 0.01;
        if moving {
            self.since_move_ms = 0.0;
        } else {
            self.since_move_ms += dt_ms;
        }
        let held = self.since_move_ms < p.hold_ms;

        if moving || held {
            if moving {
                // inseguimento esponenziale del target
                self.out.0 = chase(self.out.0, deflect(vx, p), p.smoothing_ms, dt_ms);
                self.out.1 = chase(self.out.1, deflect(vy, p), p.smoothing_ms, dt_ms);
            }
            // hold: fuori dai delta il picco resta pieno per hold_ms
        } else {
            // mouse fermo: decay a molla verso il centro
            let k = (-dt_ms / p.decay_ms.max(1.0) * 3.0).exp();
            self.out.0 *= k;
            self.out.1 *= k;
        }

        // --- stabilizzatore: seconda EMA in cascata sull'uscita
        if p.stabilize > 0.0 {
            let tau = p.stabilize.clamp(0.0, 0.95) * 400.0;
            self.stab.0 = chase(self.stab.0, self.out.0, tau, dt_ms);
            self.stab.1 = chase(self.stab.1, self.out.1, tau, dt_ms);
        } else {
            self.stab = self.out;
        }

        // sotto EPS l'uscita è 0 esatto: il tick può fermarsi davvero
        for v in [
            &mut self.out.0,
            &mut self.out.1,
            &mut self.stab.0,
            &mut self.stab.1,
        ] {
            if v.abs() < EPS {
                *v = 0.0;
            }
        }
        self.stab
    }

    /// true se non c'è moto (nella finestra o ancora da elaborare) e l'uscita è
    /// ~0: il tick si può fermare finché non arriva un nuovo evento.
    pub fn idle(&self) -> bool {
        let motion_in_window = self.queue.iter().any(|e| e.1 != 0.0 || e.2 != 0.0);
        self.pend == (0, 0)
            && !motion_in_window
            && self.out.0.abs() < EPS
            && self.out.1.abs() < EPS
            && self.stab.0.abs() < EPS
            && self.stab.1.abs() < EPS
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::Curve;

    fn params() -> MouseParams {
        MouseParams {
            vmax: 20000.0,
            deadzone: 30.0,
            curve: Curve::Linear,
            gamma: 1.0,
            smoothing_ms: 40.0,
            hold_ms: 20.0,
            decay_ms: 120.0,
            denoise: 0.0,
            stabilize: 0.0,
            invert_y: false,
            toggle_key: None,
            buttons: MouseButtons::default(),
        }
    }

    #[test]
    fn target_resolves() {
        assert_eq!(target("LT"), Some(Target::Lt));
        assert_eq!(target("RT"), Some(Target::Rt));
        assert_eq!(target("A"), Some(Target::Button(btn::A)));
        assert_eq!(target("P4"), Some(Target::Button(btn::P4)));
        assert_eq!(target(""), None);
        assert_eq!(target("xyz"), None);
    }

    #[test]
    fn buttons_output_maps_clicks() {
        let b = MouseButtons {
            left: Some("LT".into()),
            right: Some("A".into()),
            middle: Some("RT".into()),
        };
        // solo sinistro premuto → LT
        assert_eq!(buttons_output([true, false, false], &b), (true, false, 0));
        // destro premuto → pulsante A
        assert_eq!(
            buttons_output([false, true, false], &b),
            (false, false, btn::A)
        );
        // centrale premuto → RT; sinistro+centrale → LT e RT insieme
        assert_eq!(buttons_output([false, false, true], &b), (false, true, 0));
        assert_eq!(buttons_output([true, false, true], &b), (true, true, 0));
        // destinazione non valida o assente → ignorata
        let b = MouseButtons {
            left: Some("xyz".into()),
            right: None,
            middle: None,
        };
        assert_eq!(buttons_output([true, true, true], &b), (false, false, 0));
    }

    #[test]
    fn deflect_deadzone_curves_and_saturation() {
        let p = params();
        assert_eq!(deflect(5.0, &p), 0.0, "sotto deadzone → 0");
        assert!((deflect(100.0, &p) - 0.005).abs() < 1e-6);
        assert!((deflect(-10000.0, &p) + 0.5).abs() < 1e-6);
        assert_eq!(deflect(50000.0, &p), 1.0, "satura a vmax");
        assert_eq!(deflect(-50000.0, &p), -1.0);

        let mut p = params();
        p.curve = Curve::EaseIn;
        assert!((deflect(10000.0, &p) - 0.25).abs() < 1e-6, "ease_in: metà v → 0.25");
        p.curve = Curve::EaseOut;
        assert!((deflect(10000.0, &p) - 0.75).abs() < 1e-6);
        p.curve = Curve::Gamma;
        p.gamma = 2.0;
        assert!((deflect(10000.0, &p) - 0.25).abs() < 1e-6);
    }

    #[test]
    fn chase_time_constant() {
        // con dt == tau l'inseguimento copre ~63.2% del resto
        let v = chase(0.0, 1.0, 40.0, 40.0);
        assert!((v - 0.632).abs() < 0.01, "chase(0→1, tau=dt) = {v}");
        assert!(chase(0.0, 1.0, 0.0, 40.0) > 0.98);
        assert!(chase(0.0, 1.0, 1e9, 40.0) < 0.01);
        let mut x = 0.0;
        for _ in 0..200 {
            x = chase(x, 1.0, 40.0, 10.0);
        }
        assert!((x - 1.0).abs() < 0.01);
    }

    /// Stesso moto (10 unità/ms costanti) a passi da 1, 2 e 4 ms: la velocità
    /// misurata sulla finestra da 8 ms è la stessa e l'uscita coincide (5%).
    #[test]
    fn same_motion_same_output_at_different_step_rates() {
        let p = params();
        let run = |dt_ms: f32, steps: usize| {
            let mut f = MouseFilter::new();
            let dx = (10.0 * dt_ms) as i32;
            let mut out = (0.0, 0.0);
            for _ in 0..steps {
                f.motion(dx, 0);
                out = f.step(dt_ms, &p);
            }
            out.0
        };
        let a = run(1.0, 100); // 100 ms
        let b = run(2.0, 50); // 100 ms
        let c = run(4.0, 25); // 100 ms
        for (x, y) in [(a, b), (a, c), (b, c)] {
            assert!(
                (x - y).abs() <= 0.05 * x.abs().max(0.01),
                "passi diversi: {x} vs {y}"
            );
        }
        // a regime la deflessione è v/vmax = 10000/20000 = 0.5 (con inseguimento
        // quasi completo dopo 100 ms con tau=40)
        assert!((a - 0.5).abs() < 0.1, "uscita={a}");
    }

    #[test]
    fn returns_exactly_to_zero_and_idles() {
        let p = params();
        let mut f = MouseFilter::new();
        for _ in 0..20 {
            f.motion(50, 0);
            f.step(2.0, &p);
        }
        assert!(!f.idle(), "con moto in finestra non è idle");
        // mouse fermo: hold poi decay; alla fine uscita 0 ESATTO
        let mut rx = 1.0;
        for _ in 0..400 {
            rx = f.step(2.0, &p).0;
        }
        assert_eq!(rx, 0.0, "ritorno esatto a zero, rx={rx}");
        assert!(f.idle());
        // il filtro riparte da zero senza residui
        f.motion(50, 0);
        let (rx, _) = f.step(2.0, &p);
        assert!(rx > 0.0, "nuovo moto produce deflessione");
    }

    #[test]
    fn hold_keeps_peak_then_decays() {
        let p = params(); // hold_ms = 20
        let mut f = MouseFilter::new();
        f.motion(200, 0);
        f.step(2.0, &p);
        // l'impulso resta nella finestra da 8 ms per ~4 step: si lascia
        // svuotare, altrimenti il filtro vede ancora velocità nonzero
        for _ in 0..3 {
            f.step(2.0, &p);
        }
        // primo step a fermo: hold congela il picco raggiunto
        let (peak, _) = f.step(2.0, &p);
        assert!(peak > 0.0);
        // per hold_ms (20 ms = 10 step da 2 ms) il picco NON decade
        for _ in 0..8 {
            let (rx, _) = f.step(2.0, &p);
            assert!((rx - peak).abs() < 1e-6, "durante hold il picco resta");
        }
        // dopo l'hold il decay a molla parte
        let mut decays = false;
        for _ in 0..50 {
            let (rx, _) = f.step(2.0, &p);
            if rx < peak * 0.99 {
                decays = true;
                break;
            }
        }
        assert!(decays, "dopo hold il picco decade");
    }

    #[test]
    fn invert_y_and_reset() {
        let mut p = params();
        p.invert_y = true;
        let mut f = MouseFilter::new();
        f.motion(0, 100);
        let (_, ry) = f.step(2.0, &p);
        assert!(ry < 0.0, "invert_y: mouse giù → stick su (negativo)");
        f.reset();
        assert!(f.idle());
        assert_eq!(f.step(2.0, &p), (0.0, 0.0));
    }

    #[test]
    fn denoiser_depends_on_time_not_step_size() {
        // denoise d: dopo T ms il resto della velocità stimata è d^(T/8),
        // indipendentemente dal passo (stessa proprietà del mapper)
        let mut p = params();
        p.denoise = 0.5;
        p.smoothing_ms = 1.0; // inseguimento quasi istantaneo: isola il denoiser
        let run = |dt_ms: f32, steps: usize| {
            let mut f = MouseFilter::new();
            let dx = (1.0 * dt_ms) as i32; // 1 unità/ms → 1000 u/s, sotto vmax
            let mut rx = 0.0;
            for _ in 0..steps {
                f.motion(dx, 0);
                rx = f.step(dt_ms, &p).0;
            }
            rx
        };
        let fine = run(1.0, 80); // 80 ms
        let coarse = run(8.0, 10); // 80 ms
        assert!(
            (fine - coarse).abs() < 0.05 * fine.abs().max(0.01),
            "denoiser dipende dal tempo, non dal passo: {fine} vs {coarse}"
        );
        // valore atteso: v_ema = 1000·(1−0.5^(80/8)) ≈ 999 → deflessione ≈ 0.05
        assert!((fine - 0.05).abs() < 0.01, "uscita={fine}");
    }
}
