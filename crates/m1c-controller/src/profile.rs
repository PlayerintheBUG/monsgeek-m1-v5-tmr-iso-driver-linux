//! Modello dati dei profili: tasti → controlli del pad, parametri stick/trigger.
//!
//! I tasti sono INDICI FISICI della matrice firmware (`u8`, validi 0..=125),
//! non nomi: la risoluzione nome → indice avviene solo all'import (modulo
//! `import`). Il tasto Fn (65) non è mai assegnabile.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{self, Write};
use std::path::Path;

use crate::vpad::btn;

/// Indice massimo di tasto assegnabile (matrice del firmware M1).
pub const MAX_INDEX: u8 = 125;
/// Il tasto Fn non è mai assegnabile a un controllo.
pub const FN_KEY: u8 = 65;

/// Curva di risposta dello stick (e del mouse).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Curve {
    #[default]
    Linear,
    Gamma,
    EaseIn,
    EaseOut,
}

impl Curve {
    /// Applica la forma della curva a t già normalizzato 0..1.
    pub fn apply(self, t: f32, gamma: f32) -> f32 {
        match self {
            Curve::Linear => t,
            Curve::Gamma => t.powf(gamma.max(0.05)),
            Curve::EaseIn => t * t,
            Curve::EaseOut => 1.0 - (1.0 - t) * (1.0 - t),
        }
    }
}

/// Assegnazione dei 4 tasti di una direzione (stick o dpad). None = libero.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Keys4 {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub up: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub down: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<u8>,
}

/// Risposta analogica dello stick (e dei trigger, che usano la stessa LUT).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Response {
    /// deadzone inferiore, frazione della corsa
    pub deadzone: f32,
    /// satura prima del bottom-out
    pub saturation: f32,
    pub curve: Curve,
    pub gamma: f32,
    /// smoothing a costante di tempo (ms); 0 = spento
    pub smoothing_ms: f32,
    /// diagonali a lancio pieno: niente clamp circolare
    pub square: bool,
}

impl Default for Response {
    fn default() -> Self {
        Self {
            deadzone: 0.05,
            saturation: 0.97,
            curve: Curve::Linear,
            gamma: 1.0,
            smoothing_ms: 0.0,
            square: false,
        }
    }
}

/// Pulsanti del mouse → controlli del pad. None = non mappato.
///
/// I default a LIVELLO CAMPO (None) battono il default di struct: una tabella
/// [mouse.buttons] presente ma vuota deve deserializzare in "tutto None", non
/// riallinearsi a LT/RT (così il roundtrip TOML non corrompe i dati). Se la
/// tabella manca del tutto vale il default di struct (LT/RT).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MouseButtons {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub middle: Option<String>,
}

impl Default for MouseButtons {
    fn default() -> Self {
        Self {
            left: Some("LT".into()),
            right: Some("RT".into()),
            middle: None,
        }
    }
}

/// "mouse → stick destro": la velocità del mouse diventa deflessione dello
/// stick destro (mouse fermo = stick al centro).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MouseParams {
    /// velocità (unità/s) a cui la deflessione arriva a 1.0; oltre satura
    pub vmax: f32,
    /// velocità sotto la quale non succede nulla (rumore/tremolio), unità/s
    pub deadzone: f32,
    pub curve: Curve,
    pub gamma: f32,
    /// inseguimento del target: ms per avvicinarsi al ~63%
    pub smoothing_ms: f32,
    /// dopo lo stop il picco resta pieno per questi ms
    pub hold_ms: f32,
    /// ritorno a centro a mouse fermo (costante di tempo, ms)
    pub decay_ms: f32,
    /// denoiser EMA sulla velocità misurata (0 = passa tutto)
    pub denoise: f32,
    /// stabilizzatore: seconda EMA sull'uscita (0 = reattivo)
    pub stabilize: f32,
    /// inverte l'asse verticale (mouse su → stick giù)
    pub invert_y: bool,
    /// tasto che cattura e libera il mouse; None = nessuno
    #[serde(skip_serializing_if = "Option::is_none")]
    pub toggle_key: Option<u8>,
    pub buttons: MouseButtons,
}

impl Default for MouseParams {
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
            toggle_key: None,
            buttons: MouseButtons::default(),
        }
    }
}

/// Un profilo di mappatura completo.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Profile {
    /// identificativo stabile ([a-z0-9-], 1..=40), unico nella Config
    pub id: String,
    /// nome visualizzato
    pub name: String,
    /// stick: W/A/S/D di default
    pub stick: Keys4,
    /// controllo pulsante (nome di btn::NAMES) → indice tasto
    pub buttons: BTreeMap<String, u8>,
    /// trigger analogico → indice tasto ("LT"/"RT")
    pub triggers: BTreeMap<String, u8>,
    pub dpad: Keys4,
    pub response: Response,
    /// soglia di pressione pulsanti (mm)
    pub press_mm: f32,
    /// soglia di rilascio con isteresi (mm)
    pub release_mm: f32,
    /// modo "solo stick": il pad emette solo lo stick
    pub stick_only: bool,
    /// i tasti usati dal controller non scrivono finché è acceso
    pub silence: bool,
    pub mouse: MouseParams,
}

impl Default for Profile {
    fn default() -> Self {
        let mut buttons = BTreeMap::new();
        buttons.insert("A".into(), 27); // F
        buttons.insert("B".into(), 28); // C
        buttons.insert("X".into(), 20); // E
        buttons.insert("Y".into(), 26); // R
        buttons.insert("LB".into(), 4); // Shift sx
        buttons.insert("RB".into(), 8); // Q
        buttons.insert("Start".into(), 81); // Invio
        buttons.insert("Back".into(), 2); // Tab
        let mut triggers = BTreeMap::new();
        triggers.insert("LT".into(), 34); // V
        triggers.insert("RT".into(), 40); // B
        Self {
            id: "default".into(),
            name: "Predefinito".into(),
            stick: Keys4 {
                up: Some(14),
                down: Some(15),
                left: Some(9),
                right: Some(21),
            },
            buttons,
            triggers,
            dpad: Keys4 {
                up: Some(82),
                down: Some(83),
                left: Some(77),
                right: Some(89),
            },
            response: Response::default(),
            press_mm: 0.2,
            release_mm: 0.15,
            stick_only: true,
            silence: true,
            mouse: MouseParams::default(),
        }
    }
}

/// NaN/inf → il default: un TOML scritto a mano non deve mandare in tilt il mapper.
fn finite_or(v: f32, default: f32) -> f32 {
    if v.is_finite() {
        v
    } else {
        default
    }
}

/// Tasto non assegnabile (fuori matrice o Fn) → none.
fn clean_key(k: &mut Option<u8>) {
    if let Some(i) = *k {
        if i > MAX_INDEX || i == FN_KEY {
            *k = None;
        }
    }
}

/// Destinazione del mouse valida: "LT", "RT" o un nome di btn::NAMES.
fn clean_dest(dest: &mut Option<String>) {
    if let Some(s) = dest {
        let ok = s == "LT" || s == "RT" || btn::bit(s).is_some();
        if !ok {
            *dest = None;
        }
    }
}

impl Profile {
    /// Riporta il profilo a valori validi: numeri non finiti → default,
    /// clamp dei range, tasti illeciti e nomi sconosciuti rimossi.
    /// Idempotente: può essere chiamata più volte senza effetti.
    pub fn normalize(&mut self) {
        let d = Response::default();
        self.response.deadzone = finite_or(self.response.deadzone, d.deadzone);
        self.response.saturation = finite_or(self.response.saturation, d.saturation);
        self.response.gamma = finite_or(self.response.gamma, d.gamma);
        self.response.smoothing_ms = finite_or(self.response.smoothing_ms, d.smoothing_ms);
        self.press_mm = finite_or(self.press_mm, 0.2);
        self.release_mm = finite_or(self.release_mm, 0.15);
        let md = MouseParams::default();
        self.mouse.vmax = finite_or(self.mouse.vmax, md.vmax);
        self.mouse.deadzone = finite_or(self.mouse.deadzone, md.deadzone);
        self.mouse.gamma = finite_or(self.mouse.gamma, md.gamma);
        self.mouse.smoothing_ms = finite_or(self.mouse.smoothing_ms, md.smoothing_ms);
        self.mouse.hold_ms = finite_or(self.mouse.hold_ms, md.hold_ms);
        self.mouse.decay_ms = finite_or(self.mouse.decay_ms, md.decay_ms);
        self.mouse.denoise = finite_or(self.mouse.denoise, md.denoise);
        self.mouse.stabilize = finite_or(self.mouse.stabilize, md.stabilize);

        // limiti di sicurezza
        self.response.deadzone = self.response.deadzone.clamp(0.0, 0.4);
        self.response.saturation = self
            .response
            .saturation
            .clamp(self.response.deadzone + 0.05, 1.0);
        self.response.gamma = self.response.gamma.clamp(0.2, 4.0);
        self.response.smoothing_ms = self.response.smoothing_ms.clamp(0.0, 100.0);
        self.press_mm = self.press_mm.clamp(0.05, 3.4);
        // isteresi: release strictly sotto press
        self.release_mm = self.release_mm.clamp(0.0, self.press_mm - 0.01);
        self.mouse.vmax = self.mouse.vmax.clamp(200.0, 20000.0);
        self.mouse.deadzone = self.mouse.deadzone.clamp(0.0, 500.0);
        self.mouse.smoothing_ms = self.mouse.smoothing_ms.clamp(5.0, 300.0);
        self.mouse.hold_ms = self.mouse.hold_ms.clamp(0.0, 300.0);
        self.mouse.decay_ms = self.mouse.decay_ms.clamp(20.0, 1000.0);
        self.mouse.denoise = self.mouse.denoise.clamp(0.0, 0.95);
        self.mouse.stabilize = self.mouse.stabilize.clamp(0.0, 0.95);

        // tasti illeciti → non assegnati
        clean_key(&mut self.stick.up);
        clean_key(&mut self.stick.down);
        clean_key(&mut self.stick.left);
        clean_key(&mut self.stick.right);
        clean_key(&mut self.dpad.up);
        clean_key(&mut self.dpad.down);
        clean_key(&mut self.dpad.left);
        clean_key(&mut self.dpad.right);
        clean_key(&mut self.mouse.toggle_key);
        let bad_idx = |i: &u8| *i > MAX_INDEX || *i == FN_KEY;
        self.buttons
            .retain(|name, idx| btn::bit(name).is_some() && !bad_idx(idx));
        self.triggers
            .retain(|name, idx| (name == "LT" || name == "RT") && !bad_idx(idx));

        // destinazioni del mouse non valide → None
        clean_dest(&mut self.mouse.buttons.left);
        clean_dest(&mut self.mouse.buttons.right);
        clean_dest(&mut self.mouse.buttons.middle);

        // nome presentabile: niente caratteri di controllo, trim, max 40 char
        let cleaned: String = self.name.chars().filter(|c| !c.is_control()).collect();
        let cleaned = cleaned.trim();
        let truncated: String = cleaned.chars().take(40).collect();
        self.name = if truncated.is_empty() {
            "Profilo".into()
        } else {
            truncated
        };
    }

    /// Tasti che il controller usa davvero: sempre stick e toggle del mouse;
    /// se !stick_only anche pulsanti, trigger e dpad.
    pub fn used_keys(&self) -> BTreeSet<u8> {
        let mut s = BTreeSet::new();
        for k in [
            self.stick.up,
            self.stick.down,
            self.stick.left,
            self.stick.right,
        ]
        .into_iter()
        .flatten()
        {
            s.insert(k);
        }
        if let Some(k) = self.mouse.toggle_key {
            s.insert(k);
        }
        if !self.stick_only {
            s.extend(self.buttons.values().copied());
            s.extend(self.triggers.values().copied());
            for k in [
                self.dpad.up,
                self.dpad.down,
                self.dpad.left,
                self.dpad.right,
            ]
            .into_iter()
            .flatten()
            {
                s.insert(k);
            }
        }
        s
    }
}

/// Configurazione a disco: più profili, uno attivo.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub version: u32,
    /// id del profilo attivo
    pub active: String,
    pub profiles: Vec<Profile>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            version: 1,
            active: "default".into(),
            profiles: vec![Profile::default()],
        }
    }
}

/// id valido: [a-z0-9-], 1..=40 caratteri.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.chars().count() <= 40
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

impl Config {
    /// Normalizza la config: version, id univoci e validi, numero di profili,
    /// profilo attivo esistente. Anche i profili interni vengono normalizzati,
    /// così `load` restituisce sempre dati sanificati.
    pub fn normalize(&mut self) {
        self.version = 1;
        self.profiles.truncate(32);
        if self.profiles.is_empty() {
            self.profiles.push(Profile::default());
        }
        let mut used: BTreeSet<String> = BTreeSet::new();
        for p in &mut self.profiles {
            if valid_id(&p.id) && !used.contains(&p.id) {
                used.insert(p.id.clone());
                continue;
            }
            // id non valido o duplicato → "profilo-N" libero
            let mut n = 1u32;
            loop {
                let candidate = format!("profilo-{n}");
                if !used.contains(&candidate) {
                    p.id = candidate;
                    used.insert(p.id.clone());
                    break;
                }
                n += 1;
            }
        }
        for p in &mut self.profiles {
            p.normalize();
        }
        if !self.profiles.iter().any(|p| p.id == self.active) {
            self.active = self.profiles[0].id.clone();
        }
    }

    /// Il profilo attivo. Dopo `normalize` `active` esiste sempre; il fallback
    /// sul primo copre una Config costruita a mano senza normalizzare.
    pub fn active_profile(&self) -> &Profile {
        self.profiles
            .iter()
            .find(|p| p.id == self.active)
            .unwrap_or(&self.profiles[0])
    }

    /// Carica la config da disco. File assente → Ok(None); TOML non valido →
    /// Err(InvalidData): chi chiama NON deve sovrascrivere il file.
    pub fn load(path: &Path) -> io::Result<Option<Self>> {
        let text = match fs::read_to_string(path) {
            Ok(t) => t,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let mut cfg: Config = toml::from_str(&text)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        cfg.normalize();
        Ok(Some(cfg))
    }

    /// Salva in modo atomico. I None non vengono scritti.
    pub fn save(&self, path: &Path) -> io::Result<()> {
        let text = toml::to_string_pretty(self)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        write_atomic(path, &text)
    }
}

/// Scrive un file intero o per niente, anche se il PC si spegne a metà: file
/// temporaneo nella stessa cartella, portato su disco, poi rename.
pub fn write_atomic(path: &Path, text: &str) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    let mut f = fs::File::create(&tmp)?;
    f.write_all(text.as_bytes())?;
    f.sync_all()?;
    fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    // nei test è più leggibile partire dal default e modificare i campi
    #![allow(clippy::field_reassign_with_default)]

    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("m1c-controller-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn curve_apply_shapes() {
        assert_eq!(Curve::Linear.apply(0.3, 1.0), 0.3);
        assert!((Curve::EaseIn.apply(0.5, 1.0) - 0.25).abs() < 1e-6);
        assert!((Curve::EaseOut.apply(0.5, 1.0) - 0.75).abs() < 1e-6);
        assert!((Curve::Gamma.apply(0.5, 2.0) - 0.25).abs() < 1e-6);
        // gamma degeneri non propagano NaN
        assert!((Curve::Gamma.apply(0.5, 0.0) - 0.5f32.powf(0.05)).abs() < 1e-6);
    }

    #[test]
    fn normalize_nan_inf_and_out_of_range() {
        let mut p = Profile::default();
        p.response.deadzone = f32::NAN;
        p.response.saturation = f32::INFINITY;
        p.response.gamma = f32::NEG_INFINITY;
        p.response.smoothing_ms = f32::NAN;
        p.press_mm = f32::NAN;
        p.release_mm = f32::INFINITY;
        p.mouse.vmax = f32::NAN;
        p.mouse.deadzone = f32::INFINITY;
        p.mouse.smoothing_ms = f32::NAN;
        p.mouse.hold_ms = f32::INFINITY;
        p.mouse.decay_ms = f32::NAN;
        p.mouse.denoise = f32::NAN;
        p.mouse.stabilize = f32::INFINITY;
        p.normalize();
        let d = Response::default();
        assert_eq!(p.response.deadzone, d.deadzone);
        assert_eq!(p.response.saturation, d.saturation);
        assert_eq!(p.response.gamma, d.gamma);
        assert_eq!(p.response.smoothing_ms, 0.0);
        assert_eq!(p.press_mm, 0.2);
        assert_eq!(p.release_mm, 0.15);
        assert!(p.response.deadzone.is_finite());
        assert!(p.mouse.vmax.is_finite());
        assert!(p.mouse.denoise.is_finite());

        // valori fuori range → clamp
        let mut p = Profile::default();
        p.response.deadzone = 0.9;
        p.response.saturation = 0.1; // sotto deadzone+0.05 dopo il clamp
        p.response.gamma = 10.0;
        p.response.smoothing_ms = -5.0;
        p.press_mm = 99.0;
        p.release_mm = 99.0;
        p.mouse.vmax = 1.0;
        p.mouse.deadzone = -10.0;
        p.mouse.smoothing_ms = 1.0;
        p.mouse.hold_ms = 999.0;
        p.mouse.decay_ms = 1.0;
        p.mouse.denoise = 1.5;
        p.mouse.stabilize = -1.0;
        p.normalize();
        assert_eq!(p.response.deadzone, 0.4);
        // confronto approssimato: il bound è deadzone+0.05 in aritmetica f32
        assert!((p.response.saturation - 0.45).abs() < 1e-6);
        assert_eq!(p.response.gamma, 4.0);
        assert_eq!(p.response.smoothing_ms, 0.0);
        assert_eq!(p.press_mm, 3.4);
        assert!((p.release_mm - 3.39).abs() < 1e-6); // press-0.01
        assert_eq!(p.mouse.vmax, 200.0);
        assert_eq!(p.mouse.deadzone, 0.0);
        assert_eq!(p.mouse.smoothing_ms, 5.0);
        assert_eq!(p.mouse.hold_ms, 300.0);
        assert_eq!(p.mouse.decay_ms, 20.0);
        assert_eq!(p.mouse.denoise, 0.95);
        assert_eq!(p.mouse.stabilize, 0.0);
    }

    #[test]
    fn normalize_removes_bad_keys_and_names() {
        let mut p = Profile::default();
        p.stick.up = Some(200); // fuori matrice
        p.stick.down = Some(FN_KEY); // Fn non assegnabile
        p.dpad.left = Some(126);
        p.mouse.toggle_key = Some(FN_KEY);
        p.buttons.insert("NoSuchButton".into(), 27);
        p.buttons.insert("A".into(), FN_KEY);
        p.buttons.insert("B".into(), 200);
        p.triggers.insert("LT".into(), 34);
        p.triggers.insert("XX".into(), 34);
        p.triggers.insert("RT".into(), FN_KEY);
        p.mouse.buttons.left = Some("xyz".into());
        p.mouse.buttons.right = Some("A".into()); // nome btn valido
        p.mouse.buttons.middle = Some("RT".into());
        p.name = "  mio \u{7}profilo  ".into();
        p.normalize();
        assert_eq!(p.stick.up, None);
        assert_eq!(p.stick.down, None);
        assert_eq!(p.dpad.left, None);
        assert_eq!(p.mouse.toggle_key, None);
        assert!(!p.buttons.contains_key("NoSuchButton"));
        assert!(!p.buttons.contains_key("A"));
        assert!(!p.buttons.contains_key("B"));
        assert_eq!(p.buttons.get("X"), Some(&20)); // binding buono intatto
        assert_eq!(p.triggers.get("LT"), Some(&34));
        assert!(!p.triggers.contains_key("XX"));
        assert!(!p.triggers.contains_key("RT"));
        assert_eq!(p.mouse.buttons.left, None);
        assert_eq!(p.mouse.buttons.right, Some("A".into()));
        assert_eq!(p.mouse.buttons.middle, Some("RT".into()));
        assert_eq!(p.name, "mio profilo");

        // nome vuoto dopo pulizia → "Profilo"; max 40 char (char, non byte)
        let mut p = Profile::default();
        p.name = "\u{7}\u{7}".into();
        p.normalize();
        assert_eq!(p.name, "Profilo");
        let mut p = Profile::default();
        p.name = "é".repeat(50);
        p.normalize();
        assert_eq!(p.name.chars().count(), 40);
    }

    #[test]
    fn normalize_is_idempotent() {
        let mut p = Profile::default();
        p.response.deadzone = f32::NAN;
        p.buttons.insert("A".into(), 200);
        p.name = "  x  ".into();
        p.normalize();
        let once = p.clone();
        p.normalize();
        assert_eq!(p, once);
    }

    #[test]
    fn used_keys_respects_stick_only() {
        let mut p = Profile::default();
        p.stick_only = false;
        let all = p.used_keys();
        // stick (14,15,9,21) + buttons + triggers + dpad
        for k in [14, 15, 9, 21, 27, 28, 20, 26, 4, 8, 81, 2, 34, 40, 82, 83, 77, 89] {
            assert!(all.contains(&k), "chiave {k} mancante");
        }
        let mut only = p.clone();
        only.stick_only = true;
        let keys = only.used_keys();
        assert_eq!(keys, BTreeSet::from([14, 15, 9, 21]));
        // il toggle key del mouse conta sempre
        let mut with_toggle = only.clone();
        with_toggle.mouse.toggle_key = Some(50);
        assert!(with_toggle.used_keys().contains(&50));
    }

    #[test]
    fn toml_roundtrip_with_nones() {
        let mut p = Profile::default();
        p.stick = Keys4::default(); // tutti None
        p.dpad = Keys4::default();
        p.buttons.clear();
        p.triggers.clear();
        p.mouse.buttons = MouseButtons {
            left: None,
            right: None,
            middle: None,
        };
        p.mouse.toggle_key = None;
        let s = toml::to_string_pretty(&p).unwrap();
        assert!(!s.contains("toggle_key"), "i None non vengono scritti");
        let q: Profile = toml::from_str(&s).unwrap();
        assert_eq!(p, q, "roundtrip TOML con None");
    }

    #[test]
    fn json_roundtrip_with_nones() {
        let mut p = Profile::default();
        p.stick.up = None;
        p.mouse.buttons.middle = None;
        p.mouse.toggle_key = Some(50);
        let s = serde_json::to_string(&p).unwrap();
        let q: Profile = serde_json::from_str(&s).unwrap();
        assert_eq!(p, q, "roundtrip JSON");
        // campo mancante → default del struct
        let q: Profile = serde_json::from_str("{}").unwrap();
        assert_eq!(q, Profile::default());
    }

    #[test]
    fn config_normalize_ids_and_active() {
        let mut cfg = Config::default();
        let mut second = Profile::default();
        second.id = "default".into(); // duplicato
        let mut third = Profile::default();
        third.id = "Non Valido!".into();
        let mut fourth = Profile::default();
        fourth.id = "gioco-2".into();
        cfg.profiles = vec![
            Profile::default(),
            second,
            third,
            fourth,
        ];
        cfg.active = "inesistente".into();
        cfg.normalize();
        assert_eq!(cfg.version, 1);
        let ids: Vec<&str> = cfg.profiles.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids[0], "default");
        assert_ne!(ids[1], "default", "duplicato rinominato");
        assert!(valid_id(ids[1]));
        assert!(valid_id(ids[2]), "id non valido rinominato");
        assert_ne!(ids[1], ids[2]);
        assert_eq!(ids[3], "gioco-2");
        assert_eq!(cfg.active, "default", "active manca → il primo");
        // active_profile coerente
        assert_eq!(cfg.active_profile().id, "default");
        cfg.active = "gioco-2".into();
        assert_eq!(cfg.active_profile().id, "gioco-2");

        // config vuota → un profilo default
        let mut empty = Config {
            version: 99,
            active: String::new(),
            profiles: vec![],
        };
        empty.normalize();
        assert_eq!(empty.profiles.len(), 1);
        assert_eq!(empty.profiles[0], Profile::default());
        assert_eq!(empty.active, "default");

        // max 32 profili
        let mut many = Config::default();
        many.profiles = (0..40).map(|i| {
            let mut p = Profile::default();
            p.id = format!("p-{i}");
            p
        }).collect();
        many.normalize();
        assert_eq!(many.profiles.len(), 32);
    }

    #[test]
    fn save_atomic_and_load() {
        let dir = temp_dir("save");
        let path = dir.join("sub").join("config.toml");
        let cfg = Config::default();
        cfg.save(&path).unwrap();
        assert!(path.exists());
        assert!(!dir.join("sub").join("config.tmp").exists(), "temp rimosso dal rename");
        let loaded = Config::load(&path).unwrap().unwrap();
        assert_eq!(loaded, cfg);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_missing_file_is_none() {
        let dir = temp_dir("missing");
        let path = dir.join("nope.toml");
        assert!(Config::load(&path).unwrap().is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_invalid_toml_errors_and_keeps_file() {
        let dir = temp_dir("invalid");
        let path = dir.join("config.toml");
        let bad = "this is [ not toml";
        fs::write(&path, bad).unwrap();
        let err = Config::load(&path).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
        assert_eq!(fs::read_to_string(&path).unwrap(), bad, "il file resta intatto");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_normalizes_on_read() {
        let dir = temp_dir("normalizes");
        let path = dir.join("config.toml");
        let mut cfg = Config::default();
        cfg.version = 7;
        cfg.active = "fantasma".into();
        cfg.profiles[0].response.deadzone = 0.99;
        cfg.save(&path).unwrap();
        let loaded = Config::load(&path).unwrap().unwrap();
        assert_eq!(loaded.version, 1);
        assert_eq!(loaded.active, "default");
        assert_eq!(loaded.profiles[0].response.deadzone, 0.4);
        let _ = fs::remove_dir_all(&dir);
    }
}
