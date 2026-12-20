// Codifica e decodifica dei comandi della MonsGeek M1 V5 TMR ISO (dev id 4211)
// secondo ui/PROTOCOLLO.md.
//
// Modulo ES puro: nessuna dipendenza, nessun DOM, nessuna I/O, funzioni pure.
// I frame prodotti NON contengono report id ne' checksum: il trasporto (backend)
// li aggiunge in base al campo `checksum` ("bit7" / "bit8").
//   - query  -> { op: "query", frame: number[], checksum: "bit7" }
//   - set    -> { op: "set",   frame: number[], checksum: "bit7" | "bit8" }
// I decoder accettano array o Uint8Array della risposta (64 B, report id gia'
// tolto); per il magnetismo (0xE5) i dati partono da resp[0], quindi si
// concatenano le pagine da 64 B.

// ---------------------------------------------------------------------------
// Costanti
// ---------------------------------------------------------------------------

export const OP = {
  GET_USB_VERSION: 0x8F,
  GET_FEATURE_LIST: 0xE6,
  GET_PROFILE: 0x84,
  SET_PROFILE: 0x04,
  GET_LEDPARAM: 0x87,
  SET_LEDPARAM: 0x07,
  GET_MULTI_MAGNETISM: 0xE5,
  SET_MULTI_MAGNETISM: 0x65,
  SET_MAGNETISM_REPORT: 0x1B,
  SET_KEYMATRIX: 0x0A,
  GET_KEYMATRIX: 0x8A,
  SET_MACRO: 0x0B,
  GET_MACRO: 0x8B,
  SET_FN: 0x10,
  GET_FN: 0x90,
  GET_REPORT: 0x83,
  GET_DEBOUNCE: 0x86,
  GET_KBOPTION: 0x89,
  GET_SLEEPTIME: 0x91,
  GET_AUTOOS: 0x97,
  SET_REPORT: 0x03,
  SET_DEBOUNCE: 0x06,
  SET_KBOPTION: 0x09,
  SET_SLEEPTIME: 0x11,
  SET_USERPIC: 0x0C,
  GET_USERPIC: 0x8C,
};

export const SUB = {
  PRESS: 0,
  LIFT: 1,
  RT_PRESS: 2,
  RT_LIFT: 3,
  DKS_TRAVEL: 4,
  MT_TIME: 5,
  BOTTOM_DEADZONE: 6,
  KEY_MODE: 7,
  DKS_MODES_SET: 8,
  SNAP_PARTNER: 9,
  DKS_MODES: 10,
  TOP_DEADZONE: 0xFB,
  SWITCH_TYPE: 0xFC,
};

export const KEY_MODE = {
  normal: 0,
  dks: 2,
  mt: 3,
  tgl_hold: 4,
  tgl_dots: 5,
  snap: 7,
};

// Modalita' luci nell'ordine della webapp ufficiale (PROTOCOLLO.md).
// - key: chiave camelCase (usata come chiave i18n per il nome)
// - options: chiavi i18n delle opzioni, indice = valore di option inviato;
//   null = nessun-optioni; le celle null sono buchi (es. Onda: option 2/3)
// - color: false per neon (solo arcobaleno), userPicture e off
// Le modalita' 22 e 21 sono marcate "fase 2" nella specifica.
export const LIGHT_MODES = [
  { id: 1, key: "alwaysOn", options: null, color: true },
  { id: 18, key: "meteor", options: null, color: true },
  { id: 2, key: "breathe", options: null, color: true },
  { id: 5, key: "ripple", options: null, color: true },
  { id: 8, key: "keyReaction", options: null, color: true },
  { id: 7, key: "snake", options: ["snakeZigZag", "snakeSpiral"], color: true },
  { id: 6, key: "rain", options: null, color: true },
  { id: 3, key: "neon", options: null, color: false },
  { id: 4, key: "wave", options: [null, null, "waveDown", "waveUp"], color: true },
  { id: 24, key: "fireworks", options: ["fireworksRight", "fireworksLeft"], color: true },
  { id: 11, key: "kaleidoscope", options: ["kaleidoOutward", "kaleidoInward"], color: true },
  { id: 15, key: "circularWave", options: ["circleCcw", "circleCw"], color: true },
  { id: 12, key: "linearWave", options: null, color: true },
  { id: 23, key: "train", options: null, color: true },
  { id: 10, key: "sinusoid", options: null, color: true },
  { id: 17, key: "rainFromTop", options: null, color: true },
  { id: 16, key: "dazzle", options: null, color: true },
  { id: 19, key: "reverseReaction", options: null, color: true },
  { id: 9, key: "convergence", options: null, color: true },
  { id: 14, key: "laser", options: null, color: true },
  { id: 13, key: "userPicture", options: ["userPicture1", "userPicture2", "userPicture3", "userPicture4", "userPicture5"], color: false },
  { id: 22, key: "musicSync", options: null, color: true },
  { id: 21, key: "screenColor", options: null, color: true },
  { id: 0, key: "off", options: null, color: false },
];

export const REPORT_RATES = [8000, 4000, 2000, 1000, 500, 250, 125];

export const TRAVEL_LIMITS = {
  travel: { min: 0.1, max: 3.3, step: 0.01, def: 2 },
  deadzone: { min: 0, max: 1, step: 0.01, def: 0.3 },
  rt: { min: 0.01, max: 2, step: 0.01 },
};

// Colori predefiniti: opt basso = 0..6 (PROTOCOLLO.md).
const PRESET_COLORS = [
  "#ff0000", // 0 rosso
  "#ff8000", // 1 arancio
  "#ffff00", // 2 giallo
  "#00ff00", // 3 verde
  "#00ffff", // 4 ciano
  "#0000ff", // 5 blu
  "#ff00ff", // 6 viola
];

// Nibble basso di opt -> kind di colore.
const COLOR_RAINBOW = 8;
const COLOR_CUSTOM = 7;

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

const round3 = (v) => Math.round(v * 1000) / 1000;

function assertInt(name, v, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new Error(`${name} deve essere un intero in ${min}..${max}, ricevuto: ${v}`);
  }
  return v;
}

function needBytes(r, n, what) {
  const len = Array.isArray(r) || r instanceof Uint8Array ? r.length : -1;
  if (len < n) {
    throw new Error(`${what}: risposta non valida (lunghezza ${len}, servono almeno ${n} byte)`);
  }
}

function query(opcode, ...rest) {
  return { op: "query", frame: [opcode, ...rest], checksum: "bit7" };
}

function setFrame(opcode, body, checksum) {
  const frame = [opcode, ...body];
  if (frame.length > 64) {
    throw new Error(`frame troppo lungo (${frame.length} byte, massimo 64)`);
  }
  return { op: "set", frame, checksum };
}

function parseRgb(rgb) {
  if (typeof rgb !== "string") {
    throw new Error(`rgb deve essere una stringa "#rrggbb", ricevuto: ${rgb}`);
  }
  const m = /^#?([0-9a-fA-F]{6})$/.exec(rgb);
  if (!m) throw new Error(`rgb non valido (${rgb}), atteso "#rrggbb"`);
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF];
}

function rgbToHex(r, g, b) {
  return "#" + [r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Bianco puro FFFFFF viaggia come FAFFFA (e FAFFFA letto = bianco).
function rgbBytesForWire(r, g, b) {
  if (r === 0xFF && g === 0xFF && b === 0xFF) return [0xFA, 0xFF, 0xFA];
  return [r, g, b];
}

function rgbFromWire(r, g, b) {
  if (r === 0xFA && g === 0xFF && b === 0xFA) return "#ffffff";
  return rgbToHex(r, g, b);
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

export function qUsbVersion() {
  return query(OP.GET_USB_VERSION);
}

export function qFeatureList() {
  return query(OP.GET_FEATURE_LIST);
}

export function qProfile() {
  return query(OP.GET_PROFILE);
}

export function qLedParam() {
  return query(OP.GET_LEDPARAM);
}

export function qReportRate() {
  return query(OP.GET_REPORT);
}

export function qDebounce() {
  return query(OP.GET_DEBOUNCE);
}

export function qKbOption() {
  return query(OP.GET_KBOPTION);
}

export function qSleepTime() {
  return query(OP.GET_SLEEPTIME);
}

export function qAutoOs() {
  return query(OP.GET_AUTOOS);
}

// Subs di corsa a 16 bit: 4 pagine da 64 B (128 valori u16 LE).
const U16_SUBS = new Set([0, 1, 2, 3, 4, 6]);
// Subs a 8 bit: 2 pagine da 64 B (128 valori u8).
const U8_SUBS = new Set([5, 7, 9, 0xFB, 0xFC]);

function magnetismPageCount(sub) {
  if (sub === 10) return 8; // DKS modi: 4 blocchi da 128 B
  if (U8_SUBS.has(sub)) return 2;
  if (U16_SUBS.has(sub)) return 4;
  throw new Error(`sub non valido per la lettura del magnetismo: ${sub}`);
}

// Array di query [0xE5, sub, 1, pagina], una per pagina.
export function qMagnetismPages(sub) {
  const pages = magnetismPageCount(sub);
  const out = [];
  for (let p = 0; p < pages; p++) {
    out.push(query(OP.GET_MULTI_MAGNETISM, sub, 1, p));
  }
  return out;
}

// Calibrazione della corsa, SOLA LETTURA (0xE5, 4 pagine da 64 B, u16 LE):
//   - sub 0xFE: corsa del tasto IN QUEL MOMENTO (circa 700 premuto a fondo,
//     visto dal vivo): chi mostra l'avanzamento deve tenere il massimo per tasto.
//     Il firmware salva il valore "premuto" solo se la corsa supera 500
//     (0x0800DC60), quindi la soglia è 500 (il driver open source usa 300);
//   - sub 0xFF: valore magnetico letto ora per ogni tasto (circa 1800 a riposo,
//     scende premendo); 0xFE resta alla corsa massima vista anche fuori calibrazione.
// I comandi di calibrazione (0x1C/0x1E) NON sono qui: li esegue il driver
// (op WebSocket calibration_start / calibration_finish), sempre in ordine.
export const CAL_SUB = { PROGRESS: 0xFE, REST: 0xFF };
export const CAL_DONE_THRESHOLD = 500;

export function qCalibration(sub) {
  if (sub !== CAL_SUB.PROGRESS && sub !== CAL_SUB.REST) {
    throw new Error(`qCalibration: sub deve essere 0xFE o 0xFF, ricevuto: ${sub}`);
  }
  const out = [];
  for (let p = 0; p < 4; p++) out.push(query(OP.GET_MULTI_MAGNETISM, sub, 1, p));
  return out;
}

/** 4 pagine concatenate (256 B) → 128 valori u16. */
export function decCalibration(bytes) {
  const len = bytes?.length ?? -1;
  if (len !== 256) throw new Error(`decCalibration: attesi 256 byte, ricevuti ${len}`);
  const out = new Array(128);
  for (let i = 0; i < 128; i++) out[i] = bytes[2 * i] | (bytes[2 * i + 1] << 8);
  return out;
}

// ---------------------------------------------------------------------------
// Decoder
// ---------------------------------------------------------------------------

export function decUsbVersion(r) {
  needBytes(r, 9, "decUsbVersion");
  return {
    deviceId: r[1] | (r[2] << 8),
    fw: (r[8] << 8) | r[7],
  };
}

export function decFeatureList(r) {
  needBytes(r, 4, "decFeatureList");
  if (r[1] !== 0xAA) {
    return { supported: false, precision: null, multiplier: null, gamepad: false };
  }
  const precision = r[2];
  const multiplier = [100, 200, 1000][precision];
  if (multiplier === undefined) {
    throw new Error(`decFeatureList: precisione sconosciuta ${precision}`);
  }
  return { supported: true, precision, multiplier, gamepad: r[3] === 1 };
}

// Moltiplicatore di corsa: da 0xE6 se supportato, altrimenti dal firmware.
export function multiplierFrom(featureList, fw) {
  if (featureList && featureList.supported && featureList.multiplier) {
    return featureList.multiplier;
  }
  if (fw >= 0x0500) return 200;
  if (fw >= 0x0300) return 100;
  return 10;
}

export function decProfile(r) {
  needBytes(r, 2, "decProfile");
  return r[1];
}

export function decLedParam(r) {
  needBytes(r, 8, "decLedParam");
  const mode = r[1];
  const speed = 4 - r[2];
  const bright = r[3];
  const opt = r[4];
  const option = opt >> 4;
  const colorCode = opt & 0x0F;
  let colorKind;
  let rgb;
  if (colorCode === COLOR_RAINBOW) {
    colorKind = "rainbow";
    rgb = rgbFromWire(r[5], r[6], r[7]);
  } else if (colorCode === COLOR_CUSTOM) {
    colorKind = "custom";
    rgb = rgbFromWire(r[5], r[6], r[7]);
  } else if (colorCode < COLOR_CUSTOM) {
    colorKind = "preset";
    rgb = PRESET_COLORS[colorCode];
  } else {
    throw new Error(`decLedParam: codice colore sconosciuto ${colorCode}`);
  }
  return { mode, speed, bright, option, colorKind, rgb };
}

export function decReportRate(r) {
  needBytes(r, 3, "decReportRate");
  const i = r[2];
  if (i >= REPORT_RATES.length) {
    throw new Error(`decReportRate: indice sconosciuto ${i}`);
  }
  return REPORT_RATES[i];
}

export function decDebounce(r) {
  needBytes(r, 2, "decDebounce");
  return r[1];
}

export function decKbOption(r) {
  needBytes(r, 6, "decKbOption");
  const raw = r[4];
  return {
    os: r[1], // 0 win, 1 mac, 2 ios, 3 android
    fnIndex: r[2],
    antiMistouch: r[3] !== 0,
    rtStab: raw > 5 ? 0 : raw * 25,
    wasdSwap: r[5] === 1,
  };
}

// u16 LE a [8] BT, [10] 2.4G, [12] deep BT, [14] deep 2.4G (secondi).
export function decSleepTime(r) {
  needBytes(r, 16, "decSleepTime");
  const u16 = (i) => r[i] | (r[i + 1] << 8);
  return {
    // byte 1 e 2: campi non documentati, riscritti tali e quali da sSleepTime
    b1: r[1],
    b2: r[2],
    bt: u16(8),
    wireless24g: u16(10),
    deepBt: u16(12),
    deepWireless24g: u16(14),
  };
}

export function decAutoOs(r) {
  needBytes(r, 2, "decAutoOs");
  return r[1] === 1;
}

const MODE_NAMES = {
  0: "normal",
  2: "dks",
  3: "mt",
  4: "tgl_hold",
  5: "tgl_dots",
  7: "snap",
};

// Decodifica il magnetismo da bytes = concatenazione delle pagine da 64 B
// (per 0xE5 i dati partono da resp[0], senza header opcode).
// Ritorna sempre 128 valori; il formato dipende da sub.
export function decMagnetism(sub, bytes, multiplier) {
  const pages = magnetismPageCount(sub);
  const expected = pages * 64;
  const len = Array.isArray(bytes) || bytes instanceof Uint8Array ? bytes.length : -1;
  if (len !== expected) {
    throw new Error(
      `decMagnetism(sub=${sub}): attesi ${expected} byte (concatenazione di ${pages} pagine da 64), ricevuti ${len}`,
    );
  }
  if (typeof multiplier !== "number" || !(multiplier > 0)) {
    throw new Error(`decMagnetism: multiplier deve essere > 0, ricevuto: ${multiplier}`);
  }
  const out = new Array(128);
  if (U16_SUBS.has(sub)) {
    for (let i = 0; i < 128; i++) {
      const raw = bytes[2 * i] | (bytes[2 * i + 1] << 8);
      out[i] = round3(raw / multiplier);
    }
  } else if (sub === 0xFB) {
    for (let i = 0; i < 128; i++) {
      out[i] = round3(bytes[i] / multiplier);
    }
  } else if (sub === 5) {
    for (let i = 0; i < 128; i++) {
      out[i] = bytes[i] * 10; // ms
    }
  } else if (sub === 7) {
    for (let i = 0; i < 128; i++) {
      const raw = bytes[i];
      out[i] = {
        mode: MODE_NAMES[raw & 0x7F] ?? "unknown",
        rt: (raw & 0x80) !== 0,
        raw,
      };
    }
  } else if (sub === 9 || sub === 0xFC) {
    for (let i = 0; i < 128; i++) {
      out[i] = bytes[i];
    }
  } else if (sub === 10) {
    // 4 blocchi da 128 B: blocco g = byte g*128+i
    for (let i = 0; i < 128; i++) {
      out[i] = [bytes[i], bytes[128 + i], bytes[256 + i], bytes[384 + i]];
    }
  }
  return out;
}

// Profondita' live: depth_raw / m -> mm.
export function depthToMm(raw, multiplier) {
  if (typeof multiplier !== "number" || !(multiplier > 0)) {
    throw new Error(`depthToMm: multiplier deve essere > 0, ricevuto: ${multiplier}`);
  }
  return round3(raw / multiplier);
}

// ---------------------------------------------------------------------------
// Set
// ---------------------------------------------------------------------------

export function sProfile(p) {
  assertInt("profile", p, 0, 3);
  return setFrame(OP.SET_PROFILE, [p], "bit7");
}

// [0x07, mode, 4 - speed, bright, opt, r, g, b] — checksum bit8.
export function sLedParam({ mode, speed, bright, option = 0, colorKind, rgb } = {}) {
  const modeEntry = LIGHT_MODES.find((m) => m.id === mode);
  if (!modeEntry) {
    throw new Error(
      `sLedParam: modo ${mode} non valido (modi noti: ${LIGHT_MODES.map((m) => m.id).join(", ")})`,
    );
  }
  assertInt("speed", speed, 0, 4);
  assertInt("bright", bright, 0, 4);
  assertInt("option", option, 0, 15);
  if (modeEntry.options) {
    if (option >= modeEntry.options.length || typeof modeEntry.options[option] !== "string") {
      throw new Error(`sLedParam: option ${option} non valida per il modo "${modeEntry.key}"`);
    }
  } else if (option !== 0) {
    throw new Error(`sLedParam: il modo "${modeEntry.key}" non ha opzioni (option deve essere 0)`);
  }

  let opt;
  let r;
  let g;
  let b;
  if (mode === 13) {
    // Immagine utente: opt = option << 4, rgb fissato a 00 C8 C8.
    opt = (option << 4) & 0xF0;
    r = 0x00;
    g = 0xC8;
    b = 0xC8;
  } else {
    if (mode === 3 && colorKind !== "rainbow") {
      throw new Error('sLedParam: il modo "neon" (3) supporta solo arcobaleno (colorKind "rainbow")');
    }
    let colorCode;
    let pr;
    let pg;
    let pb;
    if (colorKind === "rainbow") {
      colorCode = COLOR_RAINBOW;
      [pr, pg, pb] = parseRgb(rgb ?? "#000000");
    } else if (colorKind === "custom") {
      colorCode = COLOR_CUSTOM;
      [pr, pg, pb] = parseRgb(rgb);
    } else if (colorKind === "preset") {
      [pr, pg, pb] = parseRgb(rgb);
      colorCode = PRESET_COLORS.indexOf(rgbToHex(pr, pg, pb));
      if (colorCode < 0) {
        throw new Error(`sLedParam: rgb ${rgb} non corrisponde a un colore predefinito`);
      }
    } else {
      throw new Error(`sLedParam: colorKind non valido (${colorKind}); atteso "rainbow"|"custom"|"preset"`);
    }
    // Per i preset si invia il colore predefinito; per custom/rainbow il
    // bianco puro viaggia come FAFFFA.
    [r, g, b] = colorKind === "preset" ? [pr, pg, pb] : rgbBytesForWire(pr, pg, pb);
    opt = ((option & 0xF) << 4) | colorCode;
  }
  return setFrame(OP.SET_LEDPARAM, [mode, 4 - speed, bright, opt, r, g, b], "bit8");
}

export function sMagnetismReport(on) {
  return setFrame(OP.SET_MAGNETISM_REPORT, [on ? 1 : 0], "bit7");
}

// Sub scrivibili con 0x65: tutti quelli di SUB tranne 10 (sola lettura).
const WRITABLE_SUBS = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0xFB, 0xFC]);

function mmToRaw(value, m, limits, name) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`sKeyValue: ${name} non valido (${value})`);
  }
  if (value < limits.min || value > limits.max) {
    throw new Error(`sKeyValue: ${name} ${value} mm fuori limite (${limits.min}..${limits.max} mm)`);
  }
  const raw = Math.round(value * m);
  if (raw < 0 || raw > 0xFFFF) {
    throw new Error(`sKeyValue: ${name} ${value} mm codifica raw ${raw}, fuori range u16`);
  }
  return raw;
}

function u16Payload(name, value, m, limits) {
  const raw = mmToRaw(value, m, limits, name);
  return [raw & 0xFF, (raw >> 8) & 0xFF];
}

function encodePayload(sub, value, m) {
  switch (sub) {
    case 0: // corsa di attivazione
    case 1: // corsa di rilascio
    case 4: // DKS corsa iniziale
      return u16Payload(`sub ${sub} (corsa)`, value, m, TRAVEL_LIMITS.travel);
    case 2: // RT sensibilita' in pressione
    case 3: // RT sensibilita' in rilascio
      return u16Payload(`sub ${sub} (rapid trigger)`, value, m, TRAVEL_LIMITS.rt);
    case 6: // zona morta inferiore
      return u16Payload("sub 6 (zona morta)", value, m, TRAVEL_LIMITS.deadzone);
    case 0xFB: {
      // zona morta superiore: u8, mm -> round(mm * m), deve stare in un byte
      const raw = mmToRaw(value, m, TRAVEL_LIMITS.deadzone, "sub 0xFB (zona morta superiore)");
      if (raw > 0xFF) {
        throw new Error(`sKeyValue: zona morta superiore ${value} mm -> raw ${raw} oltre 255 (u8)`);
      }
      return [raw];
    }
    case 5: {
      // Mod-Tap: tempo in ms -> round(ms / 10), u8
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw new Error(`sKeyValue: mtTime non valido (${value})`);
      }
      const raw = Math.round(value / 10);
      if (raw > 0xFF) {
        throw new Error(`sKeyValue: mtTime ${value} ms -> raw ${raw} oltre 255 (u8)`);
      }
      return [raw];
    }
    case 7: {
      // modalita' del tasto: bit 7 = RT, bit 0-6 = modo
      const v = value ?? {};
      if (typeof v.mode !== "string" || !(v.mode in KEY_MODE)) {
        throw new Error(`sKeyValue: modo tasto non valido (${v.mode}); noti: ${Object.keys(KEY_MODE).join(", ")}`);
      }
      if (typeof v.rt !== "boolean") {
        throw new Error("sKeyValue: rt deve essere booleano");
      }
      return [(v.rt ? 0x80 : 0) | KEY_MODE[v.mode]];
    }
    case 8: {
      // 4 modi DKS del tasto: 4 byte grezzi
      if (!Array.isArray(value) || value.length !== 4) {
        throw new Error("sKeyValue: dksModes deve essere [m0, m1, m2, m3]");
      }
      return value.map((v, i) => assertInt(`dksModes[${i}]`, v, 0, 255));
    }
    case 9: // snap partner: indice tasto
      return [assertInt("snapPartner", value, 0, 125)];
    case 0xFC: // tipo switch: codice grezzo
      return [assertInt("switchType", value, 0, 255)];
    default:
      throw new Error(`sKeyValue: sub ${sub} non scrivibile`);
  }
}

// Frame per un singolo tasto:
// [0x65, sub, 0, index, commit, 0, 0, (ck=0), payload...]
// byte 7 riservato al checksum, payload da byte 8.
export function sKeyValue(sub, index, value, commit, multiplier) {
  if (!WRITABLE_SUBS.has(sub)) {
    throw new Error(`sKeyValue: sub ${sub} non scrivibile (ammessi: ${[...WRITABLE_SUBS].join(", ")})`);
  }
  assertInt("index", index, 0, 125);
  if (typeof multiplier !== "number" || !(multiplier > 0)) {
    throw new Error(`sKeyValue: multiplier deve essere > 0, ricevuto: ${multiplier}`);
  }
  const payload = encodePayload(sub, value, multiplier);
  const frame = [OP.SET_MULTI_MAGNETISM, sub, 0, index, commit ? 1 : 0, 0, 0, 0, ...payload];
  if (frame.length > 64) {
    throw new Error(`sKeyValue: frame oltre 64 byte (${frame.length})`);
  }
  return { op: "set", frame, checksum: "bit7" };
}

// ---------------------------------------------------------------------------
// Keymap (V501, verificato il 2026-12-20: firmware disassemblato, lettura dal
// vivo identica al dump della flash, giro scrittura/rilettura su layer 1).
// Ogni tasto occupa 4 byte [tipo, a, b, c]:
//   tipo 0  tastiera: [0, maschera modificatori, hid, hid2]
//           (tasto normale [0, 0, hid, 0]; [0,0,0,0] = disattivato)
//   tipo 1  mouse, 9 macro [9, modo, indice, 0], 22 snap [22, n, hid, 0],
//   tipo 24 mod-tap [24, hid, hid2, tempo/10]; altri = funzioni speciali.
// GET 0x8A legge dalla FLASH: [0x8A, profilo, 0xFF, pagina 0..7, layer 0..3]
// → 64 B = 16 tasti. Profili 0..3, 4 layer da 128 tasti (layer 0 = normale).
// ---------------------------------------------------------------------------
export const KEYMAP_PAGES = 8;
export const KEYMAP_KEYS = 128;

export function qKeymap(profile, layer = 0) {
  assertInt("profile", profile, 0, 3);
  assertInt("layer", layer, 0, 3);
  return Array.from({ length: KEYMAP_PAGES }, (_, page) => query(OP.GET_KEYMATRIX, profile, 0xFF, page, layer));
}

/** 512 byte -> 128 voci da 4 byte (array di numeri). */
export function decKeymap(bytes) {
  needBytes(bytes, KEYMAP_KEYS * 4, "decKeymap");
  return Array.from({ length: KEYMAP_KEYS }, (_, i) => [...bytes.slice(i * 4, i * 4 + 4)].map(Number));
}

/** Voce per un tasto normale. */
export function keymapEntryForHid(hid) {
  assertInt("hid", hid, 0, 255);
  return [0, 0, hid, 0];
}

/** hid se la voce è un tasto normale [0,0,hid,0] (hid != 0), altrimenti null. */
export function keymapEntryHid(entry) {
  if (!Array.isArray(entry)) return null;
  const [t, a, b, c] = entry;
  return t === 0 && a === 0 && c === 0 && b !== 0 ? b : null;
}

// ---------------------------------------------------------------------------
// Funzioni speciali (tabelle della webapp ufficiale, verificate sui tipi del
// firmware): id interno -> voce da 4 byte. Nomi leggibili in keycodes/i18n.
// ---------------------------------------------------------------------------
export const ACTIONS = {
  media: {
    playPause: [3, 0, 205, 0], prevTrack: [3, 0, 182, 0], nextTrack: [3, 0, 181, 0], stop: [3, 0, 183, 0],
    mute: [3, 0, 226, 0], volumeDown: [3, 0, 234, 0], volumeUp: [3, 0, 233, 0],
    player: [3, 0, 131, 1], calculator: [3, 0, 146, 1], mail: [3, 0, 138, 1], myComputer: [3, 0, 148, 1],
    search: [3, 0, 33, 2], browserHome: [3, 0, 35, 2], browserBack: [3, 0, 36, 2], browserRefresh: [3, 0, 39, 2],
    brightnessDown: [3, 0, 112, 0], brightnessUp: [3, 0, 111, 0],
  },
  mouse: {
    mouseLeft: [1, 0, 240, 0], mouseRight: [1, 0, 241, 0], mouseMiddle: [1, 0, 242, 0],
    mouseBack: [1, 0, 243, 0], mouseForward: [1, 0, 244, 0],
    wheelUp: [1, 0, 245, 1], wheelDown: [1, 0, 245, 255],
    moveLeft: [1, 0, 246, 251], moveRight: [1, 0, 246, 5], moveUp: [1, 0, 247, 251], moveDown: [1, 0, 247, 5],
  },
  system: {
    fn: [10, 1, 0, 0], profileNext: [8, 0, 1, 0], profilePrev: [8, 0, 2, 0], profileLoop: [8, 0, 3, 0],
    profile1: [8, 0, 4, 0], profile2: [8, 0, 4, 1], profile3: [8, 0, 4, 2], profile4: [8, 0, 4, 3],
    sysPower: [2, 0, 129, 0], sysSleep: [2, 0, 130, 0], sysWake: [2, 0, 131, 0],
    lockScreen: [0, 0, 227, 15], showDesktop: [0, 0, 227, 7], fileExplorer: [0, 0, 227, 8],
    taskManager: [0, 224, 225, 41], copy: [0, 0, 224, 6], paste: [0, 0, 224, 25], cut: [0, 0, 224, 27],
  },
};

const sameEntry = (a, b) => a.length === 4 && a.every((v, i) => v === b[i]);

/** { group, id } della funzione speciale corrispondente alla voce, o null. */
export function findAction(entry) {
  for (const [group, items] of Object.entries(ACTIONS)) {
    for (const [id, e] of Object.entries(items)) if (sameEntry(entry, e)) return { group, id };
  }
  return null;
}

/** Modalità di riproduzione di una macro nella voce [9, modo, indice, 0]. */
export const MACRO_MODES = ["repeat", "toggle", "hold"]; // 0 N volte, 1 avvia/ferma, 2 finché premuto

/**
 * Interpreta una voce del keymap:
 * { type: 'key', hid } | { type: 'combo', keys: [hid…] } | { type: 'disabled' } |
 * { type: 'action', group, id } | { type: 'macro', index, mode } |
 * { type: 'snap', hid } | { type: 'modtap', hid, hid2, timeMs } | { type: 'special' }  (+ raw)
 * Tipo 0 = fino a tre codici tasto [0, k1, k2, k3] premuti insieme (combinazione);
 * il tasto normale di fabbrica è [0, 0, hid, 0].
 */
export function parseKeymapEntry(entry) {
  const raw = Array.isArray(entry) ? entry.slice(0, 4) : [0, 0, 0, 0];
  const [t, a, b, c] = raw;
  const act = findAction(raw);
  if (act) return { type: "action", ...act, raw };
  if (t === 0) {
    if (a === 0 && b === 0 && c === 0) return { type: "disabled", raw };
    if (a === 0 && c === 0) return { type: "key", hid: b, raw };
    return { type: "combo", keys: [a, b, c].filter((k) => k !== 0), raw };
  }
  if (t === 9) return { type: "macro", index: b, mode: MACRO_MODES[a] ?? "repeat", raw };
  if (t === 22 && ![4, 6, 7].includes(a)) return { type: "snap", hid: b, raw };
  if (t === 24) return { type: "modtap", hid: a, hid2: b, timeMs: c * 10, raw };
  return { type: "special", raw };
}

/** Voce combinazione: 1–3 codici tasto premuti insieme. */
export function comboEntry(keys) {
  const ks = (keys || []).filter((k) => k);
  if (ks.length < 1 || ks.length > 3) throw new Error("comboEntry: da 1 a 3 tasti");
  ks.forEach((k, i) => assertInt(`keys[${i}]`, k, 1, 255));
  if (ks.length === 1) return [0, 0, ks[0], 0];
  if (ks.length === 2) return [0, 0, ks[0], ks[1]];
  return [0, ks[0], ks[1], ks[2]];
}

/** Voce macro. */
export function macroEntry(index, mode = "repeat") {
  assertInt("macro", index, 0, MACRO_COUNT - 1);
  const m = MACRO_MODES.indexOf(mode);
  if (m < 0) throw new Error(`macroEntry: modo sconosciuto "${mode}"`);
  return [9, m, index, 0];
}

// ---------------------------------------------------------------------------
// Livello Fn (V501, 2026-12-20). GET 0x90 [0x90, sistema, layer, 0xFF, pagina]
// legge dalla flash 0x0802A800 + sistema*0x400 + layer*0x200 + pagina*64.
// SET 0x10 [0x10, sistema, layer, indice, 0, 0, 0, (ck), a, b, c, d] scrive la
// tabella RAM del sistema (0 Windows, 1 Mac) e la salva nel layer indicato;
// il firmware usa il layer = impostazione "indice Fn" (kbOption.fnIndex).
// ---------------------------------------------------------------------------
export function fnSysForOs(os) { return os === 1 ? 1 : 0; }

export function qFnLayer(sys, layer = 0) {
  assertInt("sistema", sys, 0, 1);
  assertInt("layer", layer, 0, 1);
  return Array.from({ length: KEYMAP_PAGES }, (_, page) => query(OP.GET_FN, sys, layer, 0xFF, page));
}

export function sFnKey(sys, layer, index, entry) {
  assertInt("sistema", sys, 0, 1);
  assertInt("layer", layer, 0, 1);
  assertInt("index", index, 0, 125);
  if (!Array.isArray(entry) || entry.length !== 4) throw new Error("sFnKey: entry deve avere 4 byte");
  entry.forEach((v, i) => assertInt(`entry[${i}]`, v, 0, 255));
  return setFrame(OP.SET_FN, [sys, layer, index, 0, 0, 0, 0, ...entry], "bit7");
}

// ---------------------------------------------------------------------------
// Macro (V501, 2026-12-20). 50 macro da 256 byte in flash (0x0802B800).
// GET 0x8B [0x8B, macro, pagina 0..3] → 64 B. SET 0x0B [0x0B, macro, pagina,
// 56, ultimo, 0, 0, (ck), 56 byte]: 5 pagine (280 B, oltre 256 zeri), "ultimo"
// sulla pagina 4 fa salvare. Si mandano sempre tutte e 5 le pagine: il buffer
// del firmware conserva i dati della macro precedente.
// Formato: [ripetizioni LE16] poi eventi:
//   [codice, 0x80|ritardo] (ritardo 1..127 ms, 0x80 = premuto) oppure
//   [codice, 0x80|0, ritardo LE16] per ritardi >= 128 ms (o 0);
//   codice 4..239 tasto HID, 240..244 tasto mouse (sx, dx, centrale, indietro, avanti).
// Fine: [0,0,0,0] (o 0xFF di flash cancellata).
// ---------------------------------------------------------------------------
export const MACRO_COUNT = 50;
export const MACRO_BYTES = 256;
export const MOUSE_BUTTON_CODES = { left: 240, right: 241, middle: 242, back: 243, forward: 244 };

export function qMacro(index) {
  assertInt("macro", index, 0, MACRO_COUNT - 1);
  return Array.from({ length: 4 }, (_, page) => query(OP.GET_MACRO, index, page));
}

/**
 * 256 byte -> { repeat, events: [{ kind: 'key'|'mouse', code, down, delay }] }
 * Una macro vuota (tutti 0 o 0xFF) dà events = [].
 */
export function decMacro(bytes) {
  needBytes(bytes, 6, "decMacro");
  const b = [...bytes].map(Number);
  if (b.slice(0, 6).every((x) => x === 0xFF)) return { repeat: 1, events: [], ended: true };
  const repeat = b[0] | (b[1] << 8);
  const events = [];
  let ended = false;
  let i = 2;
  while (i + 1 < b.length) {
    const code = b[i];
    const flag = b[i + 1];
    if ((code === 0 && flag === 0) || code === 0xFF) { ended = true; break; }
    let delay = flag & 0x7F;
    let size = 2;
    if (delay === 0) {
      if (i + 3 >= b.length) break;
      delay = b[i + 2] | (b[i + 3] << 8);
      size = 4;
    }
    const down = (flag & 0x80) !== 0;
    if (code >= 240 && code <= 244) events.push({ kind: "mouse", code, down, delay });
    else if (code >= 4 && code <= 239) events.push({ kind: "key", code, down, delay });
    else { ended = true; break; } // 249 (movimento mouse) e altro: non gestiti
    i += size;
  }
  return { repeat: repeat || 1, events, ended };
}

/** { repeat, events } -> 256 byte. Errore se non entra. */
export function encMacro(macro) {
  const repeat = macro?.repeat ?? 1;
  assertInt("ripetizioni", repeat, 1, 65535);
  const out = [repeat & 255, repeat >> 8];
  for (const [n, ev] of (macro?.events ?? []).entries()) {
    if (!ev || (ev.kind !== "key" && ev.kind !== "mouse")) throw new Error(`encMacro: evento ${n} non valido`);
    if (ev.kind === "key") assertInt(`evento ${n}: tasto`, ev.code, 4, 239);
    else assertInt(`evento ${n}: tasto mouse`, ev.code, 240, 244);
    assertInt(`evento ${n}: ritardo`, ev.delay, 0, 65535);
    const d = ev.down ? 0x80 : 0;
    if (ev.delay >= 1 && ev.delay <= 127) out.push(ev.code, d | ev.delay);
    else out.push(ev.code, d, ev.delay & 255, ev.delay >> 8);
  }
  if (out.length + 4 > MACRO_BYTES) throw new Error(`encMacro: macro troppo lunga (${out.length + 4} byte, massimo ${MACRO_BYTES})`);
  while (out.length < MACRO_BYTES) out.push(0);
  return out;
}

/** 5 frame SET_MACRO per la macro `index` (256 byte già codificati). */
export function sMacro(index, bytes) {
  assertInt("macro", index, 0, MACRO_COUNT - 1);
  if (!Array.isArray(bytes) || bytes.length !== MACRO_BYTES) throw new Error("sMacro: servono 256 byte");
  const padded = [...bytes, ...new Array(5 * 56 - MACRO_BYTES).fill(0)];
  return Array.from({ length: 5 }, (_, page) =>
    setFrame(OP.SET_MACRO, [index, page, 56, page === 4 ? 1 : 0, 0, 0, 0, ...padded.slice(page * 56, page * 56 + 56)], "bit7"));
}

/**
 * Frame per un singolo tasto: [0x0A, profilo, indice, 0, 0, 1(salva), layer, (ck), a, b, c, d].
 * Il firmware copia i 4 byte così come sono (handler 0x08006C1C).
 */
export function sKeymapEntry(profile, layer, index, entry) {
  assertInt("profile", profile, 0, 3);
  assertInt("layer", layer, 0, 3);
  assertInt("index", index, 0, 125);
  if (!Array.isArray(entry) || entry.length !== 4) throw new Error("sKeymapEntry: entry deve avere 4 byte");
  entry.forEach((v, i) => assertInt(`entry[${i}]`, v, 0, 255));
  return setFrame(OP.SET_KEYMATRIX, [profile, index, 0, 0, 1, layer, 0, ...entry], "bit7");
}

/** Tasto normale: voce [0, 0, hid, 0] (come nella flash di fabbrica). */
export function sKeymapKey(profile, layer, index, hid) {
  return sKeymapEntry(profile, layer, index, keymapEntryForHid(hid));
}

// Campo -> sub di 0x65.
const FIELD_TO_SUB = {
  travel: 0,
  liftTravel: 1,
  rtPress: 2,
  rtLift: 3,
  dksTravel: 4,
  mtTime: 5,
  deadzone: 6,
  mode: 7,
  dksModes: 8,
  snapPartner: 9,
  topDeadzone: 0xFB,
};

// Gruppo di modifiche per-tasto -> array di frame "set".
// changes = [{ index, field, value }] con field in FIELD_TO_SUB;
// per field "mode", value = { mode, rt }.
// Ordine: prima i cambiamenti "mode", poi gli altri; commit=1 solo
// sull'ultimo frame. Snap tap: se field==="mode" con mode==="snap" e la
// change porta snapPartner (tasto B), genera i 4 frame della specifica
// (modo snap su A e B, poi sub 9 su A=B e su B=A).
export function buildKeyChanges(changes, multiplier) {
  if (!Array.isArray(changes)) {
    throw new Error("buildKeyChanges: changes deve essere un array");
  }
  const modes = [];
  const others = [];
  for (const c of changes) {
    if (!c || typeof c !== "object" || typeof c.field !== "string") {
      throw new Error("buildKeyChanges: ogni change deve essere { index, field, value }");
    }
    if (FIELD_TO_SUB[c.field] === undefined) {
      throw new Error(`buildKeyChanges: campo sconosciuto "${c.field}"`);
    }
    (c.field === "mode" ? modes : others).push(c);
  }

  const entries = [];
  const push = (sub, index, value) => entries.push({ sub, index, value });
  for (const c of modes) {
    if (c.value && c.value.mode === "snap" && c.snapPartner !== undefined && c.snapPartner !== null) {
      const a = c.index;
      const b = assertInt("snapPartner", c.snapPartner, 0, 125);
      push(SUB.KEY_MODE, a, c.value);
      push(SUB.KEY_MODE, b, c.value);
      push(SUB.SNAP_PARTNER, a, b);
      push(SUB.SNAP_PARTNER, b, a);
    } else {
      push(FIELD_TO_SUB[c.field], c.index, c.value);
    }
  }
  for (const c of others) {
    push(FIELD_TO_SUB[c.field], c.index, c.value);
  }

  const last = entries.length - 1;
  return entries.map((e, i) => sKeyValue(e.sub, e.index, e.value, i === last, multiplier));
}

// ---------------------------------------------------------------------------
// Immagine utente per tasto (0x8C lettura, 0x0C scrittura) — PROTOCOLLO.md
// ---------------------------------------------------------------------------

export const USERPIC_COUNT = 5; // immagini 0..4 (option della modalita' 13)
export const USERPIC_KEYS = 126; // 126 tasti x 3 byte = 378 byte utili
const USERPIC_PAGE = 56;

/** 6 query da 64 byte: concatenate danno i 384 byte dell'immagine `pic`. */
export function qUserPic(pic) {
  assertInt("immagine", pic, 0, USERPIC_COUNT - 1);
  return Array.from({ length: 6 }, (_, page) => query(OP.GET_USERPIC, pic, 0xFF, page));
}

/** 384 byte (o piu') -> 128 colori "#rrggbb" per indice firmware. */
export function decUserPic(bytes) {
  needBytes(bytes, USERPIC_KEYS * 3, "decUserPic");
  return Array.from({ length: 128 }, (_, i) => (i < USERPIC_KEYS
    ? rgbToHex(bytes[i * 3], bytes[i * 3 + 1], bytes[i * 3 + 2])
    : "#000000"));
}

/**
 * 7 frame SET_USERPIC per l'immagine `pic`: pagine da 56 byte (l'ultima da
 * 42, con flag "ultimo" che fa salvare la pagina in flash).
 * `colors`: array (indice firmware -> "#rrggbb"); assenti = nero.
 */
export function sUserPic(pic, colors) {
  assertInt("immagine", pic, 0, USERPIC_COUNT - 1);
  if (!Array.isArray(colors)) throw new Error("sUserPic: colors deve essere un array");
  const data = new Array(USERPIC_KEYS * 3).fill(0);
  for (let i = 0; i < USERPIC_KEYS; i++) {
    if (colors[i] == null) continue;
    const [r, g, b] = parseRgb(colors[i]);
    data[i * 3] = r; data[i * 3 + 1] = g; data[i * 3 + 2] = b;
  }
  const frames = [];
  for (let page = 0; page < 7; page++) {
    const chunk = data.slice(page * USERPIC_PAGE, (page + 1) * USERPIC_PAGE);
    const len = chunk.length;
    while (chunk.length < USERPIC_PAGE) chunk.push(0);
    // [1]=immagine [2]=0xFF blocco [3]=pagina [4]=lunghezza [5]=ultimo [6]=0 [7]=checksum
    frames.push(setFrame(OP.SET_USERPIC, [pic, 0xFF, page, len, page === 6 ? 1 : 0, 0, 0, ...chunk], "bit7"));
  }
  return frames;
}

// ---------------------------------------------------------------------------
// Impostazioni (0x03, 0x06, 0x09, 0x11) — handler V501 verificati
// ---------------------------------------------------------------------------

export const DEBOUNCE_MAX = 10;
export const SLEEP_MAX_S = 18 * 60 * 60;

export function sReportRate(hz) {
  const i = REPORT_RATES.indexOf(hz);
  if (i < 0) throw new Error(`polling rate non supportato: ${hz}`);
  return setFrame(OP.SET_REPORT, [0, i], "bit7");
}

export function sDebounce(v) {
  return setFrame(OP.SET_DEBOUNCE, [assertInt("debounce", v, 0, DEBOUNCE_MAX)], "bit7");
}

export function sKbOption({ os, fnIndex, antiMistouch, rtStab, wasdSwap } = {}) {
  assertInt("os", os, 0, 3);
  assertInt("fnIndex", fnIndex, 0, 1);
  if (!Number.isInteger(rtStab) || rtStab < 0 || rtStab > 125 || rtStab % 25 !== 0) {
    throw new Error(`rtStab deve essere 0, 25, 50, 75, 100 o 125, ricevuto: ${rtStab}`);
  }
  return setFrame(OP.SET_KBOPTION, [os, fnIndex, antiMistouch ? 1 : 0, rtStab / 25, wasdSwap ? 1 : 0], "bit7");
}

export function sSleepTime({ b1 = 0, b2 = 0, bt, wireless24g, deepBt, deepWireless24g } = {}) {
  assertInt("b1", b1, 0, 255);
  assertInt("b2", b2, 0, 255);
  const u16 = (name, v) => { assertInt(name, v, 0, SLEEP_MAX_S); return [v & 0xFF, v >> 8]; };
  return setFrame(OP.SET_SLEEPTIME, [b1, b2, 0, 0, 0, 0, 0,
    ...u16("bt", bt), ...u16("wireless24g", wireless24g), ...u16("deepBt", deepBt), ...u16("deepWireless24g", deepWireless24g)], "bit7");
}
