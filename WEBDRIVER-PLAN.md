# WEBDRIVER-PLAN — riscrittura del driver web (gRPC-Web) per only-dich

*Stato: proposta v1.0 (2026-12-05) → **IMPLEMENTATO e funzionante end-to-end**:
profili, keymap, profondità per-tasto e luci sul V501 (v. `README.md` § webapp e
`ARCHITETTURA.md` §8). Le note §7.3 qui sotto sono state aggiornate con i valori
reali trovati in implementazione.*

## 1. Obiettivo

Riscrivere il layer che oggi espone la tastiera alla **webapp ufficiale MonsGeek
dumpata e offline** (cartella locale, configurabile con `WEBAPP_DIR`), sostituendo il
driver della repo `monsgeek-akko-linux` (`iot_driver_linux`, ~15.5k righe) con
un'implementazione nuova, affidabile e personalizzata, integrata nell'ecosistema
only-dich (GPL-3.0, riuso di `m1c-transport` già adattato a M1 V5 TMR V501).

## 2. Come parla la webapp (accertato)

La webapp NON usa WebHID: parla **gRPC-Web** verso 3 porte su loopback
implementate dal driver vendor:

| Porta | Servizio (.proto esistenti) | Ruolo |
|---|---|---|
| 3814 | `driver.DriverGrpc` | device list (stream), send/readMsg (feature 64B), DB profili/tasti, getVersion, LED frame, watchVender |
| 6015 | `iot_manager.IotManager` | handshake, versione |
| 3838 | `hid.HidService` | monitoring (stream depth), GetFeatureReport/SendFeatureReport, ListenToReports |

I `.proto` estratti (648 righe totali) in `iot_driver_linux/proto/` sono la
specifica wire-level: si riusano **identici**. La UI hardcode `127.0.0.1:<porta>`
quindi il server può stare in qualunque processo. `serve.py` della portable
risponde agli endpoint cloud con stub neutri → già 100% offline.

## 3. Perché il driver attuale è inaffidabile (diagnosi)

Dal code-review 2025-12-01 (5 critiche confermate, corrette; ~20 minori aperte)
e dall'architettura del codice:

1. **Un solo hidraw condiviso da decine di handler RPC** con lock ad hoc: le
   letture "paged" (DKS, snap, ReadTable, ReadUserpic) si mescolano agli eventi
   del tastierino → risposte scambiate/frame persi. I fix esistenti sono
   cerotti (timeout, 2 tentativi, lunghezza esatta), non una soluzione
   strutturale.
2. **State machine hotplug fragile**: scan/cleanup manuali, path chiave in
   stringhe, `initial_done` flag sparse.
3. **Il DB profili** è intrecciato al resto (combo profilo sovrascritta dai
   frame, fix #2).
4. **Scope enorme** (audio-reactive, screen capture, GIF, BPF, firmware OTA)
   che rende il core difficile da testare.
5. **Conflitto di ownership hidraw** con only-dich: due processi che vogliono
   lo stesso hidraw vendor.

## 4. Architettura proposta: crate `m1c-web` (in only-dich)

```
m1c-web (nuovo crate, bin)
 ├─ owner task singola del transport (m1c-transport)      ◀── strutturale
 │    · mailbox di comandi (send feature / read feature / paged read)
 │    · correlazione richiesta→risposta (cmd byte + lunghezza attesa)
 │    · fan-out eventi via broadcast (depth, vendor)
 ├─ server tonic + tonic-web (gRPC-Web) + CORS, porte 3814/6015/3838
 │    · DriverGrpc / IotManager / HidService — protos riusati identici
 ├─ DB profili: file TOML/JSON per device in ~/.config/only-dich/webdb/
 │    (getItemFromDb/insertDb/deleteItem/getAllKeys/getAllValues)
 ├─ single-instance + takeover: se gira il engine di only-dich GUI,
 │    m1c-web chiede il rilascio (o condivide via IPC, v. Q3)
 └─ systemd user unit opzionale (i vecchi iot-driver.service restano rimossi)
```

**Perché così**: ogni bug delle critiche 1–4 diventa impossibile per costruzione
(solo un luogo legge/scrive l'hidraw; le risposte sono correlate; gli eventi
sono fan-out, non "chi arriva primo vince").

## 5. Cosa riusiamo vs riscriviamo

| Riusiamo così com'è | Riscriviamo |
|---|---|
| `m1c-transport` (discovery 38ee:0040, protocol command+checksum, event parser) — già verificato V501 | layer gRPC-Web: servizi `DriverGrpc`/`IotManager`/`HidService` (tonic + tonic-web + CORS) |
| i 3 file `.proto` (wire-compatible con la webapp) | state machine hotplug (re-gestita da transport + udev-less polling leggero) |
| `webapp-portable` così com'è (serve.py + patch offline) | DB profili (storage semplice, schema derivato dalle chiamate DB reali) |
| conoscenza protocollo da docs/08 (probe liveness, 0x1B, opcode lighting) | correlazione request/response (owner task) |

**Non portiamo (per ora)**: audio-reactive, screen capture, GIF, BPF, OTA.
Restano possibili come moduli futuri; il core resta piccolo e testabile.

## 6. Fasi

| Fase | Contenuto | Criterio di accettazione |
|---|---|---|
| W1 | scheletro m1c-web: owner task + tonic-web su 3 porte, watchDevList + getVersion + handshake | la webapp si connette e vede la tastiera |
| W2 | send/readMsg + correlazione; monitoring depth (HidService) | monitor live della webapp mostra la profondità dei tasti | ✅ 2026-12-10 (logger+denylist; depth: test utente) |
| W3 | DB profili + keymap write/read | cambio actuation point e salvataggio profilo dalla webapp funzionanti e ri-letti correttamente | ✅ 2026-12-11 mattina (§6.3) |
| W4 | RGB (sendLedFrame, light opcodes 0x0B/0x0D/0x0E/0x0F da docs/08) | gestione RGB completa dalla webapp | ✅ 2026-12-11 (§6.5: profili, light effect, luci custom) |
| W5 | systemd user unit + README + test con usb disconnect/reconnect | riconnessione automatica senza riavvio | ✅ 2026-12-11 (§6.6) |

### 6.1 Esito W2 (2026-12-10)

Implementato nel crate `m1c-web`:

- **Logger traffico** (`src/traffic.rs`): ogni I/O della webapp (send/get/
  write/input di HidService, send/read dell'owner per DriverGrpc) finisce su
  JSONL append-only in `~/.cache/only-dich/web-traffic.jsonl`
  (`M1C_WEB_TRAFFIC_LOG` per cambiarlo). Record `correlate`/`driver_correlate`
  accoppiano un `send` col read-back entro 800 ms (frame inviato, prefisso
  uguale, byte di stato). Report di input rate-limitati (1/100 ms, con conteggio
  degli scarti).
- **Denylist catastrofica** (blocco di default, `M1C_WEB_UNSAFE=1` per solo log):
  `0x7F` FACTORY_RESET/BOOT_ENTRY (wipe impostazioni+calibrazione per design),
  `0xAC` FLASH_CHIP_ERASE, `0x1C`/`0x1E` scrittura calibrazione Hall,
  `0xEC` POKE, `0x30`/`0x31` boot OLED, `0x0C`/`0x12` upload screen. I comandi
  bloccati generano errore alla webapp **prima** di toccare l'hidraw e restano
  nel log con `dir=blocked`. SET_KEYMATRIX (`0x0A`) e macro passano: sono le
  scritture ordinarie della webapp, osservate dal logger (punto Q2).
- **Fatti osservati sul V501** (da smoke test gRPC-Web reale):
  - frame SET via feature report: `[0x00, cmd, …, checksum Bit7 @byte7]`
    (255 − somma dei byte 0..6), il comando sta al byte 1;
  - GET via HID GET_REPORT diretto col report id = cmd (es. `[0x8F]`),
    risposta a 64 B `[cmd, …]` — il byte 7 delle risposte incrementa tra le
    chiamate (contatore/sequenza, da mappare in W3);
  - read-back di un SET **non** restituisce l'eco del frame: prefisso uguale 0
    atteso, quindi la verifica W3 sarà per-campo (stato 0xAA / payload),
    non byte-per-byte.

Accettazione residua: sessione utente nella webapp (click su tasti/luci/profili)
con il log attivo → il dump dei record identifica gli opcode reali per W3.

**Sessione utente del 2026-12-10 22:02 (modifica profondità di un tasto,
salvataggio riuscito e verificato dall'utente sul device)**:

- apertura webapp = 14 query GET (0x8F, 0x80, 0xAD, 0xAE, 0x83–0x89, 0x91,
  0x97, 0xE6) tutte con risposta eco/parziale — **nessun opcode nuovo**;
- modifica profondità + salva = **45 frame `SET_MULTI_MAGNETISM 0x65`**
  (sezioni 0x00–0x07, 0x09, 0xFB, 0xFC; paginati: byte3 = indice blocco 0/1/2…,
  payload al byte 8+, **checksum Bit8 al byte 8**) + 3 frame `0x1B`
  SET_MAGNETISM_REPORT (data[2] = 1/0/1: marcatore di entrata/uscita config).
  Nessun SET_KEYMATRIX: la profondità non tocca la keymap (Q2 resta aperta per
  il remap dei tasti — serve una sessione con cambio binding);
- **il firmware ri-echoa ogni SET byte-per-byte** (correlate ep=65: risposta
  identica al frame inviato) — la verifica read-back di W3 può confrontare
  l'eco direttamente; i GET invece rispondono `[0x00, cmd, dati…]` (ep=2);
- **nessun ACK via interrupt** per il burst 0x65 (solo poll liveness
  `05 0f …` ogni 2 s) e **nessuna ri-lettura dopo il salvataggio**: la webapp
  scrive alla cieca, come il vecchio driver. In W3 la nostra verifica dopo un
  burst 0x65 sarà una ri-lettura (0xE5 / 0x1B) e confronto, non ci fidiamo
  del silenzio;
- checksum confermati: Bit7 al byte 7 per i frame semplici, Bit8 al byte 8 per
  i multi-packet 0x65 (coerenti con `ChecksumType` di m1c-transport);
- zero comandi bloccati dalla denylist durante l'uso reale (l'unico `blocked`
  nel log è lo smoke test del 21:56).

**Conferma sperimentale 22:14 (utente: Win sinistro → 1,3 mm, verificata sul
device)** — formato per-tasto ora **certo**:

- scrittura per-tasto: `00 65 <sub> 00 <key> <commit> 00 00 <ck8> <val LE16>…`
  con **Bit8 checksum al byte 8**; osservata coppia: PRESS_TRAVEL (sub 0x00)
  key 0x0b val 260, poi LIFT_TRAVEL (sub 0x01) key 0x0b val 260 con commit=1;
- **lo spazio indici per-tasto = la matrice** (`KEY_NAMES`, col-major):
  0x0b = "Win" = il Win sinistro modificato dall'utente ✓;
- **unità valore = 0,005 mm** (260 = 1,3 mm); i report live su interrupt
  (`05 1b <val LE16> …` su **hidraw7**) esprimono 1,3 mm come 130 (0,01 mm):
  report a 0,01 mm, SET a 0,005 mm;
- architettura a due canali confermata: **hidraw8** = feature reports
  (comandi+risposte, `GET_REPORT` con rid 0 restituisce la risposta corrente in
  cache, aggiornata solo dai comandi accettati); **hidraw7** = interrupt IN
  (heartbeat `05 0f` ~100 ms, live magnetism `05 1b` abilitato da `0x1B 01`);
- **verifica scritture (W3) = eco**: il firmware ri-echoa su feature read ogni
  SET accettato — confronto echo↔frame inviato, niente ri-letture da inventare;
- **aperto (W3.5)**: il firmware ignora le nostre query `0xE5` GET_MULTI_MAGNETISM
  (provati ck7@7 e ck8@8, flag 0/1): la risposta resta l'eco dell'ultimo SET. Da
  risolvere col disassembly dell'handler 0xE5 nel dump V501 o catturando il
  driver Windows. La lettura delle tabelle serve solo per il load dei profili,
  non per la verifica di scrittura.

### 6.2 Esito sessione 22:16–22:22 (Win 2 mm → 1 mm, frecce → 1 mm) e W3

Analisi dei 32 record nuovi del log (diff tabelle 22:02 ↔ 22:21):

- **scrittura per-tasto confermata di nuovo**: `00 65 <sub> 00 <key> <commit>
  00 00 <ck8> <val LE16>` — 22:21:41 coppia PRESS (sub 0) + LIFT (sub 1) per
  key 0x0b con commit=1 sul secondo frame;
- **poi riscrittura tabelle complete paginate**: `00 65 <sub> 01 <page 0..4>
  <commit> 00 00 <ck8>` + payload **56 byte = 28 valori LE16** per pagina
  (5 pagine per PRESS e 5 per LIFT, commit=1 solo sull'ultima), **senza**
  marcatori `0x1B` in questo percorso (quelli del burst 22:02 erano del
  primo caricamento col preset);
- **checksum Bit8 al byte 8 = 255 − somma byte 0..7** (payload escluso),
  verificato su tutti i frame;
- **valori confermati in tabella**: Win (slot 11) 420 → 200, e le frecce
  modificate dall'utente a 200 = **1,0 mm** (unità 0,005 mm riuscita su
  200/260/400/420). Lo slot 0x0b = Win coincide con `KEY_NAMES` ✓;
- le tabelle mantengono anche valori 400/420 su tasti non toccati (preset
  della webapp al primo caricamento 22:02);
- **i GET 0xE5 della webapp dopo il salvataggio restano senza risposta vera**
  (9 tentativi, risposta = eco dell'ultimo SET): W3.5 confermato;
- **il remap NON ha prodotto traffico** (nessun frame keymap in tutto il log,
  né su 3838 né su 3814): da ripetere col log attivo per catturare l'opcode
  (Q2 ancora aperta);
- la denylist ha bloccato il tentativo reale di boot `00 7f 55 aa 55 aa` che
  la webapp manda all'avvio ✓ (comportamento voluto).

**W3 implementato** (commit successivo, `traffic.rs` + `hid_svc.rs` +
`driver_svc.rs`):

- **whitelist scritture** (`WriteVerdict`): passano `0x65` (profondità
  per-tasto), `0x1B` (marker), `0x0A` (SET_KEYMATRIX, remap), `0x04` (SET_PROFILE),
  `0x07/0x08` (LED param), lighting `0x0B/0x0C/0x0D/0x0E/0x0F`, più le QUERY
  a sola lettura; tutto il resto in
  send_feature_report/write/sendMsg → errore alla webapp + record `blocked`
  (così un opcode nuovo si cattura invece di arrivare al firmware a cieco).
  `M1C_WEB_ALLOW_EXTRA="0x03,0x66"` ammette opcode extra per test controllati;
- **eco-verify** dopo ogni SET 0x65/0x1B (lettura feature con lo stesso report
  id, dentro lo stesso lock del send): per il per-tasto `0x65` flag=0
  (eco provata nel log) il mismatch è **errore gRPC** — niente più salvataggi
  fantasma; per le pagine (flag=1), `0x0A` (eco per-frame non costante) e
  `0x1B` (eco non osservata) solo record `verify` con
  `echo_ok`/`equal_prefix`/`hard`;
- **rate-limit input per (path, tipo report)** e finestra 1 s: gli heartbeat
  `05 0f` collassano senza più ingoiare i report live `05 1b` (difetto W2);
- test: 10 in m1c-web (verdict, extra da env, echo, rate-key, logger).

Prossimo passo: sessione utente con **remap** (cattura opcode keymap) e
controllo che le scritture profonde passano con eco `verify ok`; poi W4 (RGB).

### 6.3 Sessione 2026-12-11 mattina: eco-verify al lavoro, remap = 0x0A

Con W3 attivo (ricarica webapp dopo il fix delle query in whitelist):

- **profondità verificata dal driver**: Win → 2,190 mm = **438** (0,005 mm/LSB
  riuscito un'altra volta) su sub 0/1 key 0x0b; record `verify echo_ok=true
  hard=true` su entrambi i SET — la conferma d'eco è ora parte del flusso;
- **fix searching-device infinito**: la prima whitelist bloccava le *query*
  (0x8F e soci) che la webapp manda come send+read-back all'avvio →
  `QUERY_SEEN` in whitelist; roundtrip 0x8F verificato via gRPC-Web manuale;
- **remap catturato**: tentativo Caps→A = **41 frame `0x0A` SET_KEYMATRIX**
  bloccati (1/s = il "please wait"), tutti identici:
  `00 0a 00 03 00 00 01 00 <ck8=f1> 00 04 00…` — schema ck8 standard
  (255 − somma byte 0..7 al byte 8); byte3 = **3 = Caps in `KEY_NAMES`**,
  payload `00 04` = **HID usage 0x04 ('a')**. La webapp costruisce il frame:
  sbloccato con verify d'eco SOFT (`SET_KEYMAP`, `hard=false`), 41 retry
  spiegate dal blocco.
- nota ambiente: dopo il riavvio del PC la tastiera si ripresenta su un
  hidraw diverso (oggi 4/5): la discovery la riprende da sola, i path sono
  quelli correnti del monitor.

**Remap riuscito end-to-end (06:17)**: `0x0A` Caps→'a' **passa ed è ecoato**
(`verify echo_ok=true` — anche SET_KEYMATRIX riceve l'eco, quindi la verify
potrà diventare hard in W4); a 38 s di distanza un secondo `0x0A` Caps→HID
0x39 (CapsLock, ripristino) + 6 frame `0x65` per-tasto sul key 3 che
ripristinano i parametri default del tasto (PRESS/LIFT 400 = 2,0 mm,
BOTTOM_DEADZONE/TOP_DEADZONE 60 = 0,3 mm, SWITCH_TYPE 63) — tutti
`echo_ok=true`. Il flusso remap della webapp usa SOLO per-tasto flag=0, senza
tabelle paginate né marcatori 0x1B. **W3 completato** (accettazione:
profondità ✓, remap ✓, salvataggi verificati ✓). W3.5 risolto in §6.4.

### 6.4 Sessione 2026-12-11 mattina (II): W3.5 risolto — lettura tabelle 0xE5 funzionante

Indagine su "perché la lettura tabelle non va", con disassembly dell'handler
0xE5 nel dump V501 (capstone) + test empirici via gRPC-Web su hidraw4.

**Disassembly** (dump `v501_post_restore_full_1.bin`):

- dispatcher comandi vendor a `0x08013CCC`: check checksum nel prologo
  (~0x08013C80), poi cmp su byte[1] del frame: `0x65`→bl 0x80064BC,
  `0xE5`→bl **0x800614C** (handler dedicato), lighting 0x0D/0x0E inline,
  epilogo 0x08014428. Se il checksum non torna il frame è ignorato.
- handler 0xE5 (0x800614C) = **solo lettura**: legge *modalità* a **byte[3]**
  (valori 0–9, 0xA, 0xFB, 0xFC, 0xFE, 0xFF) e *indice blocco* a **byte[5]**;
  ramo 0xFB = memcpy di 64 B da `[base + blocco*64 + 0x76A6]` (RAM) nel buffer
  di risposta a `[r4+2]`. Nessuna scrittura persistente: il send 0xE5 è sicuro.
- meccanismo di risposta: il dispatcher copia il frame ricevuto nella cache
  EP0 (da qui l'"eco"), l'handler lo **sovrascrive** coi dati; una GET
  successiva riporta la cache.

**Formato (verificato sul device, 3 varianti equivalenti)**:

- webapp (8 B, ck7 a byte[7]): `00 e5 <sub> 01 <page> 00 00 <ck7>` → tabella;
- 0xFB snapshot (8 B ck7 o 9 B ck8): `00 e5 00 FB 00 <blocco> 00 00 <ck>` →
  lo stesso blocco 0 (i blocchi 0–9 risultano attualmente identici in RAM);
- risposta: 64 B che iniziano con `[sub, 28×valori LE16]` (o la tabella pura,
  secondo variante); i valori corrispondono allo stato reale (es. 416 = 2,08 mm
  su key 3, 438 = 2,190 mm su key 11 — confermati con le modifiche utente).

**W3.5 = CHIUSO**: il formato che la webapp manda già produce la tabella
corretta; nessuna traduzione necessaria nel driver. I "vuoti" osservati in
mattinata erano cache EP0 sporca (eco dell'ultimo SET) tra i test.

**⚠️ Incidente e ripristino (trasparenza)**: i send `0x65` flag=1 (pagina)
con **payload zero** sono **scritture di zeri** (il payload è la pagina!), non
richieste di lettura — 4 pagine (PRESS/LIFT page 0–1) zerizzate durante i test.
Ripristinato subito riscrivendo le pagine col payload corretto (valori dal log
traffico di ieri sera + per-tasto di stamattina: key 3 = 416, key 11 = 438),
verifica post-restore OK (lettura = valori attesi, 3/3 ripetizioni). Lezione:
mai mandare `0x65` flag=1 con payload vuoto; la lettura si fa con `0xE5`.

### 6.5 Sessione 2026-12-11 (II): W4 completato — profili, luci base e custom

- **0x04 SET_PROFILE sbloccato** (`SET_PROFILE`): cambio profilo della webapp
  (`00 04 <profilo> …`). Handler V501 a 0x08013E0E via jump table `tbb`
  (0x08013CE4, comandi 0x00–0x0D): solo `strb` del profilo in RAM, nessuna
  flash. Verificato: lo switch profili applica anche le luci del profilo.
- **0x07/0x08 SET_LEDPARAM/SLEDPARAM sbloccati** (`SET_LED_LIGHTING`,
  eco-verify soft): i frame dei light effect (`00 07 <mode> <speed> <bright>
  <opt> <r> <g> <b> <ck8>`), formato da m1gui `net.rs:54`/`lighting.rs`.
  Verificato: i light effect della pagina luci cambiano davvero.
- **luci custom per-tasto**: la pagina mandava `00 07 0d …` (mode 0x0D =
  custom, passato) e poi restava in please wait: il frame successivo
  `00 8c <01|00> ff …` era bloccato. **Lezione chiave**: nei frame webapp il
  byte[1] con **bit 0x80 = query** del comando nudo (0x87 legge lo stato del
  0x07, 0x8F versione, …); ho prima sbloccato per errore il 0x0C (SET) invece
  del 0x8C (QUERY) — il log del secondo tentativo lo ha mostrato subito.
  Fix: `0x8C` in `QUERY_SEEN`. RE di supporto: handler 0x0C = FUN_08006D14
  (copia il payload in un buffer LED in RAM, stride `frame[4]*56`, poi bit
  0x20 del flag di redraw; handler 0x0B = FUN_08006C1C, parametri custom) —
  solo RAM, nessuna flash. Verificato: editor colori custom funzionante.
- **stato W4 = COMPLETATO**: profili ✓, light effect ✓, luci custom ✓
  (tutto confermato dall'utente sul device). keymap/magnetism già da W3.

### 6.6 Sessione 2026-12-11 (III): W5 completato — systemd + reconnect

- **unit systemd user** in `packaging/systemd/`: `only-dich-web.service`
  (driver) e `only-dich-webapp.service` (serve.py su 8088, `Requires`/
  `After` il driver), `Restart=on-failure`, `WantedBy=default.target` →
  partono al login senza terminali aperti; installazione copiata negli
  header e nel README.
- **restart del servizio**: driver riparte e ri-trova la tastiera da solo.
- **test USB fisico (18:42)**: tastiera staccata → sei `WARN device
  disconnected` gestiti dal reader senza crash; riattaccata → discovery
  **1 s dopo** su un path nuovo (hidraw8 → **hidraw20**), trasporto
  riaperto, nessun riavvio necessario. Servizi active, 4/4 porte su.
  (Nota: il path hidraw cambia a ogni reconnect — la discovery monitor
  è l'unica cosa che conta, mai path cablati.)
- **stato W5 = COMPLETATO**. Piano W1–W5 chiuso: la webapp ufficiale
  dumpata funziona offline su Linux con driver proprio (only-dich).

## 7. Vincoli emersi dal modello reale (dev_id 4211, V501 TMR)

Esperienza diretta 2026-12-05: il driver della repo **non supporta completamente
il nostro modello** — "funzionava" ma con salvataggi mancati, comportamenti
strani, impostazioni non applicate; e dopo l'uso su Linux **anche il webdriver
ufficiale su Windows mostrava problemi**. Conseguenze progettuali:

1. **First-class device = 4211/V501**: le definizioni device (matrice, opcode,
   indici) derivano dal **nostro dump/firmware**, non dal DB del driver vecchio
   (nato per V402 `3151:5030`). `device_registry` di m1c-transport è già
   filtrato su `38ee:0040`; tutto il resto segue.
2. **Politica di scrittura**: nessuna scrittura con opcode non verificato sul
   V501. Modalità default *read-only + logger*: ogni RPC di scrittura della
   webapp viene loggata (cmd/len/payload) e applicata solo se l'opcode è nella
   whitelist verificata (partendo da 0x1B + lighting di docs/08).
3. **Read-back obbligatorio** dopo ogni scrittura applicata (confronto
   paged-read) prima di confermare `ResSend.ok` alla webapp — il driver vecchio
   non faceva verifica → ecco i "salvataggi" fantasma.
4. **Mai** calibrazione/IAP/mailbox (regole d'oro; *nota 2026-12-14*: SET_KEYMATRIX
   e `0x65` con commit sono poi stati ammessi e persistono in flash, v. §6.7); la coerenza col
   webdriver Windows è il test di non-regressione: ciò che scriviamo deve
   restare leggibile/comportabile dall'ufficiale.
5. **Snapshot prima dei test di scrittura**: dump+verifica della regione
   impostazioni (0x08028000+) con le procedure in `monsgeek-m1v5-docs/tools`
   per poter confrontare/ripristinare (solo DFU ROM cancellando la sola app,
   mai l'erase vendor).

## 8. Domande aperte

- **Q1**: opcode config non ancora mappati al 100% (docs/08 §8): le chiamate
  della webapp per keymap/DKS vanno tracciate mentre il driver vecchio gira
  (logger pass-through) prima di dichiararle "verificate". Fase W2 include
  questo logger.
- **Q2**: la webapp scrive la keymap? Se sì → SET_KEYMATRIX è vietato dalle
  nostre regole d'oro: verificare quale opcode usa davvero il driver vecchio
  per la scrittura keymap (probabilmente le tabelle RAM/DB del driver, non la
  flash) prima di implementare W3.
- **Q3** *(stato reale, non risolto in via strutturale)*: GUI e web driver si
  contendono l'hidraw — nessun IPC di condivisione; in pratica si usano uno
  alla volta (la GUI engine spenta, o via alta, mentre si usa la webapp). Se
  un giorno servirà la convivenza vera: opzione A = m1c-web unico proprietario,
  GUI via sua API; opzione B = IPC condiviso.
- **Q4**: dove vive il codice: crate in only-dich (proposto) o fork separato
  del driver? Proposto: only-dich, stesso license/CI/README.

### 6.7 Revisione 2026-12-14 — correzioni

Dal disassemblato del dump V501 (`v501_post_restore_full_1.bin`):

- **"Solo RAM / nessuna flash" era troppo ottimista.** L'handler `0x65`
  (`0x080064BC`) scrive negli array RAM e, se il byte *commit* (frame[4]) è
  ≠ 0, imposta il flag "da salvare" `0x20000006/7`; il task di salvataggio
  (`0x08007254` → `0x0800FF54`) poi eraserà e riscriverà in flash il blocco
  parametri da 4 KiB (marker `66 99`). `0x04` imposta analoghi flag e ricarica
  da flash; il keymap persiste nelle pagine profilo. Restano esclusi
  calibrazione/IAP/mailbox.
- **L'eco-verify è solo trasporto**: l'eco è il buffer di staging EP0, non un
  ack del firmware (un checksum errato porta all'epilogo senza toccare la
  cache). Per una conferma vera serve rilettura `0xE5`.
- **`0x65` non è validato dal firmware**: `sub` ∈ {0..9, 0xFB, 0xFC}; `flag≠0` →
  pagina da 14 valori LE16 (ignorata se indice ≥ 10, nessun controllo sui
  valori); `flag=0` → singolo tasto, **indice non controllato** (≥128 scrive
  nell'array adiacente). Il driver ora rifiuta: sub sconosciuto, tasto ≥ 126,
  pagina ≥ 10, pagine 0–3 di sub 0/1 a zero (incidente 11/12). Verificato sul
  log W2: 143 dei 149 frame `0x65` del log restano ammessi; i 6 bloccati sono
  esattamente i frame dell'incidente (11/12 06:23-06:24). Le pagine 4 a zero
  mandate dalla webapp per sub 0/1 (significato non chiarito) non sono toccate.
- **DNS rebinding**: con `Host: evil.example:3814` + `Origin` uguale il server
  rispondeva 200 con `allow-origin` riflesso. Ora 403 se l'`Host` non è
  loopback.
- **systemd**: `Restart=` era in `[Unit]` (ignorato); spostato in `[Service]`.
  La unit usa il build release.
- Nomi opcode di `protocol.rs` (`0x0B` SET_MACRO, `0x0C` SET_USERPIC,
  `0x0D` SET_AUDIO_VIZ, `0x0E` SET_SCREEN_COLOR) sono quelli del protocollo
  vendor generico: sul V501 `0x0B/0x0C` sono trattati come parametri/buffer LED
  custom (`FUN_08006C1C`/`FUN_08006D14`, solo RAM); `0x0C` è comunque in
  denylist e `SET_VERIFIED` lo contiene a vuoto. Diffidare dei nomi nel log.
