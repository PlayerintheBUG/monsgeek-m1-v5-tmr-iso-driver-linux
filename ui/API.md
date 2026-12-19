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

- Profondità: `depth_raw` u16 dall'evento `VendorEvent::KeyDepth`
  (unità 0.01 mm sul V501). Per ogni tasto si manda solo l'ultimo valore della
  finestra di 16 ms (coalescenza), così il browser riceve al massimo ~60
  messaggi/s anche con il firmware a 1 kHz.

## Note di sicurezza

- Il backend non conosce nessun comando oltre a quelli che `write_verdict`
  ammette: aggiungere una funzione nuova alla UI che usa un opcode non
  verificato produce un errore `blocked` (e un record nel log), mai un invio
  alla cieca.
- La conferma reale di una scrittura è la **rilettura** (es. `0xE5` dopo
  `0x65`), non l'eco: la UI rilegge dopo ogni "Applica".
