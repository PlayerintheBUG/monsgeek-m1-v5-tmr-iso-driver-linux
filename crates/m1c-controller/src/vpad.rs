//! Controller virtuale "Xbox 360" via uinput.
//!
//! Identità: BUS_USB, VID 0x045e / PID 0x028e (trucco classico, massima
//! compatibilità SDL/Steam). Capabilities complete dal primo avvio: ricaricare
//! un profilo non ricrea mai il device.
//!
//! Attenzione: `VirtualPad::create` apre /dev/uinput. La logica pura non lo
//! chiama; chi tocca il device sta nell'engine.

use evdev::{
    AbsInfo, AbsoluteAxisType, AttributeSet, InputEvent, InputId, Key, UinputAbsSetup, BusType,
    uinput::{VirtualDevice, VirtualDeviceBuilder},
};
use std::io;

pub const AXIS_MAX: i32 = 32767;

/// Sorgente di eventi del pad: l'engine scrive qui lo stato, il device
/// virtuale (o un mock nei test) lo traduce in eventi.
pub trait PadSink: Send {
    fn emit(&mut self, s: &PadState) -> io::Result<()>;
}

/// Bit nel campo `buttons` di [`PadState`].
pub mod btn {
    pub const A: u32 = 1 << 0;
    pub const B: u32 = 1 << 1;
    pub const X: u32 = 1 << 2;
    pub const Y: u32 = 1 << 3;
    pub const LB: u32 = 1 << 4;
    pub const RB: u32 = 1 << 5;
    pub const BACK: u32 = 1 << 6;
    pub const START: u32 = 1 << 7;
    pub const GUIDE: u32 = 1 << 8;
    pub const LS: u32 = 1 << 9;
    pub const RS: u32 = 1 << 10;
    /// paddle posteriori (stile Elite) — pulsanti extra, non nello standard XInput
    pub const P1: u32 = 1 << 11;
    pub const P2: u32 = 1 << 12;
    pub const P3: u32 = 1 << 13;
    pub const P4: u32 = 1 << 14;
    pub const COUNT: u32 = 15;

    /// Nome del controllo ↔ bit. I giochi hanno assegnazioni salvate su questi
    /// nomi: l'ordine e le grafie non si toccano.
    pub const NAMES: [(&str, u32); 15] = [
        ("A", A),
        ("B", B),
        ("X", X),
        ("Y", Y),
        ("LB", LB),
        ("RB", RB),
        ("Back", BACK),
        ("Start", START),
        ("Guide", GUIDE),
        ("LS", LS),
        ("RS", RS),
        ("P1", P1),
        ("P2", P2),
        ("P3", P3),
        ("P4", P4),
    ];

    /// Bit del controllo con questo nome, o None se ignoto.
    pub fn bit(name: &str) -> Option<u32> {
        NAMES.iter().find(|(n, _)| *n == name).map(|(_, b)| *b)
    }

    /// Nomi dei controlli con bit attivo, nell'ordine di [`NAMES`].
    pub fn names(bits: u32) -> Vec<&'static str> {
        NAMES
            .iter()
            .filter(|(_, b)| bits & b != 0)
            .map(|(n, _)| *n)
            .collect()
    }
}

const BTN_CODES: [u16; btn::COUNT as usize] = [
    0x130, // A  BTN_SOUTH
    0x131, // B  BTN_EAST
    0x133, // X  BTN_NORTH
    0x134, // Y  BTN_WEST
    0x136, // LB BTN_TL
    0x137, // RB BTN_TR
    0x13a, // Back BTN_SELECT
    0x13b, // Start BTN_START
    0x13c, // Guide BTN_MODE
    0x13d, // LS BTN_THUMBL
    0x13e, // RS BTN_THUMBR
    0x2c0, // P1 BTN_TRIGGER_HAPPY1 (paddle)
    0x2c1, // P2 BTN_TRIGGER_HAPPY2
    0x2c2, // P3 BTN_TRIGGER_HAPPY3
    0x2c3, // P4 BTN_TRIGGER_HAPPY4
];

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct PadState {
    pub lx: i32,
    pub ly: i32,
    /// stick destro (mouse → deflessione)
    pub rx: i32,
    pub ry: i32,
    pub lt: i32,
    pub rt: i32,
    pub hat_x: i32,
    pub hat_y: i32,
    pub buttons: u32,
}

pub struct VirtualPad {
    device: VirtualDevice,
    last: PadState,
}

fn abs(code: AbsoluteAxisType, min: i32, max: i32) -> UinputAbsSetup {
    // fuzz/flat a 0: il filtraggio (deadzone, smoothing) lo fa il mapper.
    // resolution: unità evdev per mm (32767 / 3.6 mm ≈ 9102) — informativa.
    UinputAbsSetup::new(code, AbsInfo::new(0, min, max, 0, 0, 9102))
}

impl VirtualPad {
    pub fn create() -> io::Result<Self> {
        let mut keys = AttributeSet::<Key>::new();
        for &c in &BTN_CODES {
            keys.insert(Key(c));
        }

        let builder = VirtualDeviceBuilder::new()?
            .name("Xbox 360 Controller")
            .input_id(InputId::new(BusType::BUS_USB, 0x045e, 0x028e, 0x0110))
            .with_keys(&keys)?
            .with_absolute_axis(&abs(AbsoluteAxisType::ABS_X, -AXIS_MAX, AXIS_MAX))?
            .with_absolute_axis(&abs(AbsoluteAxisType::ABS_Y, -AXIS_MAX, AXIS_MAX))?
            .with_absolute_axis(&abs(AbsoluteAxisType::ABS_RX, -AXIS_MAX, AXIS_MAX))?
            .with_absolute_axis(&abs(AbsoluteAxisType::ABS_RY, -AXIS_MAX, AXIS_MAX))?
            .with_absolute_axis(&abs(AbsoluteAxisType::ABS_Z, 0, AXIS_MAX))?
            .with_absolute_axis(&abs(AbsoluteAxisType::ABS_RZ, 0, AXIS_MAX))?
            .with_absolute_axis(&abs(AbsoluteAxisType::ABS_HAT0X, -1, 1))?
            .with_absolute_axis(&abs(AbsoluteAxisType::ABS_HAT0Y, -1, 1))?;

        let device = builder.build()?;
        Ok(Self {
            device,
            last: PadState::default(),
        })
    }
}

impl PadSink for VirtualPad {
    /// Emette solo le differenze rispetto allo stato precedente.
    fn emit(&mut self, s: &PadState) -> io::Result<()> {
        let mut evs: Vec<InputEvent> = Vec::with_capacity(8);
        let abs_t = evdev::EventType::ABSOLUTE;
        let key_t = evdev::EventType::KEY;

        macro_rules! axis {
            ($code:expr, $cur:expr, $old:expr) => {
                if $cur != $old {
                    evs.push(InputEvent::new_now(abs_t, $code.0, $cur));
                }
            };
        }
        axis!(AbsoluteAxisType::ABS_X, s.lx, self.last.lx);
        axis!(AbsoluteAxisType::ABS_Y, s.ly, self.last.ly);
        axis!(AbsoluteAxisType::ABS_RX, s.rx, self.last.rx);
        axis!(AbsoluteAxisType::ABS_RY, s.ry, self.last.ry);
        axis!(AbsoluteAxisType::ABS_Z, s.lt, self.last.lt);
        axis!(AbsoluteAxisType::ABS_RZ, s.rt, self.last.rt);
        axis!(AbsoluteAxisType::ABS_HAT0X, s.hat_x, self.last.hat_x);
        axis!(AbsoluteAxisType::ABS_HAT0Y, s.hat_y, self.last.hat_y);

        for (bit, &code) in BTN_CODES.iter().enumerate() {
            let mask = 1u32 << bit;
            let cur = (s.buttons & mask) != 0;
            let old = (self.last.buttons & mask) != 0;
            if cur != old {
                evs.push(InputEvent::new_now(key_t, code, i32::from(cur)));
            }
        }

        if !evs.is_empty() {
            self.device.emit(&evs)?;
        }
        self.last = *s;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn btn_names_bit_roundtrip() {
        // ogni nome in NAMES risolve al bit giusto e vice versa
        for (i, (name, bit)) in btn::NAMES.iter().enumerate() {
            assert_eq!(*bit, 1u32 << i, "bit di {name} non in ordine");
            assert_eq!(btn::bit(name), Some(*bit));
        }
        assert_eq!(btn::bit("xyz"), None);
        assert_eq!(btn::bit(""), None);
        assert_eq!(btn::NAMES.len(), btn::COUNT as usize);
    }

    #[test]
    fn btn_names_filters_pressed() {
        let bits = btn::A | btn::START | btn::P4;
        assert_eq!(btn::names(bits), vec!["A", "Start", "P4"]);
        assert!(btn::names(0).is_empty());
        // bit fuori dai 15 noti: ignorato
        assert!(btn::names(1 << 20).is_empty());
    }

    #[test]
    fn pad_state_default_is_rest() {
        assert_eq!(PadState::default(), PadState {
            lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, hat_x: 0, hat_y: 0, buttons: 0,
        });
    }
}
