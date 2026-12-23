//! Logger del traffico webapp↔tastiera (W2) + whitelist scritture ed
//! eco-verify (W3, WEBDRIVER-PLAN.md §5-§7).
//!
//! Ogni I/O della webapp (hid.HidService e driver.sendMsg) viene registrato su
//! un file JSONL append-only: è lo strumento con cui identifichiamo gli opcode
//! usati dalla webapp per keymap/luci/DKS prima di scrivere la whitelist di W3.
//!
//! La stessa funzione `denylist` blocca, di default, i comandi catastrofici
//! individuati dal RE (protocol.rs del vecchio driver + docs/07-08 della repo
//! docs):
//!   - `0x7F` FACTORY_RESET / BOOT_ENTRY (il magic `55 AA 55 AA` fa entrare in
//!     IAP e, per design, cancella impostazioni **e calibrazione**);
//!   - `0xAC` FLASH_CHIP_ERASE;
//!   - `0x1C`/`0x1E` scrittura calibrazione Hall (regola d'oro del progetto);
//!   - `0xEC` POKE memoria (solo firmware patchato, ignoto al V501 stock);
//!   - `0x30`/`0x31` boot OLED (modelli con display, ignoto al V501);
//!   - `0x0C`/`0x12` upload userpic/usergif (scritture flash multi-pacchetto,
//!     senza senso sulla M1 che non ha display).
//!
//! `M1C_WEB_UNSAFE=1` disattiva il blocco (i comandi passano comunque
//! registrati): serve solo a verificare intenzionalmente un comportamento.
//! Percorso del log: `M1C_WEB_TRAFFIC_LOG`, altrimenti
//! `$XDG_CACHE_HOME|~/.cache/only-dich/web-traffic.jsonl`.

use std::fs::OpenOptions;
use std::io::Write as IoWrite;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// Una voce di traffico da registrare.
pub struct Record {
    /// Direzione: `send` | `get` | `correlate` | `write` | `input` |
    /// `blocked` | `driver_send` | `driver_read` | `driver_correlate`.
    pub dir: &'static str,
    /// Percorso hidraw (o chiave percorso del protocollo vendor).
    pub path: String,
    /// Frame coinvolto (vuoto se non pertinente).
    pub data: Vec<u8>,
    /// Nota libera (errori, motivi di blocco, conteggi di rate-limit).
    pub note: Option<String>,
    /// Campi extra per casi particolari (es. correlate: frame inviato,
    /// prefisso uguale, byte di stato).
    pub extra: Vec<(&'static str, String)>,
}

/// Handle clonabile verso il thread di scrittura del log.
#[derive(Clone)]
pub struct TrafficLog {
    tx: mpsc::Sender<Record>,
}

impl TrafficLog {
    /// Apre il log sul percorso di default (env o cache utente).
    pub fn open() -> Self {
        Self::open_at(log_path())
    }

    /// Apre il log su un percorso preciso (usato anche dai test).
    pub fn open_at(path: PathBuf) -> Self {
        let (tx, rx) = mpsc::channel::<Record>();
        std::thread::Builder::new()
            .name("m1c-web-traffic".into())
            .spawn(move || writer(rx, path))
            .expect("spawn thread traffic log");
        Self { tx }
    }

    pub fn log(&self, dir: &'static str, path: &str, data: &[u8], note: Option<String>) {
        let _ = self.tx.send(Record {
            dir,
            path: path.to_string(),
            data: data.to_vec(),
            note,
            extra: Vec::new(),
        });
    }

    pub fn log_with(
        &self,
        dir: &'static str,
        path: &str,
        data: &[u8],
        note: Option<String>,
        extra: Vec<(&'static str, String)>,
    ) {
        let _ = self.tx.send(Record {
            dir,
            path: path.to_string(),
            data: data.to_vec(),
            note,
            extra,
        });
    }
}

/// Percorso risolto del log (env `M1C_WEB_TRAFFIC_LOG` o cache utente).
pub fn log_path() -> PathBuf {
    if let Ok(p) = std::env::var("M1C_WEB_TRAFFIC_LOG") {
        return PathBuf::from(p);
    }
    let base = std::env::var("XDG_CACHE_HOME")
        .ok()
        .map(PathBuf::from)
        .or_else(|| std::env::var("HOME").ok().map(|h| PathBuf::from(h).join(".cache")))
        .unwrap_or_else(|| PathBuf::from("/tmp"));
    base.join("only-dich").join("web-traffic.jsonl")
}

fn writer(rx: mpsc::Receiver<Record>, path: PathBuf) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    enum Sink {
        File(std::fs::File),
        Stderr,
    }
    let mut sink = match OpenOptions::new().create(true).append(true).open(&path) {
        Ok(f) => Sink::File(f),
        Err(e) => {
            eprintln!(
                "m1c-web: traffic log non apribile ({}): {e} — registro su stderr",
                path.display()
            );
            Sink::Stderr
        }
    };
    for rec in rx {
        let line = render(&rec);
        match &mut sink {
            Sink::File(f) => {
                let _ = writeln!(f, "{line}");
                let _ = f.flush();
            }
            Sink::Stderr => eprintln!("{line}"),
        }
    }
}

/// Riga JSONL per una voce (funzione pura, testata).
pub fn render(rec: &Record) -> String {
    let mut out = String::with_capacity(160 + rec.data.len() * 2);
    out.push_str("{\"ts\":\"");
    out.push_str(&iso8601_now());
    out.push_str("\",\"dir\":\"");
    out.push_str(rec.dir);
    out.push_str("\",\"path\":\"");
    out.push_str(&json_escape(&rec.path));
    out.push('"');
    if let Some(cmd) = rec.data.first() {
        out.push_str(",\"cmd\":");
        out.push_str(&json_string(&format!(
            "{cmd:#04x} {}",
            m1c_transport::protocol::cmd::name(*cmd)
        )));
    }
    if !rec.data.is_empty() {
        out.push_str(",\"data\":");
        out.push_str(&json_string(&hex(&rec.data)));
    }
    if let Some(note) = &rec.note {
        out.push_str(",\"note\":");
        out.push_str(&json_string(note));
    }
    for (k, v) in &rec.extra {
        out.push(',');
        out.push_str(&json_string(k));
        out.push(':');
        out.push_str(&json_string(v));
    }
    out.push('}');
    out
}

fn json_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    out.push_str(&json_escape(s));
    out.push('"');
    out
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn hex(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len() * 2);
    for b in data {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// Esadecimale di un frame, per i campi extra del log (pub per hid_svc).
pub fn render_hex(data: &[u8]) -> String {
    hex(data)
}

/// Timestamp ISO 8601 UTC con millisecondi (niente dipendenze extra).
fn iso8601_now() -> String {
    let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = d.as_secs() as i64;
    let millis = d.subsec_millis();
    let days = secs.div_euclid(86400);
    let sod = secs.rem_euclid(86400);
    let (y, m, day) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        sod / 3600,
        (sod % 3600) / 60,
        sod % 60
    )
}

/// Giorni dall'epoca → data civile (algoritmo di Hinnant).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (mp + if mp < 10 { 3 } else { -9 }) as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Verdetto della denylist: `Some(motivo)` = comando da bloccare.
pub fn denylist(frame: &[u8]) -> Option<&'static str> {
    let cmd = match frame.first() {
        // Report di output senza report id: il comando può stare al byte 1.
        Some(0x00) => frame.get(1).copied(),
        Some(&c) => Some(c),
        None => None,
    };
    match cmd {
        // FACTORY_RESET e BOOT_ENTRY_USB [0x7F 55 AA 55 AA]: il magic entra in
        // IAP cancellando impostazioni E calibrazione (docs/07 §mailbox).
        Some(0x7F) => {
            Some("FACTORY_RESET/BOOT_ENTRY 0x7F (cancella impostazioni e calibrazione)")
        }
        Some(0xAC) => Some("FLASH_CHIP_ERASE 0xAC"),
        // Calibrazione Hall: regola d'oro del progetto (mai write di calibrazione).
        Some(0x1C) => Some("SET_MAGNETISM_CAL 0x1C (scrittura calibrazione Hall)"),
        Some(0x1E) => Some("SET_MAGNETISM_MAX_CAL 0x1E (scrittura calibrazione Hall)"),
        Some(0xEC) => Some("POKE 0xEC (scrittura memoria, solo firmware patchato)"),
        Some(0x30) | Some(0x31) => Some("boot OLED 0x30/0x31 (modelli con display)"),
        // Upload GIF/schermo: scritture flash multi-pacchetto, la M1 non ha display.
        // (0x0C, immagine utente per tasto, è ammesso con `validate_userpic`.)
        Some(0x12) => Some("upload GIF 0x12 (flash multi-pacchetto)"),
        _ => None,
    }
}

/// `false` con `M1C_WEB_UNSAFE=1` (o `true`): i comandi bloccati passano lo stesso.
pub fn blocking_enabled() -> bool {
    match std::env::var("M1C_WEB_UNSAFE") {
        Ok(v) => !(v == "1" || v.eq_ignore_ascii_case("true")),
        Err(_) => true,
    }
}

/// Verdetto di una **scrittura** (send_feature_report, write, sendMsg): oltre
/// alla denylist dei comandi catastrofici, da W3 vale la whitelist di default —
/// solo i comandi di cui abbiamo verificato la semantica passano; ogni altra
/// scrittura viene bloccata e registrata, così un opcode nuovo (es. il remap
/// quando la webapp lo invierà) si cattura nel log invece di raggiungere il
/// firmware a cieco.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WriteVerdict {
    /// Comando catastrofico (denylist): bloccato sempre, salvo M1C_WEB_UNSAFE.
    Denylisted(&'static str),
    /// Scrittura fuori whitelist: bloccata di default, da analizzare nel log
    /// prima di aggiungerla alla whitelist.
    OutsideWhitelist,
    /// Opcode in whitelist ma frame malformato/pericoloso per costruzione
    /// (vedi `validate_multi_magnetism`): bloccato salvo M1C_WEB_UNSAFE.
    Malformed(&'static str),
    /// Scrittura consentita.
    Allowed,
}

/// Scritture SET la cui semantica è verificata sul V501:
///   - `0x65` SET_MULTI_MAGNETISM (profondità per-tasto e tabelle paginate,
///     confermato sul device il 2026-12-10: Win/frecce a 1,0 mm = 200, 0,005 mm/LSB);
///   - `0x1B` SET_MAGNETISM_REPORT (marcatori di sessione config / toggle live);
///   - `0x0B`/`0x0C`/`0x0D`/`0x0E`/`0x0F` lighting (docs/08 §8 della repo docs,
///     provati col liveness probe). Nota: nei frame webapp il byte 1 con bit
///     0x80 è la QUERY del comando nudo (0x87 legge lo stato LED del 0x07):
///     `0x8C` (osservato bloccato il 2026-12-11 06:50/06:53, `00 8c 01/00 ff …`,
///     dopo ogni `00 07 0d …` della pagina luci custom) sta in QUERY_SEEN, non
///     qui. Per `0x0C` l'handler V501 è FUN_08006D14 (via jump table `tbb`
///     0x08013CE4 → 0x08013EBA): copia il payload (frame[10..], `frame[5]`
///     elementi con stride `frame[4]*56`) in un buffer LED in RAM e setta il
///     bit 0x20 del flag di redraw — solo RAM, nessuna flash; il 0x8C ne è la
///     lettura. È ciò che la webapp aspetta per concludere l'editor luci
///     custom. CORREZIONE 2026-12-19: il commento sopra è impreciso. 0x0C con
///     pagina 6 + flag "ultimo" fa salvare la pagina flash 0x0802F800 (vedi
///     `validate_userpic`, che ne limita i campi).
///     CORREZIONE 2026-12-20 (dispatcher V501 riletto): `0x0B` è SET_MACRO
///     (handler 0x08006D14, salva in flash), `0x0D` SET_AUDIO_VIZ (barre musica,
///     ciclo fisso: sicuro), `0x0E` SET_SCREEN_COLOR (3 byte RGB: sicuro), `0x0F`
///     copia pagine da 56 B in RAM (0x08006E2C) senza limite sulla pagina.
///     `validate_macro_fn` limita `0x0B` e `0x0F`.
const SET_VERIFIED: &[u8] = &[0x1B, 0x65, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F];

/// `0x10` SET_FN (livello Fn, handler 0x08006AA8): vedi `validate_macro_fn`.
const SET_FN_LAYER: &[u8] = &[0x10];

/// `0x07` SET_LEDPARAM e `0x08` SET_SLEDPARAM (luci laterali): parametri LED
/// in RAM (`[cmd, mode, speed, brightness, option, r, g, b]`, bianco = FA FF FA,
/// checksum = 255 − somma payload, nel frame webapp al byte[9]). Sono i frame
/// che la webapp manda cliccando i light effect (log 2026-12-11 06:37: 6 frame
/// `00 07 01/12/03/0a/18/0b 04 04 07 fa ff fa` bloccati). Il dispatcher config
/// del V501 a 0x08013CC6 non ha un ramo per 0x07: se il firmware li ignora,
/// il pass-through non fa danni e il log lo mostra; semantica LED RAM come i
/// lighting già ammessi (stesso rischio). M1GUI li usava sulla V501
/// (`iot_driver_linux/m1gui/src/net.rs:54`, `tabs/lighting.rs`).
const SET_LED_LIGHTING: &[u8] = &[0x07, 0x08];

/// Query che la webapp invia come send_feature_report e poi legge col
/// read-back (handshake e ricariche config, log 2026-12-10 22:02–22:20: ogni
/// risposta è data di lì). Senza di esse la webapp resta su "searching
/// device": `0x8F` versione, `0x80/0x83–0x89/0x91/0x97/0xAD/0xAE` config,
/// `0xE5/0xE6` magnetism. Read-like: nessun effetto persistente osservato
/// (le tabelle cambiano solo a valle dei SET dell'utente).
const QUERY_SEEN: &[u8] = &[
    0x80, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8A, 0x8B, 0x8C, 0x8F, 0x90, 0x91, 0x97,
    0xAD, 0xAE, 0xE5, 0xE6,
];

/// `0x0A` SET_KEYMATRIX: il remap dei tasti. Catturato il 2026-12-11 come
/// frame bloccato mentre l'utente rimappava Caps→A nella webapp ufficiale
/// (41 retry identiche, 1/s — il "please wait"): `00 0a 00 <key matrix>
/// 00 00 01 00 <ck8> <hid usage LE16>` con key=3 (Caps in `KEY_NAMES`) e
/// usage 0x04 ('a'). È la webapp di riferimento a costruirlo: lo lasciamo
/// passare con verify d'eco SOFT (l'eco di 0x0A non è ancora stata osservata).
const SET_KEYMAP: &[u8] = &[0x0A];

/// `0x04` SET_PROFILE: cambio del profilo attivo (frame webapp
/// `00 04 <profilo> 00 00 00 00 00 <ck8>`, catturato il 2026-12-11 06:47 al
/// load della webapp, profilo 1). Handler V501 a 0x08013E0E via jump table
/// `tbb` dei comandi 0x00–0x0D (0x08013CE4): solo `strb` del profilo in RAM,
/// nessuna flash — come per 0x07/0x08, sbloccato per i profili della webapp.
const SET_PROFILE: &[u8] = &[0x04];

/// Impostazioni della tastiera (2026-12-19, handler V501 disassemblati dal
/// dispatcher config `0x08013CC6`; il buffer del frame ha 2 byte di header,
/// quindi `frame[k]` = `[r4 + 2 + k]`). Tutti scrivono solo nel blocco config
/// in RAM (`0x2000C064`) e alzano il flag di salvataggio (`0x200000F8 |= 4`):
///   - `0x03` SET_REPORT: `frame[2]` → `cfg[2]` (indice polling 0..6);
///   - `0x06` SET_DEBOUNCE: `frame[1]` → `cfg[9]`;
///   - `0x09` SET_KBOPTION: `frame[1]` → bit 1–2 di `cfg[4]` (sistema),
///     `frame[2]` → bit 0 di `cfg[5]` (indice Fn), `frame[3]` → `cfg[0xE3]`
///     (anti-pressione accidentale), `frame[4]` → `cfg[0xE5]` (RT stab /25),
///     `frame[5]` → bit 3 di `cfg[4]` (scambio WASD/frecce);
///   - `0x11` SET_SLEEPTIME: `frame[1..=2]` → `cfg[0x14..=0x15]`, quattro u16 da
///     `frame[8..16]` → `cfg[0x16/0x1A/0x18/0x1C]` (simmetrico al GET 0x91).
/// Nessun controllo di range nel firmware: li fa `validate_settings`.
/// `0x17` (Auto OS) non ha un ramo nel dispatcher V501: non ammesso.
const SET_SETTINGS: &[u8] = &[0x03, 0x06, 0x09, 0x11];

/// Opcode aggiuntivi ammessi via `M1C_WEB_ALLOW_EXTRA="0x03,0x66"`: per i test
/// controllati di un opcode nuovo senza ricompilare (resta tutto loggato).
/// Letto a ogni verdict: le scritture sono rare e così i test restano indipendenti.
fn extra_allowed() -> Vec<u8> {
    std::env::var("M1C_WEB_ALLOW_EXTRA")
        .ok()
        .map(|v| {
            v.split([',', ';', ' '])
                .filter(|s| !s.trim().is_empty())
                .filter_map(|s| u8::from_str_radix(s.trim().trim_start_matches("0x"), 16).ok())
                .collect()
        })
        .unwrap_or_default()
}

/// Verdetto per un frame di scrittura. Il comando si legge al byte 0, o al
/// byte 1 se il frame comincia con il report id `0x00` (come i frame da 65 B
/// della webapp).
pub fn write_verdict(frame: &[u8]) -> WriteVerdict {
    if let Some(reason) = denylist(frame) {
        return WriteVerdict::Denylisted(reason);
    }
    if let Some(reason) = validate_multi_magnetism(frame) {
        return WriteVerdict::Malformed(reason);
    }
    if let Some(reason) = validate_userpic(frame)
        .or_else(|| validate_settings(frame))
        .or_else(|| validate_keymap(frame))
        .or_else(|| validate_macro_fn(frame))
    {
        return WriteVerdict::Malformed(reason);
    }
    let cmd = match frame.first() {
        Some(0x00) => frame.get(1).copied(),
        Some(&c) => Some(c),
        None => None,
    };
    match cmd {
        Some(c)
            if SET_VERIFIED.contains(&c)
                || SET_KEYMAP.contains(&c)
                || SET_LED_LIGHTING.contains(&c)
                || SET_PROFILE.contains(&c)
                || SET_SETTINGS.contains(&c)
                || SET_FN_LAYER.contains(&c)
                || QUERY_SEEN.contains(&c)
                || extra_allowed().contains(&c) =>
        {
            WriteVerdict::Allowed
        }
        Some(_) => WriteVerdict::OutsideWhitelist,
        None => WriteVerdict::Allowed, // frame vuoto: i call-site lo scartano
    }
}

/// Validazione strutturale di `0x65` SET_MULTI_MAGNETISM (V501, handler
/// `0x080064BC`, disassemblato sul dump post-restore). Layout del frame (senza
/// report id): `[0]=0x65 [1]=sub [2]=flag [3]=indice [4]=commit [5,6]=0
/// [7]=ck [8..]=payload`. Cosa fa il firmware (nessun controllo di range):
///   - `sub` ∈ {0..=9, 0xFB, 0xFC} seleziona l'array RAM di destinazione;
///     altri valori cadono nel ramo di default e sono ignorati;
///   - `flag != 0` → pagina: scrive 14 coppie (28 B) di valori LE16 da
///     `payload`; se `indice >= 10` ignora il frame;
///   - `flag == 0` → singolo tasto: scrive 1 valore LE16 nell'array alla
///     posizione `indice`, **senza controllare il limite** (126 posizioni; da
///     128 in su scrive nell'array adiacente);
///   - `commit != 0` → segna "da salvare" (flag RAM `0x20000006/7`): il task
///     di salvataggio (`0x08007254` → `0x0800FF54`) riscrive in **flash** il
///     blocco parametri da 4 KiB. Con `commit == 0` resta in RAM.
/// Il caso d'incidente (11/12 06:23, hidraw4): pagine 0 e 1 di `sub` 0/1
/// (PRESS/LIFT) con payload tutto zero = corsa di 14 tasti azzerata. Nel log
/// W2 la webapp ufficiale NON ha mai mandato pagine 0–3 di `sub` 0/1 a zero,
/// mentre manda pagine 4 a zero (10/12 22:02, 11/12 21:29: significato non
/// chiarito, forse posizioni non popolate) e pagine zero per gli altri sub:
/// per non rompere la webapp il blocco è limitato a idx <= 3 e a sub 0/1.
pub fn validate_userpic(frame: &[u8]) -> Option<&'static str> {
    let body = strip_report_id(frame);
    match body.first() {
        // SET_USERPIC 0x0C (handler 0x0801413C, salvataggio 0x08014478).
        // `[1]`=immagine `[2]`=0xFF (blocco) `[3]`=pagina `[4]`=lunghezza
        // `[5]`=ultimo `[8..]`=RGB. Il firmware copia `[4]` byte in un buffer
        // RAM a `pagina*56` senza limiti e, con pagina 6 + ultimo, riscrive la
        // pagina flash 0x0802F800 (2 KiB, 5 immagini × 384 B) ricopiando
        // 384 B a `immagine*384` in un buffer sullo stack di 2 KiB: immagine
        // >= 5 = overflow dello stack. La modalità per tasto singolo (`[2]` !=
        // 0xFF) ha lo stesso problema con l'indice: non la ammettiamo.
        Some(0x0C) => {
            if body.len() < 8 {
                return Some("0x0C: frame troppo corto");
            }
            let (pic, mode, page, len, last) = (body[1], body[2], body[3], body[4] as usize, body[5]);
            if pic > 4 {
                return Some("0x0C: immagine > 4 (overflow dello stack nel firmware)");
            }
            if mode != 0xFF {
                return Some("0x0C: solo la scrittura a blocchi (byte 2 = 0xFF) è ammessa");
            }
            if page > 6 || len == 0 || len > 56 || page as usize * 56 + len > 384 {
                return Some("0x0C: pagina/lunghezza fuori dai 384 byte dell'immagine");
            }
            if last > 1 || (last == 1 && page != 6) {
                return Some("0x0C: flag 'ultimo' ammesso solo sulla pagina 6");
            }
            if body.len() < 8 + len {
                return Some("0x0C: payload più corto della lunghezza dichiarata");
            }
            None
        }
        // GET_USERPIC 0x8C (handler 0x080141A8): legge 64 B dalla flash a
        // 0x0802F800 + immagine*384 + pagina*64 (o 3 B per tasto): con indici
        // alti legge oltre la fine della flash (0x08040000) → hard fault.
        Some(0x8C) => {
            let pic = body.get(1).copied().unwrap_or(0);
            let mode = body.get(2).copied().unwrap_or(0);
            let page = body.get(3).copied().unwrap_or(0);
            if pic > 4 || mode != 0xFF || page > 5 {
                return Some("0x8C: solo lettura a blocchi, immagine 0..4, pagina 0..5");
            }
            None
        }
        _ => None,
    }
}

/// Keymap (2026-12-20, V501). Formato di un tasto, 4 byte: `[tipo, a, b, c]`;
/// tipo 0 = tastiera `[0, maschera modificatori, hid, hid2]` (tasto normale
/// `[0, 0, hid, 0]`, come nella flash di fabbrica), 0/0/0/0 = disattivato,
/// 1 mouse, 9 macro, 22 snap, 24 mod-tap.
///   - `0x0A` SET_KEYMATRIX (handler 0x08006C1C): `[1]`=profilo `[2]`=indice
///     (0xFF = blocco) `[3]`=pagina `[4]`=lunghezza `[5]`=salva `[6]`=layer
///     `[8..12]`=tasto. Copia i 4 byte nella tabella RAM `base + layer*512 +
///     indice*4` senza limiti; il modo a blocchi copia `[4]` byte a
///     `pagina*56`. Ammesso solo il tasto singolo con indice/layer nei limiti.
///   - `0x8A` GET_KEYMATRIX (0x080140A6): `[1]`=profilo `[2]`=0xFF `[3]`=pagina
///     `[4]`=layer → 64 B dalla **flash** a `0x08028800 + profilo*0x800 +
///     layer*0x200 + pagina*0x40` (profilo 4 = zona del livello Fn; oltre si
///     esce dalla flash → hard fault). Solo lettura a blocchi.
///
/// Con dei tasti silenziati (controller acceso, vedi `silence.rs`) ogni `0x0A`
/// dei client è rifiutato: la tabella RAM contiene voci a zero e il firmware,
/// quando salva un tasto, scrive in flash **tutta** la tabella (0x08007264).
pub fn validate_keymap(frame: &[u8]) -> Option<&'static str> {
    validate_keymap_con(frame, keymap_bloccato())
}

/// Motivo mostrato a chi prova a rimappare mentre il controller usa il keymap.
pub const MOTIVO_KEYMAP_BLOCCATO: &str =
    "il controller sta silenziando dei tasti: spegnilo prima di rimappare";

/// Vero mentre la tabella RAM del keymap contiene tasti silenziati.
static KEYMAP_BLOCCATO: AtomicBool = AtomicBool::new(false);
/// Ultimo `0x0A` con "salva" inviato: il firmware scrive la flash poco dopo, in
/// modo asincrono, e fino ad allora la tabella RAM non va toccata.
static ULTIMO_SALVATAGGIO: Mutex<Option<Instant>> = Mutex::new(None);

pub fn blocca_keymap(si: bool) {
    KEYMAP_BLOCCATO.store(si, Ordering::SeqCst);
}

pub fn keymap_bloccato() -> bool {
    KEYMAP_BLOCCATO.load(Ordering::SeqCst)
}

pub fn nota_salvataggio_keymap() {
    *ULTIMO_SALVATAGGIO.lock().unwrap() = Some(Instant::now());
}

pub fn ultimo_salvataggio_keymap() -> Option<Instant> {
    *ULTIMO_SALVATAGGIO.lock().unwrap()
}

/// Vero per un `0x0A` che chiede di salvare (con o senza report id davanti).
pub fn salva_keymap(frame: &[u8]) -> bool {
    let body = strip_report_id(frame);
    body.first() == Some(&0x0A) && body.get(5) == Some(&1)
}

/// Parte pura di [`validate_keymap`] (i test non toccano lo stato globale).
fn validate_keymap_con(frame: &[u8], bloccato: bool) -> Option<&'static str> {
    let body = strip_report_id(frame);
    let b = |i: usize| body.get(i).copied().unwrap_or(0);
    match body.first() {
        Some(0x0A) if bloccato => Some(MOTIVO_KEYMAP_BLOCCATO),
        Some(0x0A) if b(1) > 3 || b(2) > 125 || b(5) > 1 || b(6) > 3 => {
            Some("0x0A: solo tasto singolo (profilo 0..3, indice 0..125, layer 0..3)")
        }
        Some(0x8A) if b(1) > 3 || b(2) != 0xFF || b(3) > 7 || b(4) > 3 => {
            Some("0x8A: solo lettura a blocchi (profilo 0..3, pagina 0..7, layer 0..3)")
        }
        _ => None,
    }
}

/// Numero massimo di macro (come la webapp ufficiale: `maxMacro = 50`).
pub const MACRO_COUNT: u8 = 50;

/// Macro e livello Fn (V501, 2026-12-20). Nessun controllo nel firmware:
///   - `0x0B` SET_MACRO `[1]`=macro `[2]`=pagina `[3]`=lunghezza `[4]`=ultimo
///     `[8..]`=dati: copia in un buffer RAM a `pagina*56`; con "ultimo" il task
///     0x0800D904 riscrive la pagina flash `0x0802B800 + (macro/8)*0x800`
///     (256 B a `(macro%8)*256`). Macro >= 64 = scrittura sopra immagini utente
///     e **calibrazione** (0x08032000): limite a `MACRO_COUNT`.
///   - `0x8B` GET_MACRO `[1]`=macro `[2]`=pagina → 64 B dalla flash a
///     `0x0802B800 + macro*256 + pagina*64`.
///   - `0x10` SET_FN `[1]`=sistema (0 Win, 1 Mac) `[2]`=layer `[3]`=indice
///     (0xFF = blocco) `[8..12]`=tasto: scrive la tabella RAM del sistema a
///     `indice*4` e alza il salvataggio. Ammesso solo il tasto singolo.
///   - `0x90` GET_FN `[1]`=sistema `[2]`=layer `[3]`=0xFF `[4]`=pagina → 64 B a
///     `0x0802A800 + sistema*0x400 + layer*0x200 + pagina*64`.
///   - `0x0F` (0x08006E2C) copia 14 parole a `pagina*56` in RAM: pagina <= 6.
pub fn validate_macro_fn(frame: &[u8]) -> Option<&'static str> {
    let body = strip_report_id(frame);
    let b = |i: usize| body.get(i).copied().unwrap_or(0);
    match body.first() {
        Some(0x0B) => {
            let (idx, page, len, last) = (b(1), b(2) as usize, b(3) as usize, b(4));
            if idx >= MACRO_COUNT {
                Some("0x0B: indice macro oltre il limite (sovrascriverebbe la calibrazione)")
            } else if page > 4 || len == 0 || len > 56 || page * 56 + len > 280 || last > 1 {
                Some("0x0B: pagina 0..4, lunghezza 1..56, flag ultimo 0/1")
            } else {
                None
            }
        }
        Some(0x8B) if b(1) >= MACRO_COUNT || b(2) > 3 => Some("0x8B: macro 0..49, pagina 0..3"),
        Some(0x10) if b(1) > 1 || b(2) > 1 || b(3) > 125 => {
            Some("0x10: solo tasto singolo (sistema 0..1, layer 0..1, indice 0..125)")
        }
        Some(0x90) if b(1) > 1 || b(2) > 1 || b(3) != 0xFF || b(4) > 7 => {
            Some("0x90: solo lettura a blocchi (sistema 0..1, layer 0..1, pagina 0..7)")
        }
        Some(0x0F) if b(2) > 6 => Some("0x0F: pagina oltre 6 (scrittura RAM senza limiti)"),
        _ => None,
    }
}

/// Range delle impostazioni (vedi `SET_SETTINGS`): il firmware non li controlla.
pub fn validate_settings(frame: &[u8]) -> Option<&'static str> {
    let body = strip_report_id(frame);
    let b = |i: usize| body.get(i).copied().unwrap_or(0);
    match body.first() {
        Some(0x03) if b(1) != 0 || b(2) > 6 => Some("0x03: indice polling 0..6 (byte 1 = 0)"),
        Some(0x06) if b(1) > 10 => Some("0x06: debounce 0..10"),
        Some(0x09) if b(1) > 3 || b(2) > 1 || b(3) > 1 || b(4) > 5 || b(5) > 1 => {
            Some("0x09: opzioni fuori range (sistema 0..3, Fn 0..1, anti-pressione 0..1, RT stab 0..5, WASD 0..1)")
        }
        Some(0x11) => {
            let u16_at = |i: usize| u16::from(b(i)) | (u16::from(b(i + 1)) << 8);
            if [8, 10, 12, 14].iter().any(|&i| u16_at(i) > 18 * 60 * 60) {
                Some("0x11: tempi di spegnimento oltre 18 h")
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn validate_multi_magnetism(frame: &[u8]) -> Option<&'static str> {
    let body = strip_report_id(frame);
    if body.first() != Some(&0x65) {
        return None;
    }
    // Header (8 B) + almeno il primo valore del payload.
    if body.len() < 10 {
        return Some("0x65: frame troppo corto (< 10 byte)");
    }
    let (sub, flag, idx) = (body[1], body[2], body[3]);
    if !(sub <= 9 || sub == 0xFB || sub == 0xFC) {
        return Some("0x65: sub-comando sconosciuto (solo 0..=9, 0xFB, 0xFC)");
    }
    if flag == 0 {
        if idx >= 126 {
            return Some("0x65: indice tasto >= 126 (il firmware non controlla il limite)");
        }
    } else {
        if idx >= 10 {
            return Some("0x65: pagina >= 10 (il firmware ignora il frame)");
        }
        if sub <= 1 && idx <= 3 {
            let payload = &body[8..body.len().min(8 + 28)];
            if payload.iter().all(|&b| b == 0) {
                return Some(
                    "0x65: pagina PRESS/LIFT a zero (azzera la corsa di 14 tasti; incidente 2026-12-11)",
                );
            }
        }
    }
    None
}

/// Toglie l'eventuale report id `0x00` iniziale (i frame della webapp lo
/// portano, l'eco del firmware no).
fn strip_report_id(frame: &[u8]) -> &[u8] {
    match frame {
        [0x00, rest @ ..] => rest,
        _ => frame,
    }
}

/// Prefisso comune tra `sent` ed `echo`, entrambi privati dell'eventuale
/// report id `0x00` iniziale (il display della verify usa questo).
pub fn echo_prefix(sent: &[u8], echo: &[u8]) -> usize {
    equal_prefix(strip_report_id(sent), strip_report_id(echo))
}

/// `true` se `echo` è la ri-trasmissione di `sent` fatta dal firmware dopo un
/// SET accettato. L'eco osservata nel log W2 ripete il frame senza il report
/// id (a volte preceduta da un report id `0x00` nella lettura): si confronta
/// almeno l'intero header da 8 byte (cmd, sub, flag, page/key, commit, 0, 0,
/// checksum).
pub fn echo_matches(sent: &[u8], echo: &[u8]) -> bool {
    let body = strip_report_id(sent);
    let got = strip_report_id(echo);
    body.len() >= 8 && got.len() >= 8 && equal_prefix(body, got) >= 8
}

/// Chiave di rate-limit per un report di input: primi due byte (distingue gli
/// heartbeat `05 0f` dai report live `05 1b …`, così i secondi non vengono
/// ingoiati dal limite pensato per i primi).
pub fn input_rl_key(data: &[u8]) -> u16 {
    let a = data.first().copied().unwrap_or(0) as u16;
    let b = data.get(1).copied().unwrap_or(0) as u16;
    (a << 8) | b
}

/// Numero di byte iniziali uguali tra due frame (per la correlazione send→read).
pub fn equal_prefix(a: &[u8], b: &[u8]) -> usize {
    a.iter().zip(b.iter()).take_while(|(x, y)| x == y).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn denylist_blocca_i_comandi_distruttivi() {
        // BOOT_ENTRY con magic del vecchio driver.
        let boot = [0x7F, 0x55, 0xAA, 0x55, 0xAA];
        assert!(denylist(&boot).is_some());
        // FACTORY_RESET anche senza magic.
        let mut fr = vec![0x7F_u8; 64];
        fr[1] = 0x01;
        assert!(denylist(&fr).is_some());
        for cmd in [0xAC_u8, 0x1C, 0x1E, 0xEC, 0x30, 0x31, 0x12] {
            let mut frame = vec![0_u8; 64];
            frame[0] = cmd;
            assert!(denylist(&frame).is_some(), "{cmd:#04x} doveva essere bloccato");
        }
        // Output report senza report id: comando al byte 1.
        let mut out = vec![0_u8; 64];
        out[1] = 0xAC;
        assert!(denylist(&out).is_some());
    }

    #[test]
    fn denylist_consentisce_le_scritture_ordinate() {
        for cmd in [0x1B_u8, 0x0A, 0x0B, 0x89, 0x8F, 0x87, 0xE5] {
            let mut frame = vec![0_u8; 64];
            frame[0] = cmd;
            assert!(denylist(&frame).is_none(), "{cmd:#04x} doveva passare");
        }
        // Un SET il cui primo byte di payload coincide con un opcode vietato
        // NON deve essere bloccato (la denylist guarda solo il comando).
        let mut frame = vec![0_u8; 64];
        frame[0] = 0x1B;
        frame[1] = 0x1C;
        assert!(denylist(&frame).is_none());
        assert!(denylist(&[]).is_none());
    }

    #[test]
    fn equal_prefix_confronta_dal_primo_byte() {
        assert_eq!(equal_prefix(&[1, 2, 3], &[1, 2, 4]), 2);
        assert_eq!(equal_prefix(&[1, 2], &[1, 2, 3]), 2);
        assert_eq!(equal_prefix(&[], &[1]), 0);
    }

    #[test]
    fn write_verdict_whitelist_scritture_ordinate() {
        // I SET provati passano: 0x65 magnetism, 0x1B marker, lighting.
        // (0x0B a lunghezza zero è rifiutato da validate_macro_fn: vedi il suo test)
        for cmd in [0x65_u8, 0x1B, 0x0D, 0x0E, 0x0F] {
            let mut frame = vec![0_u8; 64];
            frame[0] = cmd;
            assert_eq!(write_verdict(&frame), WriteVerdict::Allowed, "{cmd:#04x}");
            // E anche nella forma con report id iniziale (frame da 65 B).
            let mut with_rid = vec![0x00_u8];
            with_rid.extend_from_slice(&frame);
            assert_eq!(write_verdict(&with_rid), WriteVerdict::Allowed);
        }
        // Le query dell'handshake (mandate come send dalla webapp) passano:
        // senza di esse la webapp resta su "searching device".
        for cmd in [0x80_u8, 0x87, 0x8F, 0x91, 0x97, 0xAD, 0xAE, 0xE5, 0xE6] {
            let mut frame = vec![0_u8; 65];
            frame[1] = cmd;
            assert_eq!(write_verdict(&frame), WriteVerdict::Allowed, "{cmd:#04x}");
        }
        // Il keymap catturato dalla webapp ufficiale (remap Caps→A del
        // 2026-12-11) passa, ed è consentito anche nella forma con rid.
        let keymap = [0x00, 0x0a, 0x00, 0x03, 0x00, 0x00, 0x01, 0x00, 0xf1, 0x00, 0x04];
        assert_eq!(write_verdict(&keymap), WriteVerdict::Allowed);
    }

    #[test]
    fn write_verdict_blocca_quello_sconosciuto_e_il_catastrofico() {
        // Opcode SET non ancora analizzati: fuori whitelist. (Il keymap 0x0A
        // dal 2026-12-11 passa: frame catturato dalla webapp ufficiale.)
        for cmd in [0x7A_u8, 0x7B, 0xEE] {
            let mut frame = vec![0_u8; 64];
            frame[0] = cmd;
            assert_eq!(
                write_verdict(&frame),
                WriteVerdict::OutsideWhitelist,
                "{cmd:#04x}"
            );
        }
        // La denylist vince sempre sulla whitelist.
        assert!(matches!(
            write_verdict(&[0x7F, 0x55, 0xAA, 0x55, 0xAA]),
            WriteVerdict::Denylisted(_)
        ));
        let mut cal = vec![0_u8; 64];
        cal[0] = 0x1C;
        assert!(matches!(
            write_verdict(&cal),
            WriteVerdict::Denylisted(_)
        ));
    }

    #[test]
    fn write_verdict_extra_da_env() {
        std::env::set_var("M1C_WEB_ALLOW_EXTRA", "0x66");
        assert_eq!(write_verdict(&[0x66, 0x00]), WriteVerdict::Allowed);
        assert_eq!(write_verdict(&[0x00, 0x66, 0x01]), WriteVerdict::Allowed);
        assert_eq!(write_verdict(&[0x17, 0x00]), WriteVerdict::OutsideWhitelist);
        // 0x04 SET_PROFILE è in whitelist dal 2026-12-11 (profili webapp);
        // 0x05 resta fuori.
        assert_eq!(write_verdict(&[0x04, 0x00]), WriteVerdict::Allowed);
        assert_eq!(write_verdict(&[0x05, 0x00]), WriteVerdict::OutsideWhitelist);
        std::env::remove_var("M1C_WEB_ALLOW_EXTRA");
    }

    #[test]
    fn echo_matches_riconosce_leco_osservata() {
        // Frame SET per-tasto reale del log W2 (Win LIFT 260)…
        let sent = vec![0x00, 0x65, 0x01, 0x00, 0x0b, 0x01, 0x00, 0x00, 0x8d, 0x04, 0x01];
        // …eco pura senza report id (forma vista con rid 0x65).
        let echo = [0x65_u8, 0x01, 0x00, 0x0b, 0x01, 0x00, 0x00, 0x8d, 0x04, 0x01];
        assert!(echo_matches(&sent, &echo));
        // …eco preceduta dal report id 0x00 (forma vista con rid 0xE5).
        let echo_rid = [0x00_u8]
            .iter()
            .chain(echo.iter())
            .copied()
            .collect::<Vec<u8>>();
        assert!(echo_matches(&sent, &echo_rid));
        // Frame paginato (flag=1) con pagina e checksum diversi.
        let page = [0x00, 0x65, 0x00, 0x01, 0x02, 0x00, 0x00, 0x00, 0x97, 0x1e, 0x00];
        let echo_page = [0x65_u8, 0x00, 0x01, 0x02, 0x00, 0x00, 0x00, 0x97, 0x1e, 0x00];
        assert!(echo_matches(&page, &echo_page));
        // Mismatch: sub cambiato o eco troppo corta o vuota.
        assert!(!echo_matches(&sent, &[0x65, 0x02, 0x00, 0x0b, 0x01, 0, 0, 0x8d, 4, 1]));
        assert!(!echo_matches(&sent, &[0x65, 0x01]));
        assert!(!echo_matches(&sent, &[]));
    }

    fn frame65(sub: u8, flag: u8, idx: u8, commit: u8, payload: &[u8]) -> Vec<u8> {
        let mut f = vec![0_u8; 65]; // report id 0 + 64 B come i frame webapp
        f[1] = 0x65;
        f[2] = sub;
        f[3] = flag;
        f[4] = idx;
        f[5] = commit;
        f[9..9 + payload.len()].copy_from_slice(payload);
        f
    }

    #[test]
    fn validate_0x65_blocca_la_pagina_press_lift_a_zero() {
        // Incidente 2026-12-11: pagina PRESS/LIFT con payload vuoto.
        for sub in [0_u8, 1] {
            let f = frame65(sub, 1, 0, 0, &[]);
            assert!(validate_multi_magnetism(&f).is_some(), "sub {sub}");
            assert!(matches!(write_verdict(&f), WriteVerdict::Malformed(_)));
        }
        // Pagina con valori veri (0x001e / 0x01a4 come nel log W2): passa.
        let ok = frame65(0, 1, 0, 0, &[0x1e, 0x00, 0xa4, 0x01]);
        assert!(validate_multi_magnetism(&ok).is_none());
        assert_eq!(write_verdict(&ok), WriteVerdict::Allowed);
        // Pagine a zero per altri sub (4/5 nel log della webapp): legittime.
        assert!(validate_multi_magnetism(&frame65(4, 1, 0, 0, &[])).is_none());
        // La webapp ufficiale manda pagina 4 a zero per sub 0/1: non toccata.
        assert!(validate_multi_magnetism(&frame65(0, 1, 4, 0, &[])).is_none());
        assert!(validate_multi_magnetism(&frame65(0xFB, 1, 0, 0, &[])).is_none());
    }

    #[test]
    fn validate_0x65_controlla_limiti_che_il_firmware_non_controlla() {
        // Singolo tasto: indice <= 125 ok, >= 126 sporge dall'array.
        assert!(validate_multi_magnetism(&frame65(0, 0, 125, 0, &[1, 0])).is_none());
        assert!(validate_multi_magnetism(&frame65(0, 0, 126, 0, &[1, 0])).is_some());
        assert!(validate_multi_magnetism(&frame65(0, 0, 255, 0, &[1, 0])).is_some());
        // Pagina: il firmware ignora >= 10, il driver non la inoltra.
        assert!(validate_multi_magnetism(&frame65(2, 1, 9, 0, &[1])).is_none());
        assert!(validate_multi_magnetism(&frame65(2, 1, 10, 0, &[1])).is_some());
        // Sub sconosciuto e frame troppo corto.
        assert!(validate_multi_magnetism(&frame65(0x0A, 0, 0, 0, &[1, 0])).is_some());
        assert!(validate_multi_magnetism(&[0x00, 0x65, 0, 0]).is_some());
        // Altri opcode: non di competenza.
        assert!(validate_multi_magnetism(&[0x1B, 1, 0, 0]).is_none());
    }

    #[test]
    fn input_rl_key_distingue_heartbeat_da_live() {
        assert_ne!(input_rl_key(&[0x05, 0x0f]), input_rl_key(&[0x05, 0x1b]));
        assert_eq!(input_rl_key(&[0x05, 0x0f]), input_rl_key(&[0x05, 0x0f, 0xaa]));
        assert_eq!(input_rl_key(&[]), 0);
    }

    #[test]
    fn render_produce_jsonl_valido() {
        let rec = Record {
            dir: "send",
            path: "/dev/hidraw\"8\"".to_string(),
            data: vec![0x1B, 0x00, 0x2D],
            note: Some("nota \"con\" virgolette\ne a capo".into()),
            extra: vec![("equal_prefix", "64".into())],
        };
        let line = render(&rec);
        assert!(line.starts_with("{\"ts\":\"20"));
        assert!(line.contains("\"dir\":\"send\""));
        assert!(line.contains("\"cmd\":\"0x1b SET_MAGNETISM_REPORT\""));
        assert!(line.contains("\"data\":\"1b002d\""));
        assert!(line.contains("\\\"con\\\""));
        assert!(line.contains("\\n"));
        assert!(line.contains("\"equal_prefix\":\"64\""));
        assert_eq!(line.matches('"').count() % 2, 0, "virgolette bilanciate");
    }

    #[test]
    fn open_at_scrive_sul_file() {
        let dir = std::env::temp_dir().join(format!("m1c-web-test-{}", std::process::id()));
        let path = dir.join("web-traffic.jsonl");
        let _ = std::fs::remove_file(&path);
        {
            let log = TrafficLog::open_at(path.clone());
            log.log("send", "/dev/hidrawX", &[0x8F, 0x00], None);
        } // drop chiude il canale: il thread svuota ed esce
        for _ in 0..50 {
            if path.exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let contents = std::fs::read_to_string(&path).expect("file traffic log");
        assert!(contents.contains("\"dir\":\"send\""));
        assert!(contents.contains("\"cmd\":\"0x8f GET_USB_VERSION\""));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn userpic_solo_frame_sicuri() {
        let frame = |pic: u8, mode: u8, page: u8, len: u8, last: u8| {
            let mut f = vec![0_u8; 64];
            f[..6].copy_from_slice(&[0x0C, pic, mode, page, len, last]);
            f
        };
        assert_eq!(write_verdict(&frame(0, 0xFF, 0, 56, 0)), WriteVerdict::Allowed);
        assert_eq!(write_verdict(&frame(4, 0xFF, 6, 42, 1)), WriteVerdict::Allowed);
        for bad in [
            frame(5, 0xFF, 0, 56, 0),  // immagine fuori range
            frame(0, 3, 0, 3, 0),      // modalità per tasto singolo
            frame(0, 0xFF, 7, 56, 0),  // pagina oltre
            frame(0, 0xFF, 6, 56, 1),  // 6*56+56 > 384
            frame(0, 0xFF, 2, 0, 0),   // lunghezza zero
            frame(0, 0xFF, 3, 56, 1),  // 'ultimo' non sulla pagina 6
        ] {
            assert!(matches!(write_verdict(&bad), WriteVerdict::Malformed(_)), "{:?}", &bad[..6]);
        }
        // forma con report id
        let mut rid = vec![0_u8];
        rid.extend_from_slice(&frame(1, 0xFF, 6, 42, 1));
        assert_eq!(write_verdict(&rid), WriteVerdict::Allowed);
        // lettura 0x8C
        assert_eq!(write_verdict(&[0x8C, 0, 0xFF, 5]), WriteVerdict::Allowed);
        assert!(matches!(write_verdict(&[0x8C, 9, 0xFF, 0]), WriteVerdict::Malformed(_)));
        assert!(matches!(write_verdict(&[0x8C, 0, 0xFF, 6]), WriteVerdict::Malformed(_)));
        assert!(matches!(write_verdict(&[0x8C, 0, 3, 0]), WriteVerdict::Malformed(_)));
    }

    #[test]
    fn keymap_solo_frame_sicuri() {
        // scrittura di un tasto: Caps (3) → A, formato [0, 0, hid, 0]
        let ok = [0x0A, 0, 3, 0, 0, 1, 0, 0, 0, 0, 0x04, 0];
        assert_eq!(write_verdict(&ok), WriteVerdict::Allowed);
        for bad in [
            [0x0A, 4, 3, 0, 0, 1, 0, 0, 0, 0, 4, 0],    // profilo
            [0x0A, 0, 0xFF, 0, 56, 1, 0, 0, 0, 0, 4, 0], // modo a blocchi
            [0x0A, 0, 126, 0, 0, 1, 0, 0, 0, 0, 4, 0],  // indice
            [0x0A, 0, 3, 0, 0, 1, 4, 0, 0, 0, 4, 0],    // layer
            [0x0A, 0, 3, 0, 0, 2, 0, 0, 0, 0, 4, 0],    // flag salva
        ] {
            assert!(matches!(write_verdict(&bad), WriteVerdict::Malformed(_)), "{bad:?}");
        }
        // forma con report id
        assert!(matches!(write_verdict(&[0x00, 0x0A, 0, 0xFF, 0, 56, 1, 0]), WriteVerdict::Malformed(_)));
        // Con dei tasti silenziati ogni 0x0A è rifiutato, le letture no.
        assert_eq!(validate_keymap_con(&ok, false), None);
        assert_eq!(validate_keymap_con(&ok, true), Some(MOTIVO_KEYMAP_BLOCCATO));
        assert_eq!(validate_keymap_con(&[0x00, 0x0A, 0, 3, 0, 0, 0, 0, 0], true), Some(MOTIVO_KEYMAP_BLOCCATO));
        assert_eq!(validate_keymap_con(&[0x8A, 0, 0xFF, 0, 0], true), None);
        assert!(salva_keymap(&ok));
        assert!(!salva_keymap(&[0x00, 0x0A, 0, 3, 0, 0, 0, 0, 0]));
        assert!(!salva_keymap(&[0x8A, 0, 0xFF, 0, 0, 1]));
        // lettura 0x8A
        assert_eq!(write_verdict(&[0x8A, 3, 0xFF, 7, 3]), WriteVerdict::Allowed);
        assert_eq!(write_verdict(&[0x00, 0x8A, 0, 0xFF, 0, 0]), WriteVerdict::Allowed);
        for bad in [[0x8A, 4, 0xFF, 0, 0], [0x8A, 0, 3, 0, 0], [0x8A, 0, 0xFF, 8, 0], [0x8A, 0, 0xFF, 0, 4]] {
            assert!(matches!(write_verdict(&bad), WriteVerdict::Malformed(_)), "{bad:?}");
        }
    }

    #[test]
    fn macro_e_fn_solo_frame_sicuri() {
        let mac = |idx: u8, page: u8, len: u8, last: u8| {
            let mut f = vec![0_u8; 64];
            f[..5].copy_from_slice(&[0x0B, idx, page, len, last]);
            f
        };
        assert_eq!(write_verdict(&mac(0, 0, 56, 0)), WriteVerdict::Allowed);
        assert_eq!(write_verdict(&mac(49, 4, 56, 1)), WriteVerdict::Allowed);
        for bad in [mac(50, 0, 56, 1), mac(200, 0, 56, 1), mac(0, 5, 56, 1), mac(0, 0, 0, 0), mac(0, 0, 57, 0), mac(0, 0, 56, 2)] {
            assert!(matches!(write_verdict(&bad), WriteVerdict::Malformed(_)), "{:?}", &bad[..5]);
        }
        assert_eq!(write_verdict(&[0x8B, 49, 3]), WriteVerdict::Allowed);
        assert!(matches!(write_verdict(&[0x8B, 50, 0, 0]), WriteVerdict::Malformed(_)));
        assert!(matches!(write_verdict(&[0x8B, 0, 4, 0]), WriteVerdict::Malformed(_)));
        // livello Fn
        assert_eq!(write_verdict(&[0x10, 1, 0, 9, 0, 0, 0, 0, 3, 0, 0xe9, 0]), WriteVerdict::Allowed);
        for bad in [[0x10, 2, 0, 9, 0], [0x10, 0, 2, 9, 0], [0x10, 0, 0, 0xFF, 0], [0x10, 0, 0, 126, 0]] {
            assert!(matches!(write_verdict(&bad), WriteVerdict::Malformed(_)), "{bad:?}");
        }
        assert_eq!(write_verdict(&[0x90, 1, 1, 0xFF, 7]), WriteVerdict::Allowed);
        assert!(matches!(write_verdict(&[0x90, 0, 0, 0xFF, 8]), WriteVerdict::Malformed(_)));
        assert!(matches!(write_verdict(&[0x90, 0, 0, 3, 0]), WriteVerdict::Malformed(_)));
        // 0x0F
        assert!(matches!(write_verdict(&[0x0F, 0, 7, 0]), WriteVerdict::Malformed(_)));
        assert_eq!(write_verdict(&[0x0F, 0, 6, 0]), WriteVerdict::Allowed);
    }

    #[test]
    fn impostazioni_con_range() {
        assert_eq!(write_verdict(&[0x03, 0, 3]), WriteVerdict::Allowed);
        assert!(matches!(write_verdict(&[0x03, 0, 7]), WriteVerdict::Malformed(_)));
        assert_eq!(write_verdict(&[0x06, 5]), WriteVerdict::Allowed);
        assert!(matches!(write_verdict(&[0x06, 11]), WriteVerdict::Malformed(_)));
        assert_eq!(write_verdict(&[0x09, 1, 0, 1, 2, 1]), WriteVerdict::Allowed);
        assert!(matches!(write_verdict(&[0x09, 4, 0, 0, 0, 0]), WriteVerdict::Malformed(_)));
        assert!(matches!(write_verdict(&[0x09, 0, 0, 0, 6, 0]), WriteVerdict::Malformed(_)));
        let mut sleep = vec![0x11_u8, 0, 0, 0, 0, 0, 0, 0, 0x78, 0, 0x78, 0, 0x0C, 3, 0x0C, 3];
        assert_eq!(write_verdict(&sleep), WriteVerdict::Allowed);
        sleep[9] = 0xFF; // 65400 s
        assert!(matches!(write_verdict(&sleep), WriteVerdict::Malformed(_)));
        // Auto OS 0x17: nessun ramo nel firmware V501, resta fuori whitelist.
        assert_eq!(write_verdict(&[0x17, 1]), WriteVerdict::OutsideWhitelist);
    }
}