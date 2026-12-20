# Calibrazione e tipo di switch — analisi (M1 V5 TMR ISO, firmware V501)

Solo analisi: nessuna di queste scritture è abilitata nella UI. Fonti: dump della
flash V501 (disassemblato), webapp ufficiale, driver open source
monsgeek-akko-linux. **[V]** = visto nel codice, **[I]** = ipotesi.

## Mappa della flash coinvolta

| Indirizzo | Contenuto | Marcatura valida | Chi la scrive |
|---|---|---|---|
| `0x08032000` | calibrazione **a riposo**: 126 × u16 (ADC per tasto), generazione a `+0x7FD` | `66 99` a `+0x7FE` | fine di `0x1C` (scrittore `0x0800DBE0`) |
| `0x08032800` | calibrazione **premuto a fondo**: 126 × u16 | `66 99` a `+0x7FE` | fine di `0x1E` (scrittore `0x0800DC60`) |
| `0x08033000` | **tipo di switch** per tasto: 126 B | `66 99` a `+0xFE` | `0x65` sub `0xFC` + conferma (scrittore `0x08010880`) |
| `0x08033800…0x08037FFF` | parametri per tasto dei 4 profili (corse, RT, modalità…) | `66 99` a `+0xFFE` | `0x65` sub 0..0xFB |

Caricamento all'avvio (`0x0801001C`) [V]: ogni tabella è usata solo se ha `66 99`;
altrimenti il firmware usa valori predefiniti incorporati. Se manca la tabella
"premuto", stima premuto = riposo − 500.

**Stato attuale della tastiera (dal dump):** le due tabelle di calibrazione hanno la
vecchia marcatura `55 AA` (dell'epoca v402), quindi **il firmware le ignora e lavora
con i valori predefiniti**. I valori nel dump sono a colonne (6 tasti uguali), non
misure per tasto: sono una tabella di fabbrica, non una calibrazione vera.
(Correzione al documento sul layout: lo scrittore V501 usa `66 99`, non `55 AA`.)

## Calibrazione: percorso originale

### Comandi [V]

| Frame | Gestore V501 | Effetto |
|---|---|---|
| `[0x1C, 1]` | `0x0801438A` | avvia "riposo": azzera somme/contatori in RAM (`0x20009C84`, `0x20009A8C`, 504 B) |
| `[0x1C, 0]` | idem | ferma: alza il flag `0x20000004` → il ciclo principale fa la media per tasto e salva `0x08032000` |
| `[0x1E, 1]` | `0x080143B2` | avvia "premuto": prepara il minimo osservato per tasto (`0x2000969A`, 252 B) |
| `[0x1E, 0]` | idem | ferma: flag `0x20000005` → salva `0x08032800` |
| `[0xE5, ?, 0xFE, …, pagina]` | `0x0800648C` | legge (sola lettura) i valori live di calibrazione, 64 B per pagina (RAM `+0x7040`) |
| `[0xE5, ?, 0xFF, …, pagina]` | `0x08006478` | legge il valore magnetico in tempo reale per tasto (RAM `+0x7BFA`): circa 1800 a riposo, scende premendo (visto dal vivo: S premuto = 1355) |

Non esistono comandi di lettura `0x9C`/`0x9E`.

### Sequenza della webapp ufficiale [V]

Pagina "Calibrazione della corsa" (`setJiaoZhunKaiGuan`):
1. `0x1C 1` e subito `0x1C 0` → salva il **riposo** (a tasti rilasciati).
2. `0x1E 1` → l'utente preme **ogni tasto fino in fondo per almeno 1 s**, finché
   diventa verde; la webapp legge l'avanzamento con `0xE5` sub `0xFE` (flusso e
   corsa per tasto).
3. "Fine" / "Annulla" → `0x1E 0` → salva il **premuto**.

Il driver open source fa lo stesso, ma tiene il riposo per 2 s e considera un tasto
calibrato quando il valore letto supera 300; manda lo stop di `0x1E` fino a 5 volte
perché il firmware in calibrazione risponde lento.

### Cosa fa il firmware alla fine [V]

- **Riposo:** valore = media delle letture per tasto. Se un tasto era premuto
  durante questa fase, il suo "riposo" sarà sbagliato.
- **Premuto** (`0x0800DC60`): per ogni tasto, se il minimo osservato è almeno 500
  sotto il riposo lo usa; **altrimenti tiene il valore precedente**. Una
  calibrazione parziale non rovina i tasti non premuti.
- Ogni salvataggio cancella e riscrive una pagina da 2 KiB, poi la ricarica.
- Se si stacca la tastiera durante la calibrazione: i flag sono in RAM, **non si
  salva niente**.

## Tipo di switch: percorso originale

- Scrittura: `0x65` sub `0xFC`, un byte per tasto (gestore `0x080069B2`, RAM
  `0x2000B227`); con "conferma" (`frame[6] != 0`) alza `0x20000007` e lo scrittore
  `0x08010880` salva i 126 B a `0x08033000`. **È globale**, non per profilo (la webapp
  lo tratta per tasto/profilo, ma il firmware lo salva in una pagina sola).
- Lettura: `0xE5` sub `0xFC` (RAM `+0x81E3`), già usata dalla UI (sola lettura).
- Il filtro `traffic` del driver **ammette già** `0x65` sub `0xFC`; è la UI che lo
  tiene in sola lettura.
- Codici della webapp per il 4211: 0 Gateron (predefinito), 1 磁玉, 2 磁玉 pro,
  3 磁玉 gaming, 4 天王, 5 万磁王, 7 meccanico, 24 星引力, 31 闪电, 63 星耀.
  Sulla tastiera attuale quasi tutti i tasti valgono 63 (`0x3F`).
- Il codice è usato dall'elaborazione dei tasti (`0x0800E5FA`, `0x0800E754`,
  `0x0800E7D2`, `0x0800EF14`) [V], quindi cambia il calcolo della corsa [I: curva
  ADC→mm per tipo]. Il caricamento ricava anche un "gruppo" (`+0x261`), ma nel V501
  quel valore viene sempre azzerato subito dopo [V, effetto non chiaro].

## Comandi da non mandare mai

- `0x7F` + `55 AA 55 AA` (gestore `0x080142DA`), verificato anche in simulazione
  (Unicorn, dal dispatcher): cancella la pagina `0x08028000` (intestazione dei dati
  utente: al riavvio il firmware rimette i predefiniti), le 8 pagine
  `0x08033800…0x08037000` (i 4 blocchi di parametri per tasto), poi cancella
  `0x08004800` e ci scrive `0x55AA55AA` (richiesta al bootloader di restare in
  aggiornamento) e riavvia (`0x08014DE4`, NVIC_SystemReset). **Non** tocca le
  tabelle di calibrazione ADC (`0x08032000`/`0x08032800`) né il tipo di switch
  (`0x08033000`). Con un solo byte della parola diverso non fa niente.
- `0x0F` è innocuo per la flash (verificato in simulazione e sul grafo delle
  chiamate fino a 4 livelli): è lo streaming live dei colori per tasto. Copia 56 B
  nel buffer RAM `0x2000D1A4` (7 pagine = 392 B), la funzione dei LED
  (`0x08008060`) li mostra e dopo 2000 cicli senza dati torna all'effetto normale.
  L'unico rischio è una pagina > 6 (scrive oltre il buffer in RAM), già bloccata
  dal filtro `traffic`.
- `0xAC` (presente nella webapp come "erase chip"): **nel V501 non ha gestore**
  (cade nel caso predefinito), ma resta vietato.

## Rischi e cosa toccare

| Azione | Rischio | Recupero |
|---|---|---|
| Leggere avanzamento (`0xE5` sub `0xFE`/`0xFF`) | nessuno (sola lettura) | — |
| Cambiare il tipo di switch (`0x65` sub `0xFC`) | basso-medio: un tipo sbagliato altera la corsa percepita | rimettere il codice di prima (oggi 63); il valore precedente si legge con `0xE5` |
| Calibrare (`0x1C`/`0x1E`) | medio: tasto premuto durante il riposo, o tasti non premuti a fondo → corse sbagliate. Passa dai valori predefiniti a valori misurati (cambia il comportamento di tutti i tasti) | rifare la calibrazione; oppure ripristinare le pagine `0x08032000–0x08032FFF` dal kit DFU (torna ai predefiniti) |

Prima di qualsiasi prova: dump completo; leggere `0xE5` sub `0xFE`/`0xFF`/`0xFC`
e salvarli; filtro `traffic` per `0x1C`/`0x1E` solo con byte 1 ∈ {0, 1}.

## Implementazione (scheda Calibrazione)

- `0x1C`/`0x1E` restano vietati nel percorso `set`: li manda solo il driver
  (`crates/m1c-web/src/calibration.rs`), con le op WebSocket
  `calibration_start {rest_ms}`, `calibration_finish`, `calibration_status`.
- Protezioni contro lo "stop senza avvio" (che salverebbe zeri):
  - lo stop del riposo parte solo dopo `rest_ms` (1,5–5 s) dall'avvio riuscito;
  - la sequenza gira in un task separato (non si interrompe se il browser chiude);
  - ogni collegamento/scollegamento della tastiera annulla la fase senza
    mandare lo stop (il firmware ha già perso la calibrazione in RAM);
  - una sola calibrazione alla volta; la fase "premuto" si chiude da sola dopo 10 minuti.
- Prima di iniziare la UI fa scaricare una copia dei valori leggibili
  (riposo attuale, avanzamento, tipo di switch). La calibrazione salvata in flash
  non si può rileggere via USB: il ripristino completo è il kit DFU.
- Durante la fase "premuto" la pagina intercetta i tasti e blocca "Applica".

### Prova dal vivo (2026-12-20)

- `0xE5` sub `0xFE` è la corsa del tasto **in quel momento** (circa 700 premuto a
  fondo), non un massimo: la UI tiene il massimo per tasto; soglia 500 come il
  firmware.
- Prima prova chiusa dopo 30 s (5 tasti premuti), seconda completa: 83 tasti su
  83 oltre 500 (corsa massima 699–720). Dopo il salvataggio i valori a riposo
  sono rimasti regolari (circa 1750–1910) e la tastiera funziona normalmente.
