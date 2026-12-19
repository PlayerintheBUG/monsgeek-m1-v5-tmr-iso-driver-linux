# Protocollo vendor usato dalla nuova UI (M1 V5 TMR ISO, V501)

Fonte: modulo della webapp ufficiale che gestisce questa famiglia di tastiere
(chunk `b15076f5.js` del dump, classe che estende la base RY5088) + verifica
in sola lettura sulla tastiera reale (2026-12-19). Qui ci sono **solo** i comandi
che la UI usa nella fase 1; ogni comando è marcato:

- **[W]** scrittura ammessa dalla whitelist di `m1c-web` (`traffic.rs`)
- **[R]** lettura ammessa (`QUERY_SEEN`)
- **[X]** non ammesso oggi (fase 2: va verificato prima di abilitarlo)

## Frame

Frame inviato = `[opcode, byte1, …]` (max 64 B, il transport aggiunge il report
id `0x00` e lo zero-padding). Checksum calcolato dal transport:

- **Bit7**: `byte[7] = 255 − (somma byte[0..=6]) & 0xFF` — quasi tutti i comandi
- **Bit8**: `byte[8] = 255 − (somma byte[0..=7]) & 0xFF` — solo `0x07`/`0x08`

Quindi nei frame con payload, i byte 0–6 sono header, il 7 (o l'8) è riservato
al checksum e il payload parte da `byte[8]`.

Risposta di una query (64 B, report id già tolto): per i GET "classici" il
byte 0 ripete l'opcode e i dati partono da `resp[1]`; per `0xE5` i dati partono
da `resp[0]` (nessun header). Serve un'attesa di ~20 ms tra invio e lettura
(il backend la gestisce in `transact`).

## Identità e capacità

| Comando | Frame | Risposta |
|---|---|---|
| GET_USB_VERSION `0x8F` [R] | `[0x8F]` | device id = `resp[1] \| resp[2]<<8` (4211); versione firmware = `resp[8]<<8 \| resp[7]` (`0x0501` = V501) |
| GET_FEATURE_LIST `0xE6` [R] | `[0xE6]` | se `resp[1] == 0xAA`: `resp[2]` = precisione (0 → 0.01 mm, **1 → 0.005 mm** sulla nostra unità, 2 → 0.001 mm); `resp[3]` = supporto modalità gamepad (0/1) |

**Moltiplicatore di corsa** `m` = 100 (0.01 mm), 200 (0.005 mm), 1000 (0.001 mm).
Tutti i valori di corsa in mm si codificano come `round(mm × m)`.
Se `0xE6` non risponde con `0xAA`: `m = 200` se versione ≥ `0x0500`, `100` se ≥ `0x0300`, altrimenti 10.

## Profili

| Comando | Frame | Note |
|---|---|---|
| GET_PROFILE `0x84` [R] | `[0x84]` | profilo attivo = `resp[1]` (0..3) |
| SET_PROFILE `0x04` [W] | `[0x04, profilo]` | il firmware ricarica keymap e parametri del profilo dalla flash |

## Luci principali

| Comando | Frame |
|---|---|
| GET_LEDPARAM `0x87` [R] | `[0x87]` → `mode=resp[1]`, `speed = 4 − resp[2]`, `bright=resp[3]` (0..4), `opt=resp[4]`, `rgb=resp[5..8]` |
| SET_LEDPARAM `0x07` [W] (**Bit8**) | `[0x07, mode, 4 − speed, bright, opt, r, g, b]` |

- `opt = (option << 4) | colore`: colore `8` = arcobaleno ("dazzle"), `7` = colore
  personalizzato (`r,g,b`); valori 0–6 = colori predefiniti
  (0 rosso `FF0000`, 1 arancio `FF8000`, 2 giallo `FFFF00`, 3 verde `00FF00`,
  4 ciano `00FFFF`, 5 blu `0000FF`, 6 viola `FF00FF`).
- Bianco puro `FFFFFF` si invia come `FAFFFA` (e `FAFFFA` letto = bianco).
- `LightUserPicture` (13): `opt = option << 4` e `rgb = 00 C8 C8`.
- Modalità (`mode` → nome) per la M1 V5 ISO, nell'ordine della webapp:
  1 Sempre acceso, 18 Meteora, 2 Respiro, 5 Onda d'urto (ripple), 8 Reazione al tasto,
  7 Serpente (option 0 zig-zag, 1 a spirale), 6 Pioggia, 3 Neon (solo arcobaleno),
  4 Onda (option 2 giù, 3 su), 24 Fuochi d'artificio (0 destra, 1 sinistra),
  11 Caleidoscopio (0 verso fuori, 1 verso dentro), 15 Onda circolare (0 antiorario, 1 orario),
  12 Onda lineare, 23 Treno, 10 Sinusoide, 17 Pioggia dall'alto, 16 Abbagliante,
  19 Reazione inversa, 9 Convergenza, 14 Laser, 13 Immagine utente (option 0..4),
  22 Segue la musica (fase 2), 21 Colore schermo (fase 2), 0 Spento.
- Velocità 0..4, luminosità 0..4.

## Magnetismo per tasto (`0xE5` lettura [R], `0x65` scrittura [W])

Indice tasto = posizione nella matrice del firmware (`colonna × 6 + riga`,
0..125; vedi `js/layout.js`). Gli array hanno 128 posizioni.

### Lettura
`[0xE5, sub, 1, pagina]` per `pagina = 0..N−1`, concatenando le risposte
(64 B ciascuna, dati da `resp[0]`):

| sub | Contenuto | Pagine | Formato |
|---|---|---|---|
| 0 | corsa di attivazione | 4 | u16 LE × 128, ÷ m → mm |
| 1 | corsa di rilascio | 4 | u16 LE |
| 2 | Rapid Trigger: sensibilità in pressione | 4 | u16 LE |
| 3 | Rapid Trigger: sensibilità in rilascio | 4 | u16 LE |
| 4 | DKS: corsa iniziale | 4 | u16 LE |
| 5 | Mod-Tap: tempo di pressione lunga | 2 | u8 × 128, × 10 → ms |
| 6 | zona morta inferiore | 4 | u16 LE |
| 7 | modalità del tasto | 2 | u8: bit 7 = Rapid Trigger attivo; bit 0–6: 0 normale, 2 DKS, 3 Mod-Tap, 4 Toggle (hold), 5 Toggle (tap), 7 Snap Tap |
| 9 | Snap Tap: indice del tasto abbinato | 2 | u8 |
| 10 | DKS: modi di attivazione | 8 | 4 blocchi da 128 B (blocco g = soglia g, byte = modo del tasto) |
| 0xFB | zona morta superiore | 2 | u8, ÷ m → mm |
| 0xFC | tipo di switch | 2 | u8 (codice del modello di switch) |

Le posizioni senza tasto restano a 0.

### Scrittura per singolo tasto (la usa la UI)
`[0x65, sub, 0, indice, commit, 0, 0, (ck), valore…]`

- `flag = 0` → un solo tasto; `commit = 1` solo sull'**ultimo** frame del
  gruppo di modifiche (il firmware salva il blocco parametri in flash una volta).
- payload: u16 LE per i sub a 16 bit, 1 byte per 5/7/9/0xFB/0xFC, 4 byte per 8.
- sub 8 (solo scrittura): i 4 modi DKS del tasto.
- Snap Tap: si scrivono 4 frame — modo 7 (snap) sul tasto A e sul tasto B,
  poi sub 9 su A con valore B e sub 9 su B con valore A.
- Il backend rifiuta: `indice ≥ 126`, sub fuori da `0..=9, 0xFB, 0xFC`.

### Limiti (dalla definizione del dispositivo 4211)
- corsa di attivazione/rilascio: 0.1–3.3 mm (passo 0.01), default 2.0
- zona morta: 0–1.0 mm, default 0.3
- Rapid Trigger (sensibilità): 0.01–2.0 mm

## Profondità live

| Comando | Frame |
|---|---|
| SET_MAGNETISM_REPORT `0x1B` [W] | `[0x1B, 1]` attiva, `[0x1B, 0]` disattiva |

Eventi: input report `05 1B lo hi indice` → `KeyDepth { key_index, depth_raw }`
(inoltrati dal backend come `{"ev":"depth"}`). `depth_raw ÷ m` → mm (confermato
dall'utente il 2026-12-20).

## Keymap (lettura [R] e scrittura [W] verificate il 2026-12-20)

| Comando | Frame |
|---|---|
| SET_KEYMATRIX `0x0A` [W] (singolo tasto) | `[0x0A, profilo, indice, 0, 0, 1 (salva), layer, (ck), a, b, c, d]` |
| GET_KEYMATRIX `0x8A` [R] | `[0x8A, profilo, 0xFF, pagina 0..7, layer 0..3]` → 64 B = 16 tasti da 4 B |

Codifica dei 4 byte `[tipo, a, b, c]`, ricavata dalla flash di fabbrica e dal
decoder della webapp ufficiale:

| Tipo | Significato |
|---|---|
| `0` | tastiera: `[0, maschera modificatori, hid, hid2]`; tasto normale `[0, 0, hid, 0]`, `[0,0,0,0]` = disattivato |
| `1` | mouse |
| `9` | macro `[9, modo, indice, 0]` |
| `22` | snap `[22, n, hid, 0]` |
| `24` | mod-tap `[24, hid, hid2, tempo/10]` |
| altri | funzioni speciali (multimedia, Fn…), mostrate in esadecimale |

**Attenzione:** la prima versione della UI scriveva `[0, hid, 0, 0]`, ma il byte 1
è la maschera dei modificatori (`0x04` = Alt sinistro), quindi Caps → A sarebbe
diventato Alt. Corretto in `[0, 0, hid, 0]`; la lettura del 2026-12-20 mostra che
nessun tasto era stato rimappato con la codifica sbagliata.

Firmware V501:
- `0x8A` (handler `0x080140A6`) legge dalla **flash** a `0x08028800 + profilo*0x800 +
  layer*0x200 + pagina*0x40` (profilo 4 = zona del livello Fn, oltre si esce dalla
  flash). La lettura dal vivo dei 4 profili × 4 layer coincide byte per byte col
  dump della flash. Layer 0 = funzione normale; i layer 1–3 sono vuoti di fabbrica.
- `0x0A` (handler `0x08006C1C`) copia i 4 byte così come sono nella tabella RAM
  `base + layer*512 + indice*4` e, con "salva", la riscrive in flash (dopo ~400 ms
  `0x8A` restituisce il nuovo valore: giro provato su layer 1, poi ripristinato).
  Il modo a blocchi (`indice` = 0xFF) copia `len` byte a `pagina*56` senza limiti.
- Nessun controllo di range: `traffic::validate_keymap` ammette solo `0x0A` a tasto
  singolo (profilo 0..3, indice 0..125, layer 0..3) e `0x8A` a blocchi (profilo
  0..3, pagina 0..7, layer 0..3).

La UI legge il layer 0 del profilo attivo al caricamento e a ogni cambio profilo,
e lo rilegge dopo "Applica": se un tasto non coincide resta in bozza.

## Impostazioni (lettura [R], scrittura [W] dal 2026-12-19)

| Comando | Lettura / scrittura |
|---|---|
| GET_REPORT `0x83` [R] · SET_REPORT `0x03` [W] | `[2]` indice: 0 → 8000 Hz, 1 → 4000, 2 → 2000, 3 → 1000, 4 → 500, 5 → 250, 6 → 125. SET `[0x03, 0, indice]` |
| GET_DEBOUNCE `0x86` [R] · SET_DEBOUNCE `0x06` [W] | `[1]` valore (il driver ammette 0..10) |
| GET_KBOPTION `0x89` [R] · SET_KBOPTION `0x09` [W] | `[1]` sistema (0 win, 1 mac, 2 ios, 3 android), `[2]` indice Fn (0..1), `[3]` anti-pressione accidentale, `[4]` RT stab /25 (0..5), `[5]` scambio WASD/frecce. Stesse posizioni in lettura e scrittura |
| GET_SLEEPTIME `0x91` [R] · SET_SLEEPTIME `0x11` [W] | `[1]`,`[2]` campi non documentati (riscritti tali e quali); u16 LE `[8]` BT, `[10]` 2.4G, `[12]` deep BT, `[14]` deep 2.4G, secondi (max 18 h) |
| GET_AUTOOS `0x97` [R] | `resp[1] == 1`. Il SET `0x17` non ha un ramo nel dispatcher V501: [X] |

Verifica (V501, dispatcher config `0x08013CC6`, buffer con 2 byte di header
quindi `frame[k]` = `[r4+2+k]`): ogni handler copia i byte nel blocco config in
RAM `0x2000C064` e alza il flag di salvataggio `0x200000F8 |= 4`, senza alcun
controllo di range: i limiti li applica `traffic::validate_settings`.

## Immagine utente: colori per tasto (`0x8C` [R], `0x0C` [W])

Le 5 immagini della modalità luce 13 (`option` 0..4) stanno in **una** pagina
flash da 2 KiB a `0x0802F800`, 384 B ciascuna (126 tasti × RGB, indice
firmware = indice matrice). Non dipendono dal profilo.

| Frame | Significato |
|---|---|
| `[0x8C, img, 0xFF, pagina]` | legge 64 B a `0x0802F800 + img*384 + pagina*64`; 6 pagine = immagine intera |
| `[0x0C, img, 0xFF, pagina, len, ultimo, 0, ck, RGB…]` | pagine 0..5 da 56 B, pagina 6 da 42 B con `ultimo = 1` |

Handler `0x0801413C`: copia `len` byte nel buffer RAM a `pagina*56` e, con la
pagina 6 e `ultimo`, imposta il flag `0x40`; il task `0x08014478` rilegge la
pagina flash in un buffer di 2 KiB **sullo stack**, ci copia i 384 B a
`img*384`, cancella e riscrive la pagina. Nessun controllo su `img`, `pagina` e
`len`: immagine ≥ 5 = stack overflow, indici alti in lettura = lettura oltre la
fine della flash. Per questo `traffic::validate_userpic` ammette solo `img`
0..4, la forma a blocchi (`0xFF`), pagine/lunghezze dentro i 384 B e `ultimo`
solo sulla pagina 6 (stesso controllo sulla lettura `0x8C`).

Macro (`0x0B`/`0x8B`), layer Fn (`0x10`/`0x90`) e modalità gamepad
(`0x1D`/`0x9D`) restano [X].
