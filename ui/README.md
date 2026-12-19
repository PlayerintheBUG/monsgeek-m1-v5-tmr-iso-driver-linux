# Nuova interfaccia (ui/)

Configuratore web per la MonsGeek M1 V5 TMR ISO, servito da `m1c-web` su
**http://127.0.0.1:8090** (stesso processo del driver, nessun servizio in più).

```bash
scripts/installa.sh         # installa per l'utente: menu "MonsGeek M1 — Configuratore", comando monsgeek-m1
scripts/installa.sh --disinstalla
scripts/apri-ui.sh          # senza installare: usa il binario della repo e apre una finestra dedicata
```

L'installazione copia driver e interfaccia fuori dalla repo
(`~/.local/lib/monsgeek-m1`, `~/.local/share/monsgeek-m1/ui`), registra il
servizio utente `monsgeek-driver-web` (parte al login, `UI_DIR` punta alla
copia installata) e apre la UI nel browser predefinito. Dopo un aggiornamento
della repo basta rilanciarla.

## Cosa fa (fase 1: solo funzioni verificate)

- **Tastiera 3D sempre visibile**: i keycap scendono con la profondità reale
  (evento `0x1B`), le legende prendono il colore dei LED (anteprima simulata
  dell'effetto), viste a colori per attivazione, modalità e Rapid Trigger.
- **Selezione**: clic, Ctrl+clic, trascinamento ad area, doppio clic (stessa
  modalità), Ctrl+A, Esc. Le modifiche valgono per tutti i tasti selezionati.
- **Ispettore**: profondità live del tasto premuto (o selezionato), grafico
  della corsa degli ultimi 4 s, punto di attivazione/rilascio, zone morte.
- **Prestazioni**: modalità (normale, DKS, Mod-Tap, Toggle, Snap Tap), Rapid
  Trigger, corse e zone morte per tasto (`0x65`/`0xE5`).
- **Tasti**: remap ai tasti HID normali (`0x0A`).
- **Luci**: modalità, luminosità, velocità, colore (`0x07`).
- **Profili**: cambio del profilo attivo (`0x04`).
- **Luci → Colori per tasto**: le 5 immagini utente lette dalla tastiera (`0x8C`) e mostrate col colore vero; pennello, riempimento, gradiente, contagocce (`0x0C`).
- **Impostazioni**: polling rate, debounce, sistema, Fn, anti-pressione, WASD/frecce, RT stab, spegnimento (`0x03`/`0x06`/`0x09`/`0x11`) + diagnostica della mappa tasti.

Tutto passa da una **bozza**: niente viene scritto finché non premi *Applica*
(Ctrl+Invio). Dopo la scrittura la UI **rilegge** i valori dalla tastiera e
segnala quelli che non coincidono. Annulla/ripeti: Ctrl+Z / Ctrl+Shift+Z.

## Struttura

| File | Ruolo |
|---|---|
| `API.md` | contratto WebSocket tra UI e `m1c-web` |
| `PROTOCOLLO.md` | comandi della tastiera usati dalla UI, con lo stato di verifica |
| `js/api.js` | client WebSocket con riconnessione |
| `js/protocol.js` | codifica/decodifica dei comandi (funzioni pure, testate) |
| `js/store.js` | stato, bozza, annulla, applica + rilettura |
| `js/layout.js` | posizioni dei tasti e indici del firmware (dal dump V501) |
| `js/keyboard3d.js` | scena Three.js |
| `js/inspector.js` | pannello del tasto con profondità live |
| `js/panels/*.js` | sezioni (prestazioni, tasti, luci, profili, impostazioni) |
| `vendor/three/` | Three.js r187 (MIT), in locale: la UI funziona offline |

## Sicurezza

Il backend non conosce i comandi: applica la stessa denylist/whitelist dei
servizi gRPC (`traffic::write_verdict`) anche alle query, e logga tutto in
`~/.cache/only-dich/web-traffic.jsonl`. Una funzione della UI che usa un
opcode non verificato riceve un errore `blocked`, mai un invio alla cieca.

## Test

```bash
cd ui && node --test tests/        # protocol.js
cargo test -p m1c-web              # backend (non tocca la tastiera)
```

## Da verificare / fase 2

- Unità della profondità live: assunta uguale alla precisione della corsa
  (0.005 mm sulla nostra unità). Va confermata premendo a fondo un tasto (~4 mm).
- Indice del tasto Fn (65): da confermare con *Impostazioni → Diagnostica*.
- Lettura del keymap (`0x8A`), macro, livello Fn,
  modalità gamepad: non verificati, mostrati come "In arrivo".
