//! Prova con il pad vero: lo crea, ci fa passare degli eventi finti di tastiera
//! e rilegge dal sistema ciò che vedrebbe un gioco. Richiede /dev/uinput e fa
//! comparire per un attimo un controller, quindi va chiesta a mano:
//!
//!     cargo test -p m1c-controller --test uinput -- --ignored

use std::collections::HashMap;
use std::io;
use std::time::{Duration, Instant};

use evdev::{Device, EventType};
use futures::FutureExt;
use m1c_controller::engine::{self, Command, Input, Live};
use m1c_controller::profile::Profile;
use m1c_controller::vpad::{VirtualPad, AXIS_MAX};
use tokio::sync::{mpsc, watch};

const ABS_X: u16 = 0;
const ABS_Y: u16 = 1;
const ABS_Z: u16 = 2;
const BTN_SOUTH: u16 = 0x130;

fn find_pad() -> Option<Device> {
    evdev::enumerate()
        .map(|(_, d)| d)
        .find(|d| d.name() == Some("Xbox 360 Controller") && (d.input_id().vendor(), d.input_id().product()) == (0x045e, 0x028e))
}

#[tokio::test]
#[ignore = "crea un controller vero nel sistema"]
async fn a_game_sees_the_pad() {
    let pad = VirtualPad::create().expect("pad virtuale");
    let (cmd, crx) = mpsc::unbounded_channel();
    let (input, mut irx) = mpsc::unbounded_channel();
    let (ltx, live) = watch::channel(Live::default());
    let stream = futures::stream::poll_fn(move |cx| irx.poll_recv(cx));
    let no_mouse = Box::new(|| async { Err(io::Error::other("niente mouse in questa prova")) }.boxed());
    let profile = Profile { stick_only: false, ..Default::default() };
    let task = tokio::spawn(engine::run(stream, pad, no_mouse, crx, profile, ltx));

    // udev crea il nodo con un po' di ritardo
    let mut dev = None;
    for _ in 0..50 {
        dev = tokio::task::spawn_blocking(find_pad).await.unwrap();
        if dev.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let mut events = dev.expect("il pad compare nel sistema").into_event_stream().unwrap();

    let mut seen: HashMap<(u16, u16), i32> = HashMap::new();
    let mut slowest = Duration::ZERO;
    // W a fondo, D a metà, F (= A), V (= LT)
    for (index, raw, kind, code, want) in [
        (14u8, 700u16, EventType::ABSOLUTE, ABS_Y, Some(-AXIS_MAX)),
        (14, 0, EventType::ABSOLUTE, ABS_Y, Some(0)),
        (21, 355, EventType::ABSOLUTE, ABS_X, None),
        (27, 500, EventType::KEY, BTN_SOUTH, Some(1)),
        (27, 0, EventType::KEY, BTN_SOUTH, Some(0)),
        (34, 700, EventType::ABSOLUTE, ABS_Z, Some(AXIS_MAX)),
    ] {
        let t = Instant::now();
        input.send(Input::Depth { index, raw }).unwrap();
        loop {
            let ev = tokio::time::timeout(Duration::from_secs(1), events.next_event()).await.expect("evento").unwrap();
            seen.insert((ev.event_type().0, ev.code()), ev.value());
            if ev.event_type() == kind && ev.code() == code {
                slowest = slowest.max(t.elapsed());
                if let Some(v) = want {
                    assert_eq!(ev.value(), v, "tasto {index} a {raw}");
                } else {
                    assert!((AXIS_MAX / 3..2 * AXIS_MAX / 3).contains(&ev.value()), "a metà corsa: {}", ev.value());
                }
                break;
            }
        }
    }
    println!("dal tasto al gioco, caso peggiore: {} µs", slowest.as_micros());
    assert!(live.borrow().ready);
    cmd.send(Command::Stop).unwrap();
    task.await.unwrap().unwrap();
    // allo spegnimento tutto torna a riposo e poi il pad sparisce
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(tokio::task::spawn_blocking(find_pad).await.unwrap().is_none(), "il pad deve sparire");
}
