# Configurator (ui/)

Web configurator for the MonsGeek M1 V5 TMR ISO, served by `m1c-web` on
**http://127.0.0.1:8090** (same process as the driver, no extra service).

```bash
scripts/install.sh              # per-user install: menu entry "MonsGeek M1 Configurator", command monsgeek-m1
scripts/install.sh --uninstall
scripts/open-ui.sh              # without installing: opens a dedicated window on the running driver
```

The installer copies the driver and the UI out of the repository
(`~/.local/lib/monsgeek-m1`, `~/.local/share/monsgeek-m1/ui`) and registers the
user service `monsgeek-driver-web` (starts at login, `UI_DIR` points to the
installed copy). After updating the repository just run it again.

## What it does

- **Always-visible 3D keyboard**: keycaps move with the real key depth (event
  `0x1B`), legends take the LED color (simulated effect preview), color views for
  actuation, mode and Rapid Trigger, with a legend.
- **Selection**: click, Ctrl+click, box select, double click (same mode),
  Ctrl+A, Esc. Changes apply to every selected key.
- **Inspector**: live depth of the pressed (or selected) key, travel graph of
  the last 4 s, actuation/release points, dead zones.
- **Performance**: key modes (Normal, DKS, Mod-Tap, Toggle, Snap Tap), Rapid
  Trigger, per-key travel and dead zones (`0x65`/`0xE5`).
- **Keys**: remap on the base layer, the Fn layer (`0x10`/`0x90`) or the
  DKS/Mod-Tap/Toggle steps (keymap layers 1–3, `0x0A`/`0x8A`): keys, media,
  mouse, system functions, combos of up to 3 keys, macros, disable.
- **Macros**: the 50 on-board macros (`0x0B`/`0x8B`), recorder and editor.
- **Lighting**: mode, brightness, speed, color (`0x07`); 5 per-key user pictures
  (`0x8C`/`0x0C`) with brush, fill, gradient, eyedropper; reactive music and
  screen-color modes run by the driver (`0x0D`/`0x0E`).
- **Profiles**: switch the active profile (`0x04`), export/import to a local
  file, copy to another profile.
- **Settings**: polling rate, debounce, OS, Fn, anti-mistouch, WASD/arrows, RT
  stability, sleep (`0x03`/`0x06`/`0x09`/`0x11`) + key map diagnostics.
- **Calibration**: guided travel calibration run by the driver
  (see [`CALIBRAZIONE-E-SWITCH.md`](CALIBRAZIONE-E-SWITCH.md)).

Everything goes through a **draft**: nothing is written until you press *Apply*
(Ctrl+Enter). After writing, the UI **reads the values back** from the keyboard
and keeps in the draft whatever does not match. Undo/redo: Ctrl+Z / Ctrl+Shift+Z.

## Structure

| File | Role |
|---|---|
| `API.md` | WebSocket contract between the UI and `m1c-web` (Italian) |
| `PROTOCOLLO.md` | keyboard commands used by the UI, with verification status (Italian) |
| `js/api.js` | WebSocket client with reconnection |
| `js/protocol.js` | command encoders/decoders (pure, tested functions) |
| `js/store.js` | state, draft, undo, apply + read-back |
| `js/layout.js` | key positions and firmware indices (from the V501 dump) |
| `js/keyboard3d.js` | Three.js scene |
| `js/inspector.js` | key panel with live depth |
| `js/panels/*.js` | tabs (keys, macros, performance, lighting, profiles, settings, calibration) |
| `vendor/three/` | Three.js r187 (MIT), bundled locally: the UI works offline |

## Safety

The backend does not trust the UI: it applies the same denylist/whitelist and
range checks as the gRPC services (`traffic::write_verdict`) to every frame, and
logs everything to `~/.cache/only-dich/web-traffic.jsonl`. A UI feature that
uses an unverified opcode gets a `blocked` error, never a blind send.

## Tests

```bash
node --test ui/tests/          # protocol.js and store.js
cargo test -p m1c-web          # backend (never touches the keyboard)
```
