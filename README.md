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
| ![Controller: the keys as a virtual Xbox pad with an analog stick](docs/screenshots/controller.png) | ![Controller: stick dead zone, curve and live plot](docs/screenshots/controller-stick.png) |
| **Controller** — the magnetic keys as a virtual Xbox pad: click a control, press a key | **Analog stick** — dead zone, max travel, curve and smoothing with a live plot |
| ![Macros: list, editor and recorder](docs/screenshots/macros.png) | ![Lighting: effects, per-key colors and reactive modes](docs/screenshots/lighting.png) |
| **Macros** — 50 macros, recorder with timings, assign to keys | **Lighting** — effects, per-key user pictures, music and screen-color modes |
| ![Keycaps: custom pictures and colors on the 3D model](docs/screenshots/keycaps.png) | ![Keycaps: one picture across the whole board](docs/screenshots/keycaps-board.png) |
| **Keycaps** — preview custom prints: one picture per key, over a group or over the whole board | **3D model** — built from the real keyboard: case, sculpted rows, knob, light through the gaps |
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

**Controller** — the magnetic keys become a virtual **Xbox 360 controller**
(uinput) with a truly analog left stick: how far you press WASD is how far the
stick moves. Buttons, analog triggers, d-pad and 4 paddles on any key, dead zone,
curve and smoothing with a live plot, several profiles. The assigned keys **stop
typing while the controller is on** (a RAM-only change, nothing is written to
flash); every other key keeps working. Optionally the mouse drives the right
stick, and the physical Esc key always releases it. It runs in the driver, so it
keeps working with the browser closed; **holding Esc for 2 seconds turns it off**
from any screen, and the keys type normally while the screen is locked.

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
- For the controller: write access to `/dev/uinput` and, for the mouse, read
  access to `/dev/input` (usually the `input` group)

## Install (per user, no root)

```bash
git clone https://github.com/PlayerintheBUG/monsgeek-m1-v5-tmr-iso-driver-linux.git
cd monsgeek-m1-v5-tmr-iso-driver-linux
scripts/install.sh
```

This builds the driver, installs it under `~/.local`, adds the
**"MonsGeek M1 Configurator"** entry to the application menu and the
`monsgeek-m1` command, and enables the user service `monsgeek-driver-web`
(starts at login). Run it again after a `git pull`. To remove everything:
`scripts/install.sh --uninstall`.

Development:

```bash
cargo build --release
cargo test --workspace            # Rust tests, never touch the keyboard
node --test ui/tests/             # UI tests (protocol encoders, draft/apply logic)
```

## How it works

Everything runs in **one local process, `m1c-web`**, started by the user service
`monsgeek-driver-web`. The browser never touches the keyboard directly: it talks
to `m1c-web` over loopback, and `m1c-web` turns each request into a 64-byte HID
feature report on the keyboard's vendor interface.

```
  New configurator                      Official web app (optional)
  127.0.0.1:8090 in the browser         offline copy on 8088, or app.monsgeek.com
            │ HTTP + WebSocket                    │ gRPC-Web (3814 · 6015 · 3838)
            ▼                                     ▼
  ── m1c-web: one process, loopback only ────────────────────────────────────
     UI server + WebSocket API                gRPC-Web services
     reactive lighting · calibration ·        (3838 HID pass-through opens
     virtual controller ──► uinput             its own hidraw handle)
            ▼                                     │
     write filter: whitelist · range checks · denylist · log
            │                                     │
            ▼                                     │
     device owner: one thread, serialises         │
     commands, hotplug, live key depth            │
  ──────────┼─────────────────────────────────────┼──────────────────────────
            ▼                                     ▼
     m1c-transport ──► hidraw (vendor interface, 64-byte feature reports) ──► keyboard
```

1. **New configurator (8090).** `m1c-web` serves the files in `ui/` and a
   WebSocket. The page keeps every change in a **draft**; *Apply* turns the
   draft into protocol frames (`ui/js/protocol.js`), sends them one by one and
   then **reads the tables back** to confirm what the keyboard stored.
2. **Write filter.** Every frame from any client goes through
   `traffic::write_verdict`: only opcodes verified on V501 pass, with range
   checks where the firmware has none; dangerous commands are always refused.
   Every write is logged.
3. **Device owner.** A single thread owns the keyboard connection: it
   serialises all commands (so a query and its answer are never interleaved
   with another client's), handles unplug/replug, and forwards the live
   key-depth events to the UI.
4. **Long-running jobs live in the driver**, not in the browser, so they keep
   going when the page is closed: the reactive lighting stream (music
   spectrum `0x0D`, screen color `0x0E`, ~30 frames/s), the calibration
   sequence (`0x1C`/`0x1E`, always in the safe order) and the virtual
   controller, which reads the key-depth events straight from the reader thread.
5. **Official web app (optional).** The same process answers on the ports the
   official app expects. Port 3814 goes through the device owner, 6015
   is only a handshake; the HID pass-through on 3838 (the app's main path)
   opens its own hidraw handle, behind the same write filter. Use one
   configurator at a time.

| Path | Role |
|---|---|
| `ui/` | New configurator: plain ES modules, no build step |
| `tools/model/` | Blender scripts that generate the 3D keyboard and the controller picture (`ui/assets/`); only needed to change them |
| `crates/m1c-web` | The driver process: UI server, WebSocket API, gRPC-Web services, write filter, device owner, reactive lighting, calibration, key muting for the controller |
| `crates/m1c-controller` | The virtual controller: profiles, stick/trigger math, mouse, engine, uinput pad |
| `crates/m1c-transport` | HID library: discovery, transports, vendor protocol, checksums, depth stream |

Protocol notes verified on firmware V501 (keymap, Fn layer, macros, lighting,
calibration) are in [`ui/PROTOCOLLO.md`](ui/PROTOCOLLO.md); the architecture is
in [`ARCHITETTURA.md`](ARCHITETTURA.md). Firmware and recovery documentation:
[monsgeek-m1v5-recovery](https://github.com/PlayerintheBUG/monsgeek-m1v5-recovery).
These documents are in Italian.

### Official web app (optional)

`m1c-web` also answers on the ports the official MonsGeek web app expects
(`3814` driver, `6015` IoT handshake, `3838` HID). Save your own copy of the
web app (it is not included), point `WEBAPP_DIR` at it and run
`scripts/start-web.sh`; or open `https://app.monsgeek.com` while the driver is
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
- **Muted keys** (controller): saving any key makes the firmware write the whole
  keymap table, muted entries included. So while keys are muted the driver
  refuses every keymap write; *Apply* restores them first. They are also restored
  when the driver stops, and at the next start after a crash. If a key ever
  stays mute, change the brightness with Fn+↑/↓: the keyboard reloads its keymap.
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
- Not yet supported: switch type selection, firmware updates (deliberately
  blocked).
- Anti-cheat software may flag a virtual controller: check the rules of the
  online games you play.

## License and credits

**GPL-3.0** — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

`crates/m1c-controller` comes from onlydich, by the same author.
`crates/m1c-transport` and the reactive lighting module are adapted from
[monsgeek-akko-linux](https://github.com/echtzeit-solutions/monsgeek-akko-linux)
(GPL-3.0). The official web app, firmware and flash dumps are **not included**.
The `.proto` files only describe the wire format the official web app expects,
for interoperability.
