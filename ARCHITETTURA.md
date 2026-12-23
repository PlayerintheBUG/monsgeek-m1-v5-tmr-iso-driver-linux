# Architettura di monsgeek-driver

Come funziona il driver: libreria HID (`m1c-transport`) e driver web per la
webapp ufficiale (`m1c-web`). Aggiornato al 2026-12-05.

---

## 1. Panoramica

```
Tastiera MonsGeek M1 V5 TMR (38ee:0040, firmware V501)
│
│  interfaccia HID vendor (feature report 64 B, EP0)
▼
m1c-transport   discovery hidapi + transport + parser eventi + protocollo vendor
│                └─ libreria: usata da m1c-web e da only-dich (come dipendenza)
│
m1c-web         driver gRPC-Web
│  webapp ufficiale dumpata (offline, 127.0.0.1:8088)
│     → richieste gRPC-Web su 3814/6015/3838
│     → tradotte in feature report HID verso la tastiera (whitelist + eco-verify)
```

## 2. m1c-transport (libreria)

- **`discovery.rs`** — enumera le interfacce hidapi; filtra con `device_registry`
  (VID `0x38ee`, PID `0x0040` per la wired; whitelist per dongle/BT). Apre
  l'interfaccia *vendor* (usage page vendor, usage 0x02), che è quella che
  accetta i feature report di configurazione. `open_preferred()` sceglie la
  wired se presente; il monitoraggio hot-plug è un TODO (la discovery è
  ri-invocata dai chiamanti).
- **`hid_wired.rs` / `hid_dongle.rs` / `hid_bluetooth.rs`** — tre transport che
  implementano il trait `Transport` (`send_report`, `read_event`, …). La wired
  usa feature report a 64 B senza report ID; i get_feature_report più corti
  della struttura attesa sono trattati come errore, non come dati.
- **`flow_control.rs`** — `FlowControlTransport`: wrapper con query/ack
  (`send_with_delay`), propaga gli errori d'invio invece di mascherarli in
  Timeout. Usato da `m1c-web`.
- **`event_parser.rs`** — traduce i report grezzi in `VendorEvent`
  (`Event::Depth { slot, depth }`, `Event::KeyCode`, …). Un solo receiver
  broadcast persistente per sottoscrizione.
- **`protocol.rs`, `command.rs`, `device_registry.rs`, `sync_adapter.rs`** —
  costanti, builder e parser del protocollo vendor ricostruiti dal
  reverse-engineering (vedi `docs/08-usb-protocol.md` della repo
  `monsgeek-m1v5-docs`). Cablati ed usati: `HidCommand`/`HidResponse` (via
  flow_control) e `SetMagnetismReport`. Il resto (LED, dongle, debounce…) è API
  di riferimento per il futuro tool di configurazione: prima di usare un
  comando non verificato, provarlo in sola lettura (la tabella opcode completa
  non è mappata).

Lo stream profondità: la tastiera invia a raffica report con slot+profondità
per ogni tasto premuto anche parzialmente (0–~4 mm, change-only ~1 kHz per
tasto in movimento). Il driver non tocca il keymap: il firmware continua a
mandare i suoi key event normali e noi leggiamo *anche* la profondità.

## 3. m1c-web — driver gRPC-Web per la webapp ufficiale

Obiettivo: far funzionare **offline** la webapp ufficiale MonsGeek (dumpata,
in una cartella locale configurabile con `WEBAPP_DIR`, servita su
`http://127.0.0.1:8088`) senza driver vendor né Windows.

- **Porte**: `8088` webapp statica, `3814` gRPC-Web svc principale, `6015`
  IoT manager svc (ack, nessuna persistenza: il DB di quella porta non è fonte
  di verità), `3838` misc.
- **Traduzione**: le richieste gRPC-Web della webapp vengono decodificate
  (`traffic.rs` logga ogni pacchetto in `~/.cache/only-dich/web-traffic.jsonl`)
  e i SET tradotti in feature report HID verso la tastiera, **solo se l'opcode
  è nella whitelist** (`write_verdict`): `0x65` profondità per-tasto, `0x1B`
  marker, `0x0A` keymap, `0x04` profilo, `0x07/0x08` LED param,
  `0x0B–0x0F` lighting, più le query a sola lettura. Tutto il resto → errore
  alla webapp + record `blocked` nel log (un opcode nuovo si cattura invece di
  arrivare al firmware a cieco; `M1C_WEB_ALLOW_EXTRA` ammette extra per test
  controllati). Gli opcode ammessi sono verificati sul V501 (handler
  disassemblati: nessun percorso verso calibrazione/IAP/mailbox). Non sono
  "solo RAM": con byte *commit* ≠ 0 il firmware segna la config da salvare e
  il task di salvataggio (`0x08007254` → `0x0800FF54`) riscrive il blocco
  parametri in flash. `0x65` è inoltre validato (`validate_multi_magnetism`,
  vedi `docs/08` §8.4 del repo di documentazione).
- **Eco-verify differenziata**: dopo ogni SET si rilegge l'eco (stesso report
  id, stesso lock del send). Per il per-tasto `0x65` flag=0 il mismatch è
  errore gRPC; per pagine, `0x0A` e `0x1B` è solo record `verify` soft.
  ⚠ L'eco è il buffer di staging EP0, non un ack applicativo: prova il
  trasporto USB, non che il firmware abbia applicato il comando (un frame con
  checksum errato verrebbe comunque "ecoato"). Verifica reale = rilettura.
- **Host check**: `main.rs` risponde 403 se `Host` non è
  `127.0.0.1|localhost|[::1]` con porta 3814/6015/3838/8088 (DNS rebinding:
  `tonic_web` considera lecito Origin == Host).
- **Rate-limit** input per (path, tipo report) e finestra 1 s: gli heartbeat
  `05 0f` collassano senza ingoiare i report live.
- `keyboard_alive` riusa l'`HidApi` del refresh dei device (nessun handle
  extra) per controllare la presenza della tastiera.
- Origin ammessi: `127.0.0.1:8088`, `localhost:8088` e `https://app.monsgeek.com` (+ `M1C_WEB_EXTRA_ORIGINS`); le altre ricevono 403. Va imposto nel guard di `main.rs`, perché `tonic_web::enable` riflette qualunque origine con credenziali.
- **Discovery**: la tastiera può essere staccata/riattaccata; il driver la
  riprende da sola.

## 3b. Nuova interfaccia (`ui/`, porta 8090)

Dal 2026-12-19 `m1c-web` serve anche una UI propria (sostituisce la webapp
ufficiale, che resta nella sua cartella locale (`WEBAPP_DIR`) con il suo
servizio disattivato): file statici da `ui/` e un WebSocket JSON `/ws`
(contratto in `ui/API.md`). Il backend è volutamente sottile:

- `query` → `OwnerCmd::Transact` (send + attesa 20 ms + read nello stesso turno
  della mailbox: a +0 ms il firmware restituisce ancora il buffer precedente);
- `set` → `send_report`; entrambi passano da `traffic::write_verdict`;
- eventi `device` e `depth` (KeyDepth dal transport, coalescati ogni 16 ms);
  quando l'ultimo client chiude, il backend spegne il report (`0x1B 0`).
- stesse difese Host/Origin dei servizi gRPC, `Cache-Control: no-cache`.

La codifica dei comandi sta in `ui/js/protocol.js` (vedi `ui/PROTOCOLLO.md`).

## 3c. m1c-controller — controller virtuale

Porta nel driver il motore di onlydich (stesso autore): la corsa dei tasti
magnetici diventa lo stick analogico di un controller "Xbox 360" virtuale.

```
thread che legge la tastiera ──► broadcast degli eventi ─┬─► owner ──► UI (~60/s)
                                                         ├─► silence.rs (tasti a riposo, ricariche)
                                                         └─► motore (thread suo) ──► uinput ──► giochi
                                          mouse catturato ───────┘
```

- **Eventi diretti**: il motore si iscrive agli eventi del transport
  (`DeviceOwner::eventi_vendor`), senza passare dalla mailbox dell'owner, che
  aggiungerebbe fino a 5 ms (20 durante una query). I comandi alla tastiera
  restano solo dell'owner.
- **Guidato dagli eventi**: nessun ciclo a tempo quando è tutto fermo; un ritmo
  di 2 ms solo mentre smoothing o mouse si assestano. Lo smoothing è a costante
  di tempo, quindi non dipende da quanti eventi arrivano.
- **Eventi persi**: la tastiera manda solo i cambiamenti; dopo un buco, un
  ricollegamento o un risveglio si rilegge la corsa di tutti i tasti (`0xE5`
  sub `0xFE`, ~85 ms). Allo scollegamento il pad torna subito a riposo.
- **Tasti silenziati** (`m1c-web/src/silence.rs`): i tasti usati dal pad non
  scrivono finché il controller è acceso, senza bloccare la tastiera. È una
  scrittura solo in RAM; regole e rischi del firmware sono in testa al modulo.
- **Vie d'uscita**: Esc tenuto premuto 2 s spegne tutto (letto dal sensore,
  funziona anche a schermo intero o nella schermata di accesso); a schermo
  bloccato (`schermo.rs`, logind) i tasti tornano normali, altrimenti una
  password con W, A, S o D non si potrebbe scrivere.
- **Mouse** (facoltativo): catturato con `EVIOCGRAB`; lo libera l'Esc fisico,
  letto dal sensore, e ogni situazione in cui Esc non funzionerebbe.
- Il pad esiste solo mentre il controller è acceso. SIGTERM lo spegne in ordine.
- **File**: profili in `~/.config/monsgeek-m1/controller.toml` (se non si legge,
  alla prima modifica resta accanto come `.bak`); elenco dei tasti zitti in
  `~/.local/state/monsgeek-m1/silenced.json`, presente solo mentre ce ne sono:
  un driver chiuso male li ripristina al riavvio, tutti se l'elenco è rovinato.

## 4. Limiti noti

- **Conflitto hidraw con la GUI only-dich** (nota Q3): GUI e driver si
  contendono l'hidraw vendor — nessun IPC di condivisione; in pratica si usano
  **uno alla volta** (l'avvio segnala se `m1c-gui` è in esecuzione).
- **Hot-plug**: `discovery.rs` non implementa il monitoraggio udev; i
  chiamanti re-invitano la discovery (il web driver lo fa da solo).
- **Tabella opcode config completa**: non mappata; la whitelist copre la parte
  testata sul V501 (tasti, profondità, luci, profili), non tutto.
- **BLE drain**: nessun fix — la via wired è il target.

## 5. Build e test

```bash
cargo build --workspace
cargo test --workspace       # 168 test (63 transport + 52 controller + 53 web)
scripts/start-web.sh         # avvio web driver + webapp + browser
```

## 6. Sicurezza della tastiera

- Mai flashare bootloader/IAP, mai scrivere la calibrazione, mai usare
  "recalibrate" del driver vendor (regole d'oro in CONTESTO §2).
- `m1c-transport` (come usata da only-dich): sola lettura +
  `SET_MAGNETISM_REPORT`.
- `m1c-web`: solo opcode in whitelist verificata sul V501 (con commit scrive
  in flash la config, mai calibrazione/IAP), log completo in
  `web-traffic.jsonl`.
- Kit di ripristino d'emergenza: tenuto in un archivio privato locale (fuori
  da questa repo) + procedura in `docs/04-rom-dfu-recovery.md` della repo di
  documentazione pubblica `monsgeek-m1v5-docs`.
