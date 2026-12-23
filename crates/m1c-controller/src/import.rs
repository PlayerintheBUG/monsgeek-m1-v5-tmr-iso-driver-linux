//! Importazione del profilo di onlydich (stesso autore, GPL-3.0).
//!
//! Il vecchio formato usa NOMI di tasti ("W", "LShf"); il nuovo modello usa
//! indici fisici della matrice. I struct privati qui sotto mirrorano il vecchio
//! formato con i suoi default: i campi mancanti nel TOML recuperano i default
//! originali di onlydich.

use serde::Deserialize;
use std::collections::BTreeMap;

use m1c_transport::protocol::matrix;

use crate::profile::{Curve, Keys4, MouseButtons, MouseParams, Profile, Response};
use crate::vpad::btn;

// ---------------------------------------------------------------------------
// Vecchio formato onlydich (struct privati, default originali)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(default)]
struct OldStickKeys {
    up: String,
    down: String,
    left: String,
    right: String,
}

impl Default for OldStickKeys {
    fn default() -> Self {
        Self {
            up: "W".into(),
            down: "S".into(),
            left: "A".into(),
            right: "D".into(),
        }
    }
}

#[derive(Deserialize)]
#[serde(default)]
struct OldStick {
    deadzone_low: f32,
    deadzone_high: f32,
    curve: Curve,
    gamma: f32,
    smoothing_ema: f32,
    full_throw_diagonals: bool,
    travel_lo_raw: u16,
    travel_hi_raw: u16,
}

impl Default for OldStick {
    fn default() -> Self {
        Self {
            deadzone_low: 0.05,
            deadzone_high: 0.97,
            curve: Curve::Linear,
            gamma: 1.0,
            smoothing_ema: 0.0,
            full_throw_diagonals: false,
            travel_lo_raw: 20,
            travel_hi_raw: 720,
        }
    }
}

#[derive(Deserialize)]
#[serde(default)]
struct OldMouseStick {
    vmax: f32,
    deadzone: f32,
    curve: Curve,
    gamma: f32,
    smoothing_ms: f32,
    hold_ms: f32,
    decay_ms: f32,
    denoise: f32,
    stabilize: f32,
    invert_y: bool,
    poll_hz: u32,
}

impl Default for OldMouseStick {
    fn default() -> Self {
        Self {
            vmax: 3500.0,
            deadzone: 30.0,
            curve: Curve::Linear,
            gamma: 1.0,
            smoothing_ms: 40.0,
            hold_ms: 50.0,
            decay_ms: 120.0,
            denoise: 0.0,
            stabilize: 0.0,
            invert_y: false,
            poll_hz: 1000,
        }
    }
}

#[derive(Deserialize)]
#[serde(default)]
struct OldProfile {
    name: String,
    stick_keys: OldStickKeys,
    buttons: BTreeMap<String, String>,
    triggers: BTreeMap<String, String>,
    dpad: BTreeMap<String, String>,
    stick: OldStick,
    press_mm: f32,
    release_mm: f32,
    stick_only: bool,
    grab_hotkey: String,
    mouse_stick: OldMouseStick,
    mouse_buttons: BTreeMap<String, String>,
    keyboard_poll: u32,
}

impl Default for OldProfile {
    fn default() -> Self {
        let mut buttons = BTreeMap::new();
        buttons.insert("A".into(), "F".into());
        buttons.insert("B".into(), "C".into());
        buttons.insert("X".into(), "E".into());
        buttons.insert("Y".into(), "R".into());
        buttons.insert("LB".into(), "LShf".into());
        buttons.insert("RB".into(), "Q".into());
        buttons.insert("Start".into(), "Ent".into());
        buttons.insert("Back".into(), "Tab".into());
        buttons.insert("P1".into(), "G".into());
        buttons.insert("P2".into(), "H".into());
        buttons.insert("P3".into(), "J".into());
        buttons.insert("P4".into(), "K".into());
        let mut triggers = BTreeMap::new();
        triggers.insert("LT".into(), "V".into());
        triggers.insert("RT".into(), "B".into());
        let mut dpad = BTreeMap::new();
        dpad.insert("UP".into(), "Up".into());
        dpad.insert("DOWN".into(), "Down".into());
        dpad.insert("LEFT".into(), "Left".into());
        dpad.insert("RIGHT".into(), "Right".into());
        let mut mouse_buttons = BTreeMap::new();
        mouse_buttons.insert("L".into(), "LT".into());
        mouse_buttons.insert("R".into(), "RT".into());
        mouse_buttons.insert("M".into(), String::new());
        Self {
            name: "default".into(),
            stick_keys: OldStickKeys::default(),
            buttons,
            triggers,
            dpad,
            stick: OldStick::default(),
            press_mm: 0.2,
            release_mm: 0.15,
            stick_only: false,
            grab_hotkey: "Esc".into(),
            mouse_stick: OldMouseStick::default(),
            mouse_buttons,
            keyboard_poll: 1000,
        }
    }
}

// ---------------------------------------------------------------------------
// Nomi tasti ↔ indici depth (alias della matrice, come in onlydich)
// ---------------------------------------------------------------------------

fn normalize_name(s: &str) -> String {
    s.trim().to_ascii_lowercase().replace([' ', '_', '-'], "")
}

/// Alias comuni delle grafie della matrice.
fn candidates(name: &str) -> Vec<String> {
    let n = normalize_name(name);
    let mut v = vec![n.clone()];
    let extra: &[&str] = match n.as_str() {
        "lctrl" | "lcontrol" | "leftctrl" | "leftcontrol" => &["lctl"],
        "rctrl" | "rcontrol" | "rightctrl" | "rightcontrol" => &["rctl"],
        "enter" | "return" => &["ent"],
        "space" | "spacebar" => &["spc"],
        "lshift" | "leftshift" => &["lshf"],
        "rshift" | "rightshift" => &["rshf"],
        "capslock" => &["caps"],
        "lmeta" | "super" => &["win"],
        "escape" => &["esc"],
        "bksp" | "backspace" => &["back"],
        _ => &[],
    };
    v.extend(extra.iter().map(|s| s.to_string()));
    v
}

/// Nome tasto del vecchio formato → indice depth, o None se vuoto/ignoto.
fn key_index(name: &str) -> Option<u8> {
    // prima il nome così com'è: la normalizzazione toglierebbe il tasto "-"
    if let Some(pos) = matrix::key_index_from_name(name.trim()) {
        return Some(pos.get());
    }
    for cand in candidates(name) {
        if let Some(pos) = matrix::key_index_from_name(&cand) {
            return Some(pos.get());
        }
    }
    None
}

/// Destinazione di pulsante del mouse nel vecchio formato → nuovo valore.
fn mouse_dest(name: &str) -> Option<String> {
    let n = name.trim();
    if n.is_empty() {
        return None;
    }
    if n == "LT" || n == "RT" || btn::bit(n).is_some() {
        Some(n.to_string())
    } else {
        None
    }
}

/// smoothing_ema (per tick) → smoothing_ms a costante di tempo:
/// tau = −tick/ln(1−a), arrotondato a 0.1 ms. 0 (o degeneri) = spento.
fn smoothing_ms(ema: f32, tick_ms: f32) -> f32 {
    if !ema.is_finite() || ema <= 0.0 || ema >= 1.0 {
        return 0.0;
    }
    let ms = -tick_ms / (1.0 - ema).ln();
    if ms.is_finite() {
        (ms * 10.0).round() / 10.0
    } else {
        0.0
    }
}

/// Importa un profilo onlydich (TOML) nel nuovo modello, normalizzandolo.
pub fn from_onlydich(toml_text: &str) -> Result<Profile, String> {
    let old: OldProfile =
        toml::from_str(toml_text).map_err(|e| format!("TOML onlydich non valido: {e}"))?;

    // Campi del vecchio formato senza equivalente nel nuovo modello: il mapper
    // usa la corsa calibrata a costanti, l'hotkey di grab lo gestisce l'engine,
    // la finestra di misura mouse è fissa a 8 ms.
    tracing::debug!(
        "import onlydich: grab_hotkey='{}' poll_hz={} travel={}..{} ignorati",
        old.grab_hotkey,
        old.mouse_stick.poll_hz,
        old.stick.travel_lo_raw,
        old.stick.travel_hi_raw
    );

    // tick del motore dal polling tastiera: 1000/4000/8000 Hz → 10/5/2 ms
    let tick_ms = match old.keyboard_poll {
        4000 => 5.0,
        8000 => 2.0,
        _ => 10.0,
    };

    let stick = Keys4 {
        up: key_index(&old.stick_keys.up),
        down: key_index(&old.stick_keys.down),
        left: key_index(&old.stick_keys.left),
        right: key_index(&old.stick_keys.right),
    };

    let mut buttons = BTreeMap::new();
    for (control, key) in &old.buttons {
        if btn::bit(control).is_none() {
            continue; // controllo sconosciuto
        }
        // nome vuoto o ignoto → non assegnato
        if let Some(idx) = key_index(key) {
            buttons.insert(control.clone(), idx);
        }
    }

    let mut triggers = BTreeMap::new();
    for (control, key) in &old.triggers {
        if control != "LT" && control != "RT" {
            continue;
        }
        if let Some(idx) = key_index(key) {
            triggers.insert(control.clone(), idx);
        }
    }

    let mut dpad = Keys4::default();
    for (dir, key) in &old.dpad {
        let slot = match dir.as_str() {
            "UP" => &mut dpad.up,
            "DOWN" => &mut dpad.down,
            "LEFT" => &mut dpad.left,
            "RIGHT" => &mut dpad.right,
            _ => continue,
        };
        *slot = key_index(key);
    }

    let response = Response {
        deadzone: old.stick.deadzone_low,
        saturation: old.stick.deadzone_high,
        curve: old.stick.curve,
        gamma: old.stick.gamma,
        smoothing_ms: smoothing_ms(old.stick.smoothing_ema, tick_ms),
        square: old.stick.full_throw_diagonals,
    };

    let get_mb = |k: &str| old.mouse_buttons.get(k).cloned().unwrap_or_default();
    let mouse = MouseParams {
        vmax: old.mouse_stick.vmax,
        deadzone: old.mouse_stick.deadzone,
        curve: old.mouse_stick.curve,
        gamma: old.mouse_stick.gamma,
        smoothing_ms: old.mouse_stick.smoothing_ms,
        hold_ms: old.mouse_stick.hold_ms,
        decay_ms: old.mouse_stick.decay_ms,
        denoise: old.mouse_stick.denoise,
        stabilize: old.mouse_stick.stabilize,
        invert_y: old.mouse_stick.invert_y,
        toggle_key: None, // il vecchio formato non ha un toggle key
        buttons: MouseButtons {
            left: mouse_dest(&get_mb("L")),
            right: mouse_dest(&get_mb("R")),
            middle: mouse_dest(&get_mb("M")),
        },
    };

    let mut p = Profile {
        id: "onlydich".into(),
        name: "onlydich".into(),
        stick,
        buttons,
        triggers,
        dpad,
        response,
        press_mm: old.press_mm,
        release_mm: old.release_mm,
        stick_only: old.stick_only,
        silence: true,
        mouse,
    };
    p.normalize();
    Ok(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_PROFILE: &str = r#"
name = "sample"
press_mm = 0.3
release_mm = 0.25
stick_only = true
grab_hotkey = "Esc"
keyboard_poll = 1000
[stick_keys]
up = "W"
down = "S"
left = "A"
right = "D"
[buttons]
A = "F"
Back = "Tab"
LB = "LShf"
P4 = ""
Start = "Ent"
[triggers]
LT = "V"
[dpad]
UP = "Up"
[stick]
deadzone_low = 0.07
deadzone_high = 0.9
curve = "ease_in"
gamma = 1.0
smoothing_ema = 0.5
full_throw_diagonals = false
travel_lo_raw = 20
travel_hi_raw = 720
[mouse_stick]
vmax = 4200.0
curve = "ease_out"
poll_hz = 1000
[mouse_buttons]
L = "LT"
M = ""
R = "RT"
"#;

    #[test]
    fn imports_onlydich_profile() {
        let p = from_onlydich(SAMPLE_PROFILE).unwrap();
        assert_eq!(p.id, "onlydich");
        assert_eq!(p.name, "onlydich");
        assert!(p.silence);
        assert!(p.stick_only);

        // stick: nomi → indici della matrice
        assert_eq!(p.stick.up, Some(14)); // W
        assert_eq!(p.stick.down, Some(15)); // S
        assert_eq!(p.stick.left, Some(9)); // A
        assert_eq!(p.stick.right, Some(21)); // D

        // pulsanti: P4="" non assegnato; Start="Ent" → 81
        assert_eq!(p.buttons.len(), 4);
        assert_eq!(p.buttons.get("A"), Some(&27)); // F
        assert_eq!(p.buttons.get("Back"), Some(&2)); // Tab
        assert_eq!(p.buttons.get("LB"), Some(&4)); // LShf
        assert_eq!(p.buttons.get("Start"), Some(&81)); // Ent
        assert!(!p.buttons.contains_key("P4"));

        // trigger: solo LT presente nel file
        assert_eq!(p.triggers.len(), 1);
        assert_eq!(p.triggers.get("LT"), Some(&34)); // V

        // dpad: solo UP
        assert_eq!(p.dpad.up, Some(82)); // Up
        assert_eq!(p.dpad.down, None);
        assert_eq!(p.dpad.left, None);
        assert_eq!(p.dpad.right, None);

        // risposta
        assert!((p.response.deadzone - 0.07).abs() < 1e-6);
        assert_eq!(p.response.saturation, 0.9);
        assert_eq!(p.response.curve, Curve::EaseIn);
        assert_eq!(p.response.gamma, 1.0);
        assert!(!p.response.square);
        // keyboard_poll 1000 → tick 10 ms: −10/ln(0.5) ≈ 14.4 ms
        assert!((p.response.smoothing_ms - 14.4).abs() < 0.05, "{}", p.response.smoothing_ms);

        assert!((p.press_mm - 0.3).abs() < 1e-6);
        assert!((p.release_mm - 0.25).abs() < 1e-6);

        // mouse: campi presenti + default originali per i mancanti
        assert_eq!(p.mouse.vmax, 4200.0);
        assert_eq!(p.mouse.curve, Curve::EaseOut);
        assert_eq!(p.mouse.deadzone, 30.0);
        assert_eq!(p.mouse.smoothing_ms, 40.0);
        assert_eq!(p.mouse.hold_ms, 50.0);
        assert_eq!(p.mouse.decay_ms, 120.0);
        assert_eq!(p.mouse.denoise, 0.0);
        assert_eq!(p.mouse.stabilize, 0.0);
        assert!(!p.mouse.invert_y);
        assert_eq!(p.mouse.toggle_key, None);
        assert_eq!(p.mouse.buttons.left, Some("LT".into()));
        assert_eq!(p.mouse.buttons.right, Some("RT".into()));
        assert_eq!(p.mouse.buttons.middle, None); // M=""
    }

    #[test]
    fn missing_fields_fall_back_to_original_defaults() {
        // TOML quasi vuoto: tutto dai default originali di onlydich
        let p = from_onlydich("").unwrap();
        assert_eq!(p.stick.up, Some(14));
        assert_eq!(p.stick.down, Some(15));
        assert_eq!(p.stick.left, Some(9));
        assert_eq!(p.stick.right, Some(21));
        assert_eq!(p.buttons.get("A"), Some(&27));
        assert_eq!(p.buttons.get("B"), Some(&28)); // C
        assert_eq!(p.buttons.get("Start"), Some(&81)); // Ent
        assert_eq!(p.buttons.get("P1"), Some(&33)); // G
        assert_eq!(p.triggers.get("LT"), Some(&34));
        assert_eq!(p.triggers.get("RT"), Some(&40)); // B
        assert_eq!(p.dpad.up, Some(82));
        assert_eq!(p.dpad.down, Some(83)); // Down
        assert_eq!(p.dpad.left, Some(77)); // Left
        assert_eq!(p.dpad.right, Some(89)); // Right
        assert!(!p.stick_only, "default onlydich: false");
        assert!((p.press_mm - 0.2).abs() < 1e-6);
        assert_eq!(p.response.deadzone, 0.05);
        assert_eq!(p.response.saturation, 0.97);
        assert_eq!(p.response.smoothing_ms, 0.0, "smoothing_ema default 0 = spento");
        assert_eq!(p.mouse.vmax, 3500.0);
        assert_eq!(p.mouse.buttons.left, Some("LT".into()));
        assert_eq!(p.mouse.buttons.right, Some("RT".into()));
        assert_eq!(p.mouse.buttons.middle, None);
    }

    #[test]
    fn key_aliases_resolve() {
        assert_eq!(key_index("LShift"), Some(4)); // → LShf
        assert_eq!(key_index("LeftCtrl"), Some(5)); // → LCtl
        assert_eq!(key_index("Enter"), Some(81)); // → Ent
        assert_eq!(key_index("Space"), Some(41)); // → Spc
        assert_eq!(key_index("Escape"), Some(0)); // → Esc
        assert_eq!(key_index("CapsLock"), Some(3)); // → Caps
        assert_eq!(key_index("RShift"), Some(76)); // → RShf
        assert_eq!(key_index("W"), Some(14));
        assert_eq!(key_index(""), None);
        assert_eq!(key_index("NoSuchKey"), None);
    }

    #[test]
    fn smoothing_conversion_depends_on_tick() {
        // ema 0.4: tau = −tick/ln(0.6)
        assert!((smoothing_ms(0.4, 2.0) - 3.9).abs() < 0.05); // poll 8000
        assert!((smoothing_ms(0.4, 5.0) - 9.8).abs() < 0.05); // poll 4000
        assert!((smoothing_ms(0.4, 10.0) - 19.6).abs() < 0.05); // poll 1000
        assert_eq!(smoothing_ms(0.0, 2.0), 0.0, "0 = spento");
        assert_eq!(smoothing_ms(f32::NAN, 2.0), 0.0);
        assert_eq!(smoothing_ms(1.0, 2.0), 0.0, "ema 1 = istantaneo = spento");
    }

    #[test]
    fn unknown_and_empty_names_are_not_assigned() {
        let text = r#"
[stick_keys]
up = "NoSuchKey"
[buttons]
A = ""
B = "NoSuchKey"
NoSuchButton = "F"
[mouse_buttons]
L = "xyz"
"#;
        let p = from_onlydich(text).unwrap();
        assert_eq!(p.stick.up, None);
        assert!(!p.buttons.contains_key("A"));
        assert!(!p.buttons.contains_key("B"));
        assert!(!p.buttons.contains_key("NoSuchButton"));
        assert_eq!(p.mouse.buttons.left, None, "destinazione non valida → None");
        // la tabella [buttons] era presente: niente merge con i default,
        // tutte le voci erano non assegnabili → mappa vuota
        assert!(p.buttons.is_empty());
        // i CAMPI mancanti della tabella [stick_keys], invece, recuperano
        // il default del struct: S/A/D
        assert_eq!(p.stick.down, Some(15));
        assert_eq!(p.stick.left, Some(9));
        assert_eq!(p.stick.right, Some(21));
    }

    #[test]
    fn invalid_toml_is_an_error() {
        assert!(from_onlydich("this is [ not toml").is_err());
        // tipo sbagliato per un campo
        assert!(from_onlydich("press_mm = \"alto\"").is_err());
    }
}
