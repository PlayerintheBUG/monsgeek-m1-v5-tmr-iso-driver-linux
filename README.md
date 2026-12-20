# monsgeek-driver

**Linux driver and configurator for the MonsGeek M1 V5 TMR keyboard**
(TMR/Hall-effect magnetic switches, USB `38ee:0040`, firmware V501).

- A **new local web configurator** (`http://127.0.0.1:8090`) with a live 3D
  keyboard: per-key travel and Rapid Trigger, key modes, remapping, Fn layer,
  macros, lighting, profiles and guided travel calibration.
- A **driver** (`m1c-web`, Rust) that talks to the keyboard over hidraw and
  checks every write before it reaches the firmware.
- It can also run the **official MonsGeek web configurator offline** on Linux,
  with no Windows helper and no vendor driver.

Independent, experimental project, **not affiliated with or endorsed by
MonsGeek/Akko**. Use it at your own risk (see [Keyboard safety](#keyboard-safety)).

## Screenshots

| | |
|---|---|
| ![Performance: per-key travel, Rapid Trigger and dead zones](docs/screenshots/performance.png) | ![Keys: remap, Fn layer, media, mouse, combos, macros](docs/screenshots/keys.png) |
| **Performance** — per-key actuation, Rapid Trigger, dead zones, key modes, live depth | **Keys** — remap on the base layer, the Fn layer or DKS/Mod-Tap steps |
| ![Macros: list, editor and recorder](docs/screenshots/macros.png) | ![Lighting: effects, per-key colors and reactive modes](docs/screenshots/lighting.png) |
| **Macros** — 50 macros, recorder with timings, assign to keys | **Lighting** — effects, per-key user pictures, music and screen-color modes |
| ![Profiles: switch, export, import, copy](docs/screenshots/profiles.png) | ![Calibration: guided travel calibration](docs/screenshots/calibration.png) |
| **Profiles** — 4 on-board profiles, export/import to a local file, copy | **Calibration** — guided rest/full-press calibration with per-key progress |

## Features

**Performance and keys**
- Per-key actuation point, Rapid Trigger press/release sensitivity, top and
  bottom dead zones, read back from the keyboard after every Apply.
- Key modes: Normal, DKS, Mod-Tap, Toggle (hold/tap), Snap Tap.
- Live key depth on the 3D model and in a per-key travel graph.

**Remapping**
- Any key on the base layer, on the **Fn layer** (Windows or Mac table) or on
  the **DKS / Mod-Tap / Toggle steps**.
- Keyboard keys, media keys, mouse buttons/wheel/movement, system functions
  (profile switch, sleep, lock screen…), **combos of up to 3 keys**, macros
  (repeat / start-stop / while held), or disable.

**Macros** — the 50 on-board macros: recorder from the browser with timings,
editable delays and repeat count, space indicator (256 bytes per macro).

**Lighting** — all on-board effects, speed, brightness and colors, 5 per-key
user pictures with a brush editor, and two **reactive modes computed by the
driver**: music (audio spectrum from PulseAudio/PipeWire) and screen color
(PipeWire ScreenCast portal). They keep running when the browser is closed.

**Profiles** — 4 on-board profiles, export/import of the active profile to a
local JSON file (travel, modes, lighting, keymap with steps, used macros), copy
to another profile. No cloud.

**Calibration** — guided travel calibration (rest, then full press of every key)
run by the driver in a safe order, with a mandatory backup of the readable
values first. Details: [`ui/CALIBRAZIONE-E-SWITCH.md`](ui/CALIBRAZIONE-E-SWITCH.md).

**Everything else** — draft model with undo/redo (nothing is written until
*Apply*), polling rate, sleep timer and keyboard options, Italian and English UI,
automatic reconnection when the keyboard is unplugged and plugged back in.

## Requirements

- Linux with hidraw access to the device (udev rule for `38ee:0040`, or the
  `input` group)
- Stable Rust, `protoc`, and the development packages for `libudev`/`hidapi`
- For the reactive lighting modes (on by default, Cargo features `music` and
  `screen`): `libpulse`, `libpipewire-0.3` and `clang`. Build with
  `--no-default-features` to leave them out.

## Install (per user, no root)

```bash
git clone https://github.com/PlayerintheBUG/monsgeek-m1-v5-tmr-iso-driver-linux.git
cd monsgeek-m1-v5-tmr-iso-driver-linux
scripts/installa.sh
```

This builds the driver, installs it under `~/.local`, adds the
**"MonsGeek M1 — Configuratore"** entry to the application menu and the
`monsgeek-m1` command, and enables the user service `monsgeek-driver-web`
(starts at login). Run it again after a `git pull`. To remove everything:
`scripts/installa.sh --disinstalla`.

Development:

```bash
cargo build --release
cargo test --workspace            # Rust tests, never touch the keyboard
node --test ui/tests/             # UI tests (protocol encoders, draft/apply logic)
```

## How it works

```
new UI (8090, HTTP + WebSocket) ─┐
official web app (8088) ─gRPC-Web┤─► m1c-web ── whitelist + validation + log
                                 │      │
                                 │      ├─ reactive lighting (music / screen)
                                 │      └─ calibration sequence
                                 ▼
                           m1c-transport ──► hidraw ──► keyboard
```

| Path | Role |
|---|---|
| `ui/` | New configurator: plain ES modules, no build step |
| `crates/m1c-web` | Driver: serves the UI, WebSocket API, gRPC-Web for the official app, write filter |
| `crates/m1c-transport` | HID library: discovery, transports, vendor protocol, depth stream |

Protocol notes verified on firmware V501 (keymap, Fn layer, macros, lighting,
calibration) are in [`ui/PROTOCOLLO.md`](ui/PROTOCOLLO.md); the architecture is
in [`ARCHITETTURA.md`](ARCHITETTURA.md). Firmware and recovery documentation:
[monsgeek-m1v5-recovery](https://github.com/PlayerintheBUG/monsgeek-m1v5-recovery).
These documents are in Italian.

### Official web app (optional)

`m1c-web` also answers on the ports the official MonsGeek web app expects
(`3814` driver, `6015` IoT handshake, `3838` HID). Save your own copy of the
web app (it is not included), point `WEBAPP_DIR` at it and run
`scripts/avvia-web.sh`; or open `https://app.monsgeek.com` while the driver is
running. Extra origins: `M1C_WEB_EXTRA_ORIGINS`.

## Keyboard safety

Some writes end up in the keyboard's flash, and the V501 firmware does not
check most of its inputs. So every write goes through a filter in the driver:

- **Opcode whitelist**: only commands verified on V501 pass; everything else is
  refused and logged. Reset/bootloader entry (`0x7F`), flash erase (`0xAC`) and
  the raw calibration commands (`0x1C`/`0x1E`) are always blocked.
- **Range checks** where the firmware has none: per-key settings, keymap and Fn
  layer indices, macro index (a high index would overwrite the calibration),
  user-picture and lighting-stream pages.
- **Calibration** is only run by the driver, in the safe order: a stop without
  its start would make the firmware save zeros. Each command is bound to the
  current USB connection, and unplugging cancels the sequence.
- **Read-back**: after Apply the UI reads the tables back; anything that does
  not match stays in the draft.
- **Network**: loopback only, with an Origin allowlist (403 otherwise) and a
  loopback Host check (DNS-rebinding defense).
- **Log**: every write is recorded in `~/.cache/only-dich/web-traffic.jsonl`
  (it contains your configuration: do not share it).

Never flash another unit's bootloader or calibration. Keep a flash dump before
experimenting: tools and procedures are in the recovery repository.

Environment variables (controlled tests only): `M1C_WEB_UNSAFE=1` disables the
filter, `M1C_WEB_ALLOW_EXTRA="0x03,…"` allows extra opcodes, `M1C_UI_PORT`
changes the UI port, `M1C_WEB_TRAFFIC_LOG` changes the log path.

## Known limits

- One program at a time on the vendor hidraw interface.
- Tested only on the M1 V5 TMR ISO with firmware V501.
- Not yet supported: switch type selection, gamepad mode, firmware updates
  (deliberately blocked).

## License and credits

**GPL-3.0** — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

`crates/m1c-transport` and the reactive lighting module are adapted from
[monsgeek-akko-linux](https://github.com/echtzeit-solutions/monsgeek-akko-linux)
(GPL-3.0). The official web app, firmware and flash dumps are **not included**.
The `.proto` files only describe the wire format the official web app expects,
for interoperability.
