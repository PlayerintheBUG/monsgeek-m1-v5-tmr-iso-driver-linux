// Test di ui/js/protocol.js — eseguire con: node --test tests/ (da ui/)
import test from "node:test";
import assert from "node:assert/strict";
import {
  OP,
  SUB,
  KEY_MODE,
  LIGHT_MODES,
  REPORT_RATES,
  TRAVEL_LIMITS,
  qUsbVersion,
  qFeatureList,
  qProfile,
  qLedParam,
  qReportRate,
  qDebounce,
  qKbOption,
  qSleepTime,
  qAutoOs,
  qMagnetismPages,
  decUsbVersion,
  decFeatureList,
  multiplierFrom,
  decProfile,
  decLedParam,
  decReportRate,
  decDebounce,
  decKbOption,
  decSleepTime,
  decAutoOs,
  decMagnetism,
  depthToMm,
  sProfile,
  sLedParam,
  sMagnetismReport,
  sKeyValue,
  sKeymapKey,
  sKeymapEntry,
  qKeymap,
  decKeymap,
  keymapEntryHid,
  parseKeymapEntry,
  decMacro,
  encMacro,
  sMacro,
  qMacro,
  macroEntry,
  qFnLayer,
  sFnKey,
  fnSysForOs,
  comboEntry,
  findAction,
  buildKeyChanges,
} from "../js/protocol.js";

// Hex "8f73..." -> Uint8Array di 64 byte (riempito a zero).
function hex(str, len = 64) {
  const clean = str.replace(/\s+/g, "");
  const bytes = new Uint8Array(len);
  const n = Math.min(clean.length / 2, len);
  for (let i = 0; i < n; i++) {
    bytes[i] = parseInt(clean.slice(2 * i, 2 * i + 2), 16);
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// Costanti
// ---------------------------------------------------------------------------

test("costanti: OP, SUB, KEY_MODE, REPORT_RATES, TRAVEL_LIMITS", () => {
  assert.equal(OP.GET_USB_VERSION, 0x8F);
  assert.equal(OP.SET_MULTI_MAGNETISM, 0x65);
  assert.equal(OP.SET_KEYMATRIX, 0x0A);
  assert.equal(SUB.PRESS, 0);
  assert.equal(SUB.DKS_MODES, 10);
  assert.equal(SUB.TOP_DEADZONE, 0xFB);
  assert.equal(SUB.SWITCH_TYPE, 0xFC);
  assert.deepEqual(KEY_MODE, { normal: 0, dks: 2, mt: 3, tgl_hold: 4, tgl_dots: 5, snap: 7 });
  assert.deepEqual(REPORT_RATES, [8000, 4000, 2000, 1000, 500, 250, 125]);
  assert.deepEqual(TRAVEL_LIMITS.travel, { min: 0.1, max: 3.3, step: 0.01, def: 2 });
  // LIGHT_MODES: ordine della specifica, color=false per neon/userPicture/off
  assert.deepEqual(
    LIGHT_MODES.map((m) => m.id),
    [1, 18, 2, 5, 8, 7, 6, 3, 4, 24, 11, 15, 12, 23, 10, 17, 16, 19, 9, 14, 13, 22, 21, 0],
  );
  for (const key of ["neon", "userPicture", "off"]) {
    assert.equal(LIGHT_MODES.find((m) => m.key === key).color, false);
  }
  assert.equal(LIGHT_MODES.find((m) => m.key === "alwaysOn").color, true);
});

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

test("query: forme {op, frame, checksum}", () => {
  assert.deepEqual(qUsbVersion(), { op: "query", frame: [0x8F], checksum: "bit7" });
  assert.deepEqual(qFeatureList().frame, [0xE6]);
  assert.deepEqual(qProfile().frame, [0x84]);
  assert.deepEqual(qLedParam().frame, [0x87]);
  assert.deepEqual(qReportRate().frame, [0x83]);
  assert.deepEqual(qDebounce().frame, [0x86]);
  assert.deepEqual(qKbOption().frame, [0x89]);
  assert.deepEqual(qSleepTime().frame, [0x91]);
  assert.deepEqual(qAutoOs().frame, [0x97]);
  for (const q of [qUsbVersion(), qFeatureList(), qProfile(), qLedParam(), qReportRate(), qDebounce(), qKbOption(), qSleepTime(), qAutoOs()]) {
    assert.equal(q.op, "query");
    assert.equal(q.checksum, "bit7");
  }
});

test("qMagnetismPages: una query per pagina (u16->4, u8->2, sub 10 -> 8)", () => {
  const q0 = qMagnetismPages(0);
  assert.equal(q0.length, 4);
  assert.deepEqual(q0[0].frame, [0xE5, 0, 1, 0]);
  assert.deepEqual(q0[3].frame, [0xE5, 0, 1, 3]);
  assert.ok(q0.every((q) => q.op === "query" && q.checksum === "bit7"));
  for (const sub of [1, 2, 3, 4, 6]) assert.equal(qMagnetismPages(sub).length, 4);
  for (const sub of [5, 7, 9, 0xFB, 0xFC]) assert.equal(qMagnetismPages(sub).length, 2);
  assert.equal(qMagnetismPages(10).length, 8);
  assert.throws(() => qMagnetismPages(11), /sub non valido/);
});

// ---------------------------------------------------------------------------
// Decoder
// ---------------------------------------------------------------------------

test("decUsbVersion con risposta reale", () => {
  const v = decUsbVersion(hex("8f731000000000010500"));
  assert.equal(v.deviceId, 4211);
  assert.equal(v.fw, 0x0501);
});

test("decFeatureList con risposta reale + multiplierFrom", () => {
  const fl = decFeatureList(hex("e6aa0100000000190000"));
  assert.equal(fl.supported, true);
  assert.equal(fl.precision, 1);
  assert.equal(fl.multiplier, 200);
  assert.equal(fl.gamepad, false);
  assert.equal(multiplierFrom(fl, 0x0501), 200);

  // senza 0xAA: fallback sul firmware
  const no = decFeatureList(hex("e600000000000000"));
  assert.equal(no.supported, false);
  assert.equal(no.multiplier, null);
  assert.equal(multiplierFrom(no, 0x0501), 200);
  assert.equal(multiplierFrom(no, 0x0400), 100);
  assert.equal(multiplierFrom(no, 0x0200), 10);
});

test("decProfile, decReportRate, decDebounce, decAutoOs", () => {
  assert.equal(decProfile(hex("840200")), 2);
  assert.equal(decReportRate(hex("830003")), 1000); // resp[2] = 3
  assert.equal(decReportRate(hex("830006")), 125);
  assert.throws(() => decReportRate(hex("830007")), /indice sconosciuto/);
  assert.equal(decDebounce(hex("860500")), 5);
  assert.equal(decAutoOs(hex("970100")), true);
  assert.equal(decAutoOs(hex("970000")), false);
});

test("decLedParam con risposta reale", () => {
  const d = decLedParam(hex("870d04040000c8c8"));
  assert.equal(d.mode, 13);
  assert.equal(d.speed, 0); // 4 - resp[2]=4
  assert.equal(d.bright, 4);
  assert.equal(d.option, 0);
  assert.equal(d.colorKind, "preset"); // nibble basso 0
  assert.equal(d.rgb, "#ff0000"); // preset 0 = rosso
});

test("decLedParam: custom, rainbow, preset, bianco FAFFFA", () => {
  // opt = 0x47 -> option 4, colore 7 (custom), rgb 01 02 03
  const c = decLedParam(hex("8701020347010203"));
  assert.equal(c.mode, 1);
  assert.equal(c.speed, 2); // 4 - 2
  assert.equal(c.bright, 3);
  assert.equal(c.option, 4);
  assert.equal(c.colorKind, "custom");
  assert.equal(c.rgb, "#010203");

  // opt = 0x08 -> rainbow
  const rb = decLedParam(hex("8701040008000000"));
  assert.equal(rb.colorKind, "rainbow");

  // opt = 0x02 -> preset 2 (giallo)
  const ps = decLedParam(hex("8701040002000000"));
  assert.equal(ps.colorKind, "preset");
  assert.equal(ps.rgb, "#ffff00");

  // FAFFFA letto = bianco
  const w = decLedParam(hex("8701040007FAFFFA"));
  assert.equal(w.colorKind, "custom");
  assert.equal(w.rgb, "#ffffff");
});

test("decKbOption e decSleepTime", () => {
  const ko = decKbOption(hex("890102010301"));
  assert.deepEqual(ko, { os: 1, fnIndex: 2, antiMistouch: true, rtStab: 75, wasdSwap: true });
  // rtStab raw > 5 -> 0
  assert.equal(decKbOption(hex("890000000600")).rtStab, 0);

  // u16 LE a [8] BT=60, [10] 2.4G=112, [12] deep BT=300, [14] deep 2.4G=0
  const st = decSleepTime(hex("91000000000000003C0070002C010000"));
  assert.deepEqual(st, { b1: 0, b2: 0, bt: 60, wireless24g: 112, deepBt: 300, deepWireless24g: 0 });
});

test("decMagnetism sub 0 (u16 LE / m) con pagina reale", () => {
  const page = new Uint8Array(256); // 4 pagine da 64 B
  // 28 00 28 00 28 00 90 01 28 00 ... -> 40,40,40,400,40 con m=200
  page.set([0x28, 0x00, 0x28, 0x00, 0x28, 0x00, 0x90, 0x01, 0x28, 0x00], 0);
  const out = decMagnetism(0, page, 200);
  assert.equal(out.length, 128);
  assert.deepEqual(out.slice(0, 5), [0.2, 0.2, 0.2, 2, 0.2]);
  assert.equal(out[127], 0);
});

test("decMagnetism sub 7 (modalita' + RT)", () => {
  const page = new Uint8Array(128); // 2 pagine da 64 B
  page.set([0x80, 0x80, 0x00, 0x82, 0x07, 0x01], 0);
  const out = decMagnetism(7, page, 200);
  assert.equal(out.length, 128);
  assert.deepEqual(out[0], { mode: "normal", rt: true, raw: 0x80 });
  assert.deepEqual(out[2], { mode: "normal", rt: false, raw: 0x00 });
  assert.deepEqual(out[3], { mode: "dks", rt: true, raw: 0x82 });
  assert.deepEqual(out[4], { mode: "snap", rt: false, raw: 0x07 });
  assert.deepEqual(out[5], { mode: "unknown", rt: false, raw: 0x01 });
});

test("decMagnetism: altri sub e validazione lunghezza", () => {
  // sub 5: u8 * 10 -> ms
  const p5 = new Uint8Array(128);
  p5.set([12, 30], 0);
  const m5 = decMagnetism(5, p5, 200);
  assert.equal(m5[0], 120);
  assert.equal(m5[1], 300);

  // sub 0xFB: u8 / m -> mm
  const pFB = new Uint8Array(128);
  pFB.set([40], 0);
  assert.equal(decMagnetism(0xFB, pFB, 200)[0], 0.2);

  // sub 9 / 0xFC: numero grezzo
  const p9 = new Uint8Array(128);
  p9.set([11], 0);
  assert.equal(decMagnetism(9, p9, 200)[0], 11);

  // sub 10: [m0,m1,m2,m3], blocco g = byte g*128+i
  const p10 = new Uint8Array(512);
  p10[0] = 1;
  p10[128] = 2;
  p10[256] = 3;
  p10[384] = 4;
  assert.deepEqual(decMagnetism(10, p10, 200)[0], [1, 2, 3, 4]);

  assert.throws(() => decMagnetism(0, new Uint8Array(64), 200), /attesi 256 byte/);
  assert.throws(() => decMagnetism(11, new Uint8Array(128), 200), /sub non valido/);
});

test("depthToMm", () => {
  assert.equal(depthToMm(67, 200), 0.335);
  assert.equal(depthToMm(400, 200), 2);
  assert.throws(() => depthToMm(67, 0), /multiplier/);
});

// ---------------------------------------------------------------------------
// Set
// ---------------------------------------------------------------------------

test("sProfile", () => {
  assert.deepEqual(sProfile(2), { op: "set", frame: [0x04, 2], checksum: "bit7" });
  assert.throws(() => sProfile(4), /profile/);
  assert.throws(() => sProfile(-1), /profile/);
});

test("sMagnetismReport", () => {
  assert.deepEqual(sMagnetismReport(true).frame, [0x1B, 1]);
  assert.deepEqual(sMagnetismReport(false).frame, [0x1B, 0]);
});

test("sLedParam: bianco -> FAFFFA, rainbow -> opt basso 8, preset, userPicture", () => {
  // bianco puro viaggia come FA FF FA (checksum bit8)
  const w = sLedParam({ mode: 2, speed: 2, bright: 3, option: 0, colorKind: "custom", rgb: "#ffffff" });
  assert.equal(w.op, "set");
  assert.equal(w.checksum, "bit8");
  assert.deepEqual(w.frame.slice(0, 5), [0x07, 2, 2, 3, 0x07]); // mode, 4-speed, bright, opt
  assert.deepEqual(w.frame.slice(5, 8), [0xFA, 0xFF, 0xFA]);

  // rainbow -> nibble basso di opt = 8
  const rb = sLedParam({ mode: 1, speed: 0, bright: 4, option: 0, colorKind: "rainbow", rgb: "#ff0000" });
  assert.equal(rb.frame[4] & 0x0F, 8);
  assert.equal(rb.frame[4] >> 4, 0);

  // preset verde -> codice 3 e rgb del preset
  const ps = sLedParam({ mode: 1, speed: 1, bright: 2, option: 0, colorKind: "preset", rgb: "#00ff00" });
  assert.equal(ps.frame[4] & 0x0F, 3);
  assert.deepEqual(ps.frame.slice(5, 8), [0x00, 0xFF, 0x00]);

  // userPicture (13): opt = option << 4, rgb = 00 C8 C8
  const up = sLedParam({ mode: 13, speed: 0, bright: 4, option: 2, colorKind: "custom", rgb: "#ffffff" });
  assert.equal(up.frame[4], 0x20);
  assert.deepEqual(up.frame.slice(5, 8), [0x00, 0xC8, 0xC8]);

  // neon (3): solo arcobaleno
  assert.throws(() => sLedParam({ mode: 3, speed: 0, bright: 4, option: 0, colorKind: "custom", rgb: "#ff0000" }), /neon/);

  // validazioni
  assert.throws(() => sLedParam({ mode: 1, speed: 5, bright: 0, option: 0, colorKind: "rainbow" }), /speed/);
  assert.throws(() => sLedParam({ mode: 1, speed: 0, bright: 9, option: 0, colorKind: "rainbow" }), /bright/);
  assert.throws(() => sLedParam({ mode: 99, speed: 0, bright: 0, option: 0, colorKind: "rainbow" }), /modo/);
  assert.throws(() => sLedParam({ mode: 7, speed: 0, bright: 0, option: 5, colorKind: "rainbow" }), /option/); // serpente: solo 0/1
  assert.throws(() => sLedParam({ mode: 1, speed: 0, bright: 0, option: 1, colorKind: "rainbow" }), /opzioni/);
  assert.throws(() => sLedParam({ mode: 1, speed: 0, bright: 0, option: 0, colorKind: "preset", rgb: "#ffffff" }), /predefinito/);
  assert.throws(() => sLedParam({ mode: 1, speed: 0, bright: 0, option: 0, colorKind: "custom", rgb: "non-un-rgb" }), /rgb/);
});

test("sKeyValue: frame singolo tasto", () => {
  const r = sKeyValue(0, 14, 0.4, true, 200);
  assert.equal(r.op, "set");
  assert.equal(r.checksum, "bit7");
  assert.deepEqual(r.frame, [0x65, 0, 0, 14, 1, 0, 0, 0, 80, 0]);

  // commit=0
  assert.equal(sKeyValue(0, 14, 0.4, false, 200).frame[4], 0);

  // sub 7: {mode, rt} -> 1 byte
  assert.deepEqual(sKeyValue(7, 9, { mode: "dks", rt: true }, true, 200).frame.slice(8), [0x82]);
  assert.deepEqual(sKeyValue(7, 9, { mode: "snap", rt: false }, true, 200).frame.slice(8), [0x07]);

  // sub 5: ms -> round(ms/10), 1 byte
  assert.deepEqual(sKeyValue(5, 9, 120, true, 200).frame.slice(8), [12]);

  // sub 8: 4 byte
  assert.deepEqual(sKeyValue(8, 9, [0, 2, 3, 7], true, 200).frame.slice(8), [0, 2, 3, 7]);

  // sub 9 / 0xFC: numero grezzo
  assert.deepEqual(sKeyValue(9, 9, 11, true, 200).frame.slice(8), [11]);
  assert.deepEqual(sKeyValue(0xFC, 9, 5, true, 200).frame.slice(8), [5]);

  // sub 0xFB: mm -> round(mm*m), 1 byte
  assert.deepEqual(sKeyValue(0xFB, 9, 0.4, true, 200).frame.slice(8), [80]);

  // validazioni
  assert.throws(() => sKeyValue(0, 126, 0.4, true, 200), /index/);
  assert.throws(() => sKeyValue(0, 1.5, 0.4, true, 200), /index/);
  assert.throws(() => sKeyValue(10, 14, [0, 0, 0, 0], true, 200), /non scrivibile/); // sub 10 sola lettura
  assert.throws(() => sKeyValue(11, 14, 1, true, 200), /non scrivibile/);
  assert.throws(() => sKeyValue(0, 14, 5.0, true, 200), /fuori limite/); // travel max 3.3
  assert.throws(() => sKeyValue(1, 14, 0.05, true, 200), /fuori limite/); // liftTravel min 0.1
  assert.throws(() => sKeyValue(2, 14, 5.0, true, 200), /fuori limite/); // rt max 2
  assert.throws(() => sKeyValue(6, 14, 1.5, true, 200), /fuori limite/); // deadzone max 1
  assert.throws(() => sKeyValue(0xFB, 14, 1.0, true, 1000), /oltre 255/); // u8 con m=1000
  assert.throws(() => sKeyValue(5, 14, 3000, true, 200), /oltre 255/); // mtTime oltre u8
  assert.throws(() => sKeyValue(7, 14, { mode: "nope", rt: true }, true, 200), /modo tasto/);
  assert.throws(() => sKeyValue(7, 14, { mode: "dks", rt: 1 }, true, 200), /rt deve essere booleano/);
  assert.throws(() => sKeyValue(8, 14, [0, 2, 3], true, 200), /dksModes/);
  assert.throws(() => sKeyValue(9, 14, 126, true, 200), /snapPartner/);
  assert.ok(r.frame.length <= 64);
});

test("sKeymapKey: Caps -> A con la codifica della flash [0, 0, hid, 0]", () => {
  const k = sKeymapKey(0, 0, 3, 4);
  assert.equal(k.op, "set");
  assert.equal(k.checksum, "bit7");
  // [0, 4, 0, 0] sarebbe la maschera modificatori 0x04 = Alt sinistro.
  assert.deepEqual(k.frame, [0x0A, 0x00, 0x03, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00]);
  assert.deepEqual(sKeymapEntry(1, 1, 9, [0, 0, 5, 0]).frame, [0x0A, 1, 9, 0, 0, 1, 1, 0, 0, 0, 5, 0]);
  assert.throws(() => sKeymapEntry(0, 4, 9, [0, 0, 5, 0]), /layer/);
  assert.throws(() => sKeymapEntry(0, 0, 9, [0, 0, 5]), /4 byte/);
  assert.throws(() => sKeymapKey(4, 0, 3, 4), /profile/);
  assert.throws(() => sKeymapKey(0, 8, 3, 4), /layer/);
  assert.throws(() => sKeymapKey(0, 0, 126, 4), /index/);
  assert.throws(() => sKeymapKey(0, 0, 3, 256), /hid/);
});

test("keymap: lettura 0x8A e decodifica delle voci", () => {
  const q = qKeymap(2, 1);
  assert.equal(q.length, 8);
  assert.deepEqual(q[5].frame, [0x8A, 2, 0xFF, 5, 1]);
  assert.throws(() => qKeymap(4), /profile/);
  assert.throws(() => qKeymap(0, 4), /layer/);
  // inizio del layer 0 di fabbrica (dump V501): Esc, `, Tab, Caps, LShift, LCtrl
  const bytes = new Array(512).fill(0);
  [[0, 0x29], [1, 0x35], [2, 0x2b], [3, 0x39], [4, 0xe1], [5, 0xe0]].forEach(([i, hid]) => { bytes[i * 4 + 2] = hid; });
  bytes.splice(40, 4, 0, 0, 0xe0, 0x52); // combinazione Ctrl + ↑ (livello Fn di fabbrica)
  const km = decKeymap(bytes);
  assert.equal(km.length, 128);
  assert.deepEqual(km[3], [0, 0, 0x39, 0]);
  assert.equal(keymapEntryHid(km[3]), 0x39);
  assert.equal(keymapEntryHid(km[100]), null);
  assert.deepEqual(parseKeymapEntry(km[0]), { type: "key", hid: 0x29, raw: [0, 0, 0x29, 0] });
  assert.equal(parseKeymapEntry(km[100]).type, "disabled");
  assert.equal(parseKeymapEntry(km[10]).type, "combo");
  assert.deepEqual(parseKeymapEntry([0, 0xe0, 0xe2, 0x4c]).keys, [0xe0, 0xe2, 0x4c]); // Ctrl+Alt+Canc
  assert.deepEqual(parseKeymapEntry([3, 0, 233, 0]), { type: "action", group: "media", id: "volumeUp", raw: [3, 0, 233, 0] });
  assert.equal(parseKeymapEntry([9, 0, 3, 0]).index, 3);
  assert.equal(parseKeymapEntry([24, 4, 5, 20]).timeMs, 200);
  assert.equal(parseKeymapEntry([14, 0, 1, 0]).type, "special");
  assert.throws(() => decKeymap(new Array(100).fill(0)), /decKeymap/);
});

test("macro: codifica/decodifica, frame a 5 pagine, limiti", () => {
  // macro di fabbrica 0 letta dalla tastiera: "abc␣" × 5, 30 ms
  const real = [5, 0, 4, 0x9e, 4, 0x1e, 5, 0x9e, 5, 0x1e, 6, 0x9e, 6, 0x1e, 0x2c, 0x9e, 0x2c, 0x1e];
  const bytes = [...real, ...new Array(256 - real.length).fill(0)];
  const m = decMacro(bytes);
  assert.equal(m.repeat, 5);
  assert.equal(m.events.length, 8);
  assert.deepEqual(m.events[0], { kind: "key", code: 4, down: true, delay: 30 });
  assert.equal(m.ended, true);
  assert.deepEqual(encMacro(m), bytes);
  // ritardo lungo (4 byte) e tasto mouse
  const long = encMacro({ repeat: 1, events: [{ kind: "mouse", code: 240, down: true, delay: 500 }] });
  assert.deepEqual(long.slice(0, 6), [1, 0, 240, 0x80, 0xf4, 0x01]);
  assert.deepEqual(decMacro(long).events[0], { kind: "mouse", code: 240, down: true, delay: 500 });
  // macro cancellata (flash a 0xFF)
  assert.deepEqual(decMacro(new Array(64).fill(0xff)).events, []);
  // frame
  const fr = sMacro(7, bytes);
  assert.equal(fr.length, 5);
  assert.deepEqual(fr[4].frame.slice(0, 5), [0x0B, 7, 4, 56, 1]);
  assert.equal(fr[0].frame.length, 64);
  assert.throws(() => sMacro(50, bytes), /macro/);
  assert.throws(() => encMacro({ repeat: 1, events: new Array(70).fill({ kind: "key", code: 4, down: true, delay: 500 }) }), /troppo lunga/);
  assert.deepEqual(qMacro(3)[2].frame, [0x8B, 3, 2]);
  assert.deepEqual(macroEntry(3, "toggle"), [9, 1, 3, 0]);
});

test("livello Fn e combinazioni", () => {
  assert.deepEqual(qFnLayer(1)[7].frame, [0x90, 1, 0, 0xFF, 7]);
  assert.deepEqual(sFnKey(0, 0, 9, [3, 0, 233, 0]).frame, [0x10, 0, 0, 9, 0, 0, 0, 0, 3, 0, 233, 0]);
  assert.throws(() => sFnKey(2, 0, 9, [0, 0, 4, 0]), /sistema/);
  assert.throws(() => sFnKey(0, 0, 126, [0, 0, 4, 0]), /index/);
  assert.equal(fnSysForOs(1), 1);
  assert.equal(fnSysForOs(3), 0);
  assert.deepEqual(comboEntry([0x04]), [0, 0, 0x04, 0]);
  assert.deepEqual(comboEntry([0xe3, 0x0f]), [0, 0, 0xe3, 0x0f]);         // Win+L come la webapp
  assert.deepEqual(comboEntry([0xe0, 0xe1, 0x29]), [0, 0xe0, 0xe1, 0x29]); // Ctrl+Shift+Esc
  assert.throws(() => comboEntry([1, 2, 3, 4]), /da 1 a 3/);
  assert.deepEqual(findAction([0, 0, 227, 15]), { group: "system", id: "lockScreen" });
});

// ---------------------------------------------------------------------------
// buildKeyChanges
// ---------------------------------------------------------------------------

test("buildKeyChanges: mode prima, commit solo sull'ultimo frame", () => {
  const frames = buildKeyChanges(
    [
      { index: 14, field: "travel", value: 0.4 },
      { index: 15, field: "mode", value: { mode: "dks", rt: true } },
    ],
    200,
  );
  assert.equal(frames.length, 2);
  // il cambiamento di modo va per primo
  assert.equal(frames[0].frame[1], SUB.KEY_MODE); // sub 7
  assert.equal(frames[0].frame[3], 15);
  assert.equal(frames[0].frame[4], 0); // commit 0
  assert.deepEqual(frames[0].frame.slice(8), [0x82]);
  // poi travel, con commit=1 sull'ultimo frame
  assert.equal(frames[1].frame[1], SUB.PRESS); // sub 0
  assert.equal(frames[1].frame[3], 14);
  assert.equal(frames[1].frame[4], 1);
  assert.deepEqual(frames[1].frame.slice(8), [80, 0]);
  assert.ok(frames.every((f) => f.op === "set" && f.checksum === "bit7" && f.frame.length <= 64));
});

test("buildKeyChanges: snap tap genera i 4 frame della specifica", () => {
  const frames = buildKeyChanges(
    [{ index: 10, field: "mode", value: { mode: "snap", rt: false }, snapPartner: 11 }],
    200,
  );
  assert.equal(frames.length, 4);
  // modo 7 (snap) sul tasto A e sul tasto B
  assert.deepEqual(frames[0].frame.slice(0, 9), [0x65, 7, 0, 10, 0, 0, 0, 0, 0x07]);
  assert.deepEqual(frames[1].frame.slice(0, 9), [0x65, 7, 0, 11, 0, 0, 0, 0, 0x07]);
  // sub 9 su A con valore B, sub 9 su B con valore A (ultimo frame: commit=1)
  assert.deepEqual(frames[2].frame.slice(0, 9), [0x65, 9, 0, 10, 0, 0, 0, 0, 11]);
  assert.deepEqual(frames[3].frame.slice(0, 9), [0x65, 9, 0, 11, 1, 0, 0, 0, 10]);
  // commit=1 solo sull'ultimo
  assert.deepEqual(frames.slice(0, 3).map((f) => f.frame[4]), [0, 0, 0]);
  assert.equal(frames[3].frame[4], 1);
});

test("buildKeyChanges: mappatura campi -> sub", () => {
  const frames = buildKeyChanges(
    [
      { index: 1, field: "liftTravel", value: 1.0 },
      { index: 1, field: "rtPress", value: 0.5 },
      { index: 1, field: "rtLift", value: 0.5 },
      { index: 1, field: "dksTravel", value: 1.0 },
      { index: 1, field: "mtTime", value: 120 },
      { index: 1, field: "deadzone", value: 0.3 },
      { index: 1, field: "topDeadzone", value: 0.3 },
      { index: 1, field: "dksModes", value: [0, 2, 3, 7] },
      { index: 1, field: "snapPartner", value: 2 },
    ],
    200,
  );
  assert.deepEqual(
    frames.map((f) => f.frame[1]),
    [1, 2, 3, 4, 5, 6, 0xFB, 8, 9],
  );
  // commit solo sull'ultimo (sub 9)
  assert.deepEqual(frames.slice(0, -1).map((f) => f.frame[4]), new Array(8).fill(0));
  assert.equal(frames[8].frame[4], 1);
});

test("buildKeyChanges: errori", () => {
  assert.throws(() => buildKeyChanges([{ index: 126, field: "travel", value: 1 }], 200), /index/);
  assert.throws(() => buildKeyChanges([{ index: 14, field: "travel", value: 5.0 }], 200), /fuori limite/);
  assert.throws(() => buildKeyChanges([{ index: 14, field: "sconosciuto", value: 1 }], 200), /campo sconosciuto/);
  assert.throws(() => buildKeyChanges([{ index: 14, field: "mode", value: { mode: "nope", rt: true } }], 200), /modo tasto/);
  assert.throws(() => buildKeyChanges("no", 200), /array/);
  assert.deepEqual(buildKeyChanges([], 200), []);
});

// --- immagine utente e impostazioni (2026-12-19) ---
import * as PX from "../js/protocol.js";

test("userpic: lettura reale (gradiente viola) e scrittura in 7 pagine", () => {
  const page0 = "e58affbd35ff9400f57000d64800a824004de58affbd35ff9400f57000d64800a824004de58affbd35ff9400f57000d64800a824004de58affbd35ff9400f570";
  const bytes = [...Buffer.from(page0, "hex"), ...new Array(320).fill(0)];
  const c = PX.decUserPic(bytes);
  assert.equal(c[0], "#e58aff");
  assert.equal(c[5], "#24004d");
  assert.equal(c.length, 128);
  const q = PX.qUserPic(0);
  assert.equal(q.length, 6);
  assert.deepEqual(q[5].frame, [0x8C, 0, 0xFF, 5]);
  const frames = PX.sUserPic(2, c);
  assert.equal(frames.length, 7);
  for (const [p, f] of frames.entries()) {
    assert.equal(f.frame.length, 64);
    assert.deepEqual(f.frame.slice(0, 6), [0x0C, 2, 0xFF, p, p === 6 ? 42 : 56, p === 6 ? 1 : 0]);
    assert.equal(f.frame[7], 0, "byte 7 riservato al checksum");
  }
  assert.deepEqual(frames[0].frame.slice(8, 11), [0xe5, 0x8a, 0xff]);
  assert.throws(() => PX.qUserPic(5));
  assert.throws(() => PX.sUserPic(5, c));
});

test("impostazioni: frame e limiti", () => {
  assert.deepEqual(PX.sReportRate(1000).frame, [0x03, 0, 3]);
  assert.throws(() => PX.sReportRate(300));
  assert.deepEqual(PX.sDebounce(4).frame, [0x06, 4]);
  assert.throws(() => PX.sDebounce(11));
  assert.deepEqual(PX.sKbOption({ os: 1, fnIndex: 0, antiMistouch: true, rtStab: 50, wasdSwap: true }).frame, [0x09, 1, 0, 1, 2, 1]);
  assert.throws(() => PX.sKbOption({ os: 0, fnIndex: 0, rtStab: 30 }));
  const real = Buffer.from("910000000000006e780078000c030c03", "hex");
  const sl = PX.decSleepTime([...real, ...new Array(48).fill(0)]);
  assert.deepEqual(sl, { b1: 0, b2: 0, bt: 120, wireless24g: 120, deepBt: 780, deepWireless24g: 780 });
  assert.deepEqual(PX.sSleepTime(sl).frame, [0x11, 0, 0, 0, 0, 0, 0, 0, 0x78, 0, 0x78, 0, 0x0c, 3, 0x0c, 3]);
  assert.throws(() => PX.sSleepTime({ ...sl, bt: 70000 }));
});

test("calibrazione: solo letture 0xFE/0xFF, decodifica u16", async () => {
  const P = await import("../js/protocol.js");
  const q = P.qCalibration(P.CAL_SUB.PROGRESS);
  assert.equal(q.length, 4);
  assert.deepEqual(q[3].frame, [0xE5, 0xFE, 1, 3]);
  assert.equal(q[0].op, "query");
  assert.deepEqual(P.qCalibration(0xFF)[0].frame, [0xE5, 0xFF, 1, 0]);
  assert.throws(() => P.qCalibration(0xFC), /0xFE o 0xFF/);
  const bytes = new Array(256).fill(0);
  bytes[0] = 0xF4; bytes[1] = 0x06; // 1780
  bytes[30] = 0x4B; bytes[31] = 0x05; // tasto 15 = 1355
  const v = P.decCalibration(bytes);
  assert.equal(v.length, 128);
  assert.equal(v[0], 1780);
  assert.equal(v[15], 1355);
  assert.throws(() => P.decCalibration(new Array(64).fill(0)), /256/);
  // nessun builder per i comandi 0x1C/0x1E nel protocollo della UI
  assert.equal(Object.values(P.OP).includes(0x1C), false);
  assert.equal(Object.values(P.OP).includes(0x1E), false);
});
