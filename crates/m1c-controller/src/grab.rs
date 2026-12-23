//! Cattura del mouse fisico (`EVIOCGRAB`): mentre fa da stick destro non deve
//! muovere anche il cursore, o il gioco riceverebbe doppio input.
//!
//! La cattura vive quanto lo stream restituito: lasciandolo cadere, o se il
//! processo muore, il kernel chiude i file e il mouse torna subito al sistema.

use std::io;
use std::time::{Duration, Instant};

use evdev::{BusType, Device, EventStream, EventType, Key, RelativeAxisType};
use futures::stream::{select_all, unfold};
use futures::StreamExt;
use tracing::{debug, info};

use crate::engine::{MouseEvent, MouseStream};

/// La M1 espone un suo mouse (tasti rimappati su movimenti): resta al sistema.
const KEYBOARD: (u16, u16) = (0x38ee, 0x0040);
/// Pulsanti ancora premuti: si aspetta al massimo questo tempo.
const BUTTONS_WAIT: Duration = Duration::from_secs(2);

/// Cattura tutti i mouse fisici. Errore se non ce n'è nessuno libero.
pub async fn mice() -> io::Result<MouseStream> {
    // enumerare apre ogni dispositivo di input: fuori dal task del motore
    let devices = tokio::task::spawn_blocking(grab_all).await.map_err(io::Error::other)??;
    let mut streams = Vec::with_capacity(devices.len());
    for d in devices {
        streams.push(events(d.into_event_stream()?).boxed());
    }
    Ok(select_all(streams).boxed())
}

fn is_mouse(d: &Device) -> bool {
    let id = d.input_id();
    d.supported_relative_axes().is_some_and(|a| a.contains(RelativeAxisType::REL_X) && a.contains(RelativeAxisType::REL_Y))
        && d.supported_keys().is_some_and(|k| k.contains(Key::BTN_LEFT))
        // Quelli virtuali (ydotool e simili) portano input di altri programmi.
        && id.bus_type() != BusType::BUS_VIRTUAL
        && (id.vendor(), id.product()) != KEYBOARD
}

fn grab_all() -> io::Result<Vec<Device>> {
    let mut mice: Vec<Device> = evdev::enumerate().map(|(_, d)| d).filter(is_mouse).collect();
    // Catturando a pulsante premuto il sistema non ne vedrebbe il rilascio.
    let deadline = Instant::now() + BUTTONS_WAIT;
    while mice.iter().any(buttons_down) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    mice.retain_mut(|d| match d.grab() {
        Ok(()) => true,
        Err(e) => {
            // di solito è già preso da un altro programma (es. un remapper)
            debug!("{} non catturato: {e}", d.name().unwrap_or("mouse"));
            false
        }
    });
    if mice.is_empty() {
        return Err(io::Error::new(io::ErrorKind::NotFound, "nessun mouse disponibile"));
    }
    for d in &mice {
        info!("catturato {}", d.name().unwrap_or("mouse").trim());
    }
    Ok(mice)
}

fn buttons_down(d: &Device) -> bool {
    d.get_key_state().is_ok_and(|k| [Key::BTN_LEFT, Key::BTN_RIGHT, Key::BTN_MIDDLE].iter().any(|b| k.contains(*b)))
}

/// Eventi di un mouse; finisce al primo errore di lettura (mouse staccato).
fn events(stream: EventStream) -> impl futures::Stream<Item = MouseEvent> + Send {
    unfold(stream, |mut s| async move {
        loop {
            let ev = s.next_event().await.ok()?;
            let out = match ev.event_type() {
                EventType::RELATIVE if ev.code() == RelativeAxisType::REL_X.0 => MouseEvent::Motion { dx: ev.value(), dy: 0 },
                EventType::RELATIVE if ev.code() == RelativeAxisType::REL_Y.0 => MouseEvent::Motion { dx: 0, dy: ev.value() },
                EventType::KEY => {
                    let which = match Key(ev.code()) {
                        Key::BTN_LEFT => 0,
                        Key::BTN_RIGHT => 1,
                        Key::BTN_MIDDLE => 2,
                        _ => continue,
                    };
                    MouseEvent::Button { which, down: ev.value() != 0 }
                }
                _ => continue,
            };
            return Some((out, s));
        }
    })
}
