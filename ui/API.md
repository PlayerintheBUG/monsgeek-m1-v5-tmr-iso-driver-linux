# API della nuova UI (`m1c-web` → `ui/`)

Canale unico tra la nuova interfaccia (`ui/`, servita da `m1c-web`) e la
tastiera. Volutamente **sottile**: il backend non conosce la semantica dei
comandi, la codifica sta in `ui/js/protocol.js`. Il backend applica però le
stesse protezioni dei servizi gRPC (denylist + whitelist + validazione `0x65`
in `traffic::write_verdict`) e logga tutto in `web-traffic.jsonl`.

## Server

- `http://127.0.0.1:8090/` — file statici della UI (cartella `UI_DIR`, default
  `<repo>/ui`; nessun listing di directory, nessun path fuori da `UI_DIR`).
- `ws://127.0.0.1:8090/ws` — WebSocket, messaggi di testo JSON.
- Stesse difese di `main.rs`: `Host` deve essere loopback (`127.0.0.1`,
  `localhost`, `[::1]`) con porta `8090`; `Origin`, se presente, deve essere
  `http://127.0.0.1:8090` o `http://localhost:8090` (+ `M1C_WEB_EXTRA_ORIGINS`),
  altrimenti 403 (anche sull'upgrade WebSocket).

## Messaggi client → server

Ogni richiesta ha un `id` (numero intero scelto dal client) ripetuto nella
risposta.

```jsonc
// Query: invia il frame e legge la risposta (send + read atomici, nessun altro
// comando può infilarsi in mezzo). Solo opcode di lettura in QUERY_SEEN.
{"id": 1, "op": "query", "frame": [229, 0, 1, 0], "checksum": "bit7"}
// → {"id": 1, "ok": true, "data": [ ...64 byte... ]}

// Set: invia il frame (scrittura). Passa da write_verdict: se negato →
// {"id": 2, "ok": false, "error": "...", "blocked": true}
{"id": 2, "op": "set", "frame": [101, 0, 0, 14, 1, 0, 0, 200, 0], "checksum": "bit7"}
// → {"id": 2, "ok": true}

// Stato corrente (dispositivo connesso o no).
{"id": 3, "op": "status"}
// → {"id": 3, "ok": true, "connected": true, "device_id": 4211, "vid": 14574, "pid": 64, "path": "..."}

// Attiva/disattiva l'inoltro degli eventi di profondità a QUESTO client.
// (L'attivazione del report sulla tastiera, SET 0x1B, la fa il client con un
// normale "set": il backend inoltra solo gli eventi.)
{"id": 4, "op": "depth_stream", "on": true}
// → {"id": 4, "ok": true}
```

- `frame`: byte del comando **senza** report id e **senza** checksum; il
  primo byte è l'opcode. Lunghezza 1..=64.
- `checksum`: `"bit7"` (byte[7] = 255 − (somma byte[0..7]) & 0xFF),
  `"bit8"` (byte[8], usato da `0x07`/`0x08`), `"none"`. Lo applica il
  transport (`ChecksumType`).
- Il backend verifica il frame con `write_verdict` **sia per `set` sia per
  `query`** (una query con opcode fuori `QUERY_SEEN` è rifiutata come
  `blocked`). `M1C_WEB_UNSAFE` / `M1C_WEB_ALLOW_EXTRA` valgono come per gRPC.

## Messaggi server → client (non richiesti)

```jsonc
{"ev": "device", "connected": true, "device_id": 4211}   // a ogni connessione/disconnessione e all'apertura del WS
{"ev": "depth", "keys": [[14, 67], [15, 0]]}            // [indice tasto, profondità grezza], raggruppati ogni ~16 ms
```

- Lo stream di profondità della tastiera (`0x1B`) resta acceso finché serve a
  qualcuno (una scheda della UI, il controller): lo conta il driver, che lo
  riaccende anche dopo un ricollegamento. Un `0x1B 0` mandato da un client
  mentre serve ad altri non ha effetto.
- Profondità: `depth_raw` u16 dall'evento `VendorEvent::KeyDepth`
  (unità 0.01 mm sul V501). Per ogni tasto si manda solo l'ultimo valore della
  finestra di 16 ms (coalescenza), così il browser riceve al massimo ~60
  messaggi/s anche con il firmware a 1 kHz.

## Controller virtuale

Il motore vive nel driver (`crates/m1c-controller`): resta acceso anche senza
client. La configurazione sta in `~/.config/monsgeek-m1/controller.toml`; un file
che non si legge non viene sovrascritto, resta come `controller.toml.bak`.

```jsonc
{"id": 10, "op": "controller_get"}
// → {"id": 10, "ok": true, "config": {...}, "rev": 3, "state": {...}}

// Sostituisce tutta la configurazione: il driver la normalizza, la salva, la
// applica subito e la restituisce. I campi mancanti prendono il valore predefinito.
{"id": 11, "op": "controller_set", "config": {...}}
// → {"id": 11, "ok": true, "config": {...}, "rev": 4}

{"id": 12, "op": "controller_power", "on": true}     // crea o toglie il pad virtuale
{"id": 13, "op": "controller_mouse", "on": true}     // cattura o libera il mouse
// → {"id": 13, "ok": true, "state": {...}}

// false: rimette a posto i tasti silenziati e sblocca il keymap (per al massimo
// 20 s); true: li silenzia di nuovo. La UI lo usa attorno a ogni rimappatura.
{"id": 14, "op": "controller_silence", "on": false}

{"id": 15, "op": "controller_stream", "on": true}    // eventi `controller` a QUESTO client
{"ev": "controller", "rev": 4, "on": true, "status": "active", "error": null,
 "stick": [0.71, -0.71], "raw": [1, -1], "right": [0, 0], "lt": 0, "rt": 0,
 "buttons": ["A"], "dpad": [0, 0], "mouse": "off", "silenced": 4, "rate": 812}
```

- `config`: `{version, active, profiles: [...]}`; i campi di un profilo sono in
  `m1c-controller/src/profile.rs`. I tasti sono indici del firmware (`layout.js`).
- `status`: `off`, `waiting` (acceso, tastiera non pronta), `active`, `error`.
- `mouse`: `off`, `captured`, `released` (da Esc o perché manca la tastiera), `error`.
- `rev` cambia a ogni modifica della configurazione: se è più nuova di quella
  che ha, un client la rilegge.
- Eventi solo quando qualcosa cambia, al massimo ogni ~33 ms.
- Con dei tasti silenziati ogni `0x0A` di un client è `blocked`.
- Il controller si spegne anche tenendo premuto Esc per 2 secondi: arriva un
  evento con `on: false`.
- `calibration_start` spegne il controller; `controller_power` è rifiutato
  durante la calibrazione.

## Note di sicurezza

- Il backend non conosce nessun comando oltre a quelli che `write_verdict`
  ammette: aggiungere una funzione nuova alla UI che usa un opcode non
  verificato produce un errore `blocked` (e un record nel log), mai un invio
  alla cieca.
- La conferma reale di una scrittura è la **rilettura** (es. `0xE5` dopo
  `0x65`), non l'eco: la UI rilegge dopo ogni "Applica".
