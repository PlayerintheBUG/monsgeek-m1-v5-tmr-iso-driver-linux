//! Frame del protocollo reattivo e parametri LED: funzioni pure (testate).
//!
//! Adattato da monsgeek-akko-linux (iot_driver_linux/src/protocol.rs — moduli
//! `audio_viz` e `screen_color`, e `set_music_viz_mode`/`set_led_with_option` di
//! monsgeek-keyboard), GPL-3.0.
//!
//! I payload qui sono quelli che `DeviceOwner::send_report(cmd, data, checksum)`
//! frammes col transport: `[report_id=0][cmd][data...][checksum]`.
//! I checksum sono quelli del codice a monte: Bit7 per 0x0D/0x0E (come
//! `send_raw_cmd_fast` a monte), Bit8 per 0x07 SET_LEDPARAM (come
//! `SetLedParams` del transport).

use m1c_transport::command::{HidCommand, LedMode, SetLedParams, BRIGHTNESS_MAX, DAZZLE_ON, SPEED_MAX};
use m1c_transport::ChecksumType;

use crate::owner::DeviceOwner;

/// SET_LEDPARAM: parametri luci `[modo, velocità, luminosità, option, r, g, b]`.
pub const CMD_SET_LEDPARAM: u8 = 0x07;
/// GET_LEDPARAM: lettura dei parametri luci correnti (query).
pub const CMD_GET_LEDPARAM: u8 = 0x87;
/// SET_AUDIO_VIZ: 16 livelli di banda per la modalità "musica".
#[cfg(feature = "music")]
pub const CMD_SET_AUDIO_VIZ: u8 = 0x0D;
/// SET_SCREEN_COLOR: RGB medio per la modalità "colore schermo".
#[cfg(feature = "screen")]
pub const CMD_SET_SCREEN_COLOR: u8 = 0x0E;

/// Numero di bande audio-viz del dispositivo.
#[cfg(feature = "music")]
pub const NUM_BANDE: usize = 16;
/// Valore massimo di un livello di banda (0-6).
#[cfg(feature = "music")]
pub const LIVELLO_MAX: u8 = 6;

/// Parametri LED correnti letti dalla tastiera, per riusare luminosità,
/// velocità e colore come fa il codice a monte.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParamsLed {
    pub luminosita: u8,
    pub velocita: u8,
    pub colore: (u8, u8, u8),
    pub dazzle: bool,
}

impl Default for ParamsLed {
    fn default() -> Self {
        // Fallback a monte (`get_led_params().ok()` fallito): luminosità 4,
        // velocità 0, nero, niente dazzle.
        Self {
            luminosita: 4,
            velocita: 0,
            colore: (0, 0, 0),
            dazzle: false,
        }
    }
}

/// Legge i parametri LED correnti con la query GET_LEDPARAM (0x87). Best-effort:
/// su errore di trasporto o risposta inattesa restituisce i default.
pub async fn leggi_parametri_led(owner: &DeviceOwner) -> ParamsLed {
    let risposta = match owner
        .transact(CMD_GET_LEDPARAM, Vec::new(), ChecksumType::Bit7)
        .await
    {
        Ok(r) => r,
        Err(_) => return ParamsLed::default(),
    };
    analizza_parametri_led(&risposta).unwrap_or_default()
}

/// Parsing della risposta GET_LEDPARAM: `[0]`=echo 0x87, `[1]`=modo, `[2]`=
/// velocità invertita, `[3]`=luminosità, `[4]`=option, `[5..8]`=RGB.
pub fn analizza_parametri_led(dati: &[u8]) -> Option<ParamsLed> {
    if dati.len() < 8 || dati[0] != CMD_GET_LEDPARAM {
        return None;
    }
    Some(ParamsLed {
        luminosita: dati[3].min(BRIGHTNESS_MAX),
        velocita: SPEED_MAX - dati[2].min(SPEED_MAX),
        colore: (dati[5], dati[6], dati[7]),
        dazzle: (dati[4] & 0x0F) == DAZZLE_ON,
    })
}

/// Espande le bande normalizzate (0.0-1.0, già AGC- e curva-applicate) nei 16
/// livelli del dispositivo (0-[LIVELLO_MAX]). A monte le 16 bande di analisi
/// combaciano 1:1 con le 16 bande audio-viz, quindi la mappatura è identità.
#[cfg(feature = "music")]
pub fn bande_a_livelli(bande: &[f32; NUM_BANDE]) -> [u8; NUM_BANDE] {
    let mut livelli = [0u8; NUM_BANDE];
    for (i, liv) in livelli.iter_mut().enumerate() {
        let b = bande[i].clamp(0.0, 1.0);
        *liv = (b * LIVELLO_MAX as f32).round() as u8;
    }
    livelli
}

/// Payload per `send_report(0x0D, data, Bit7)`: il layout USB di
/// `audio_viz::build_report` a monte — 6 byte di padding, slot del checksum
/// (scritto dal transport in `data[6]`), poi i 16 livelli a payload+8
/// (`data[7..23]`).
#[cfg(feature = "music")]
pub fn frame_audio_viz(livelli: &[u8; NUM_BANDE]) -> Vec<u8> {
    let mut data = vec![0u8; 23];
    for (i, &l) in livelli.iter().enumerate() {
        data[7 + i] = l.min(LIVELLO_MAX);
    }
    data
}

/// Payload per `send_report(0x0E, data, Bit7)`: `[r, g, b]` + padding, con lo
/// slot del checksum in `data[6]` (formato di `screen_color::build_report` a
/// monte).
#[cfg(feature = "screen")]
pub fn frame_screen_color(r: u8, g: u8, b: u8) -> Vec<u8> {
    vec![r, g, b, 0, 0, 0, 0]
}

/// Payload per `send_report(0x07, data, Bit8)`: modalità "musica" (22,
/// MusicBars) con stile a barre verticali e arcobaleno integrato (come
/// `set_music_viz_mode` a monte con colore `None`: option = DAZZLE_OFF, RGB
/// nulle), riusando la luminosità corrente. La velocità è ignorata da questo
/// effetto: a monte si scrive 0 (qui `speed = SPEED_MAX` → byte 0 invertito).
#[cfg(feature = "music")]
pub fn frame_ledparam_musica(luminosita: u8) -> Vec<u8> {
    SetLedParams::new()
        .mode(LedMode::MusicBars)
        .speed(SPEED_MAX)
        .brightness(luminosita)
        .color(0, 0, 0)
        .dazzle(false)
        .to_data()
}

/// Payload per `send_report(0x07, data, Bit8)`: modalità "colore schermo" (21,
/// ScreenSync) riusando luminosità/velocità/colore/dazzle correnti (come
/// `run_screen_color_mode` a monte con i parametri salvati).
#[cfg(feature = "screen")]
pub fn frame_ledparam_screen(params: &ParamsLed) -> Vec<u8> {
    SetLedParams::new()
        .mode(LedMode::ScreenSync)
        .speed(params.velocita)
        .brightness(params.luminosita)
        .color(params.colore.0, params.colore.1, params.colore.2)
        .dazzle(params.dazzle)
        .to_data()
}

#[cfg(test)]
mod tests {
    use super::*;
    use m1c_transport::protocol::build_command;

    #[test]
    #[cfg(feature = "music")]
    fn frame_audio_viz_riproduce_il_wire_a_monte() {
        // Layout USB di audio_viz::build_report a monte:
        // [report_id, 0x0D, 6 padding, checksum, 16 livelli, padding a 64].
        let livelli = [1u8, 2, 3, 4, 5, 6, 0, 1, 2, 3, 4, 5, 6, 0, 1, 2];
        let data = frame_audio_viz(&livelli);
        assert_eq!(data.len(), 23);
        assert!(data[..7].iter().all(|&b| b == 0), "padding + slot checksum");
        assert_eq!(&data[7..23], &livelli[..], "livelli a payload+8");

        let wire = build_command(CMD_SET_AUDIO_VIZ, &data, ChecksumType::Bit7);
        assert_eq!(wire[0], 0, "report id");
        assert_eq!(wire[1], 0x0D);
        assert!(wire[2..8].iter().all(|&b| b == 0));
        assert_eq!(wire[8], 255 - 0x0D, "checksum = 255 - (cmd + padding)");
        assert_eq!(&wire[9..25], &livelli[..]);
        assert!(wire[25..].iter().all(|&b| b == 0));
    }

    #[test]
    #[cfg(feature = "music")]
    fn frame_audio_viz_limita_i_livelli() {
        let livelli = [7u8; NUM_BANDE]; // oltre LIVELLO_MAX (6)
        let data = frame_audio_viz(&livelli);
        assert!(data[7..23].iter().all(|&b| b == LIVELLO_MAX));
    }

    #[test]
    #[cfg(feature = "screen")]
    fn frame_screen_color_riproduce_il_wire_a_monte() {
        // Layout di screen_color::build_report a monte:
        // [report_id, 0x0E, r, g, b, 0, 0, 0, checksum].
        let data = frame_screen_color(10, 20, 30);
        assert_eq!(data, vec![10, 20, 30, 0, 0, 0, 0]);

        let wire = build_command(CMD_SET_SCREEN_COLOR, &data, ChecksumType::Bit7);
        assert_eq!(wire[1], 0x0E);
        assert_eq!(&wire[2..5], &[10, 20, 30]);
        let somma: u32 = wire[1..8].iter().map(|&b| b as u32).sum();
        assert_eq!(wire[8], (255 - (somma & 0xFF)) as u8);
    }

    #[test]
    #[cfg(feature = "music")]
    fn frame_ledparam_musica_corrisponde_a_monte() {
        // A monte set_music_viz_mode(22, stile 0, luminosità, colore None):
        // [22, 0, luminosità, 8 (DAZZLE_OFF), 0, 0, 0] con checksum Bit8.
        let data = frame_ledparam_musica(3);
        assert_eq!(data, vec![22, 0, 3, 8, 0, 0, 0]);

        let wire = build_command(CMD_SET_LEDPARAM, &data, ChecksumType::Bit8);
        let somma: u32 = wire[1..9].iter().map(|&b| b as u32).sum();
        assert_eq!(wire[9], (255 - (somma & 0xFF)) as u8, "checksum Bit8 in byte 9");
    }

    #[test]
    #[cfg(feature = "screen")]
    fn frame_ledparam_screen_riusa_i_parametri() {
        let params = ParamsLed {
            luminosita: 2,
            velocita: 3,
            colore: (200, 100, 50),
            dazzle: true,
        };
        // [21, 4-3=1, 2, 7 (DAZZLE_ON), 200, 100, 50]
        assert_eq!(
            frame_ledparam_screen(&params),
            vec![21, 1, 2, 7, 200, 100, 50]
        );
    }

    #[test]
    fn parsing_parametri_led() {
        // echo 0x87, modo 1, velocità invertita 2 (→ 4-2=2), lum 4, option 8, RGB.
        let resp = [0x87, 1, 2, 4, 8, 255, 128, 64];
        let p = analizza_parametri_led(&resp).expect("risposta valida");
        assert_eq!(p.luminosita, 4);
        assert_eq!(p.velocita, 2);
        assert_eq!(p.colore, (255, 128, 64));
        assert!(!p.dazzle);

        // option con dazzle (low nibble 7 = DAZZLE_ON).
        let resp = [0x87, 1, 0, 4, 7, 1, 2, 3];
        assert!(analizza_parametri_led(&resp).unwrap().dazzle);

        // Echo errato o risposta corta: None.
        assert!(analizza_parametri_led(&[0x86, 1, 2, 4, 8, 1, 2, 3]).is_none());
        assert!(analizza_parametri_led(&[0x87, 1]).is_none());
    }

    #[test]
    #[cfg(feature = "music")]
    fn bande_a_livelli_scala_limita_e_arrotonda() {
        let mut bande = [0.0f32; NUM_BANDE];
        bande[1] = 0.5; // 0.5 * 6 = 3
        bande[2] = 1.0; // 6
        bande[3] = 2.0; // oltre 1.0 → clampato a 6
        bande[4] = 0.26; // 0.26 * 6 = 1.56 → 2
        let livelli = bande_a_livelli(&bande);
        assert_eq!(livelli[0], 0);
        assert_eq!(livelli[1], 3);
        assert_eq!(livelli[2], 6);
        assert_eq!(livelli[3], 6);
        assert_eq!(livelli[4], 2);
    }
}
