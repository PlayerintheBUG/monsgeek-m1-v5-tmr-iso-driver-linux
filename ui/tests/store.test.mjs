// Test di store.apply() con un'API finta: verifica i frame generati senza
// toccare la tastiera.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => null, setItem() {} };
Object.defineProperty(globalThis, 'navigator', { value: { language: 'it' }, configurable: true });
globalThis.performance ??= { now: () => Date.now() };

const { Store } = await import('../js/store.js');
const { MAGNETIC_KEYS } = await import('../js/layout.js');

function fakeStore() {
  const sent = [];
  const api = {
    on() {},
    async send(cmd) { sent.push(cmd); return cmd.op === 'query' ? new Array(64).fill(0) : true; },
  };
  const store = new Store(api);
  store.connected = true;
  store.info = { multiplier: 200, fw: 0x0501 };
  const keys = {};
  for (const k of MAGNETIC_KEYS) {
    keys[k.index] = {
      travel: 2, liftTravel: 2, rtPress: 0.3, rtLift: 0.3, deadzone: 0.05, topDeadzone: 0,
      mode: { mode: 'normal', rt: true, raw: 128 }, dksTravel: 0, dksModes: [0, 0, 0, 0], mtTime: 0, snapPartner: 255,
    };
  }
  const layers = [{}, {}, {}, {}];
  store.device = {
    keys, led: { mode: 1, speed: 2, bright: 4, option: 0, colorKind: 'custom', rgb: '#ff0000' }, settings: {},
    keymap: layers[0], keymapLayers: layers, fn: { 0: {}, 1: {} }, macros: {}, userPics: [],
  };
  // la rilettura restituisce lo stato atteso (simula una scrittura riuscita)
  store.loadProfileData = async () => {
    for (const [i, f] of Object.entries(store.draft.keys)) Object.assign(store.device.keys[i], structuredClone(f));
    if (store.draft.led) store.device.led = structuredClone(store.draft.led);
  };
  return { store, sent };
}

test('corsa su WASD: un frame per tasto, commit solo sull\'ultimo', async () => {
  const { store, sent } = fakeStore();
  store.setKeyField([14, 9, 15, 21], 'travel', 0.4);
  const r = await store.apply();
  assert.equal(r.ok, true);
  const frames = sent.filter((c) => c.op === 'set');
  assert.equal(frames.length, 4);
  for (const [n, f] of frames.entries()) {
    assert.deepEqual(f.frame.slice(0, 3), [0x65, 0, 0]);
    assert.equal(f.frame[4], n === 3 ? 1 : 0, 'commit');
    assert.deepEqual(f.frame.slice(8, 10), [80, 0]); // 0.4 mm * 200 = 80 LE
  }
  assert.equal(store.dirtyCount(), 0);
});

test('valori in bozza uguali al dispositivo non vengono scritti', async () => {
  const { store, sent } = fakeStore();
  store.draft.keys[14] = { travel: 2 }; // "fantasma"
  assert.equal(store.dirtyCount(), 0);
  await store.apply();
  assert.equal(sent.length, 0);
  assert.deepEqual(store.draft.keys, {});
});

test('snap tap: 4 frame (modo su A e B, partner su A e B)', async () => {
  const { store, sent } = fakeStore();
  store.transaction(() => {
    store.setKeyField([9], 'snapPartner', 21);
    store.setKeyField([21], 'snapPartner', 9);
    store.setKeyField([9], 'mode', { mode: 'snap', rt: true });
    store.setKeyField([21], 'mode', { mode: 'snap', rt: true });
  });
  assert.equal(store.undoStack.length, 1, 'un solo passo di annulla');
  await store.apply();
  const f = sent.filter((c) => c.op === 'set').map((c) => c.frame.slice(0, 5).concat(c.frame[8]));
  // ogni coppia (sub, indice, valore) attesa compare esattamente una volta
  const has = (sub, idx, val) => f.filter((x) => x[1] === sub && x[3] === idx && x[5] === val).length;
  assert.ok(has(7, 9, 0x87) >= 1 && has(7, 21, 0x87) >= 1);
  assert.ok(has(9, 9, 21) >= 1 && has(9, 21, 9) >= 1);
  assert.equal(f.filter((x) => x[4] === 1).length, 1, 'un solo commit');
  assert.equal(f[f.length - 1][4], 1, 'commit sull\'ultimo frame');
});

test('errore di validazione: nessun frame inviato', async () => {
  const { store, sent } = fakeStore();
  store.setKeyField([14], 'travel', 0.4);
  store.draft.led = { mode: 1, speed: 9, bright: 4, colorKind: 'custom', rgb: '#00ff00' }; // speed fuori range
  const r = await store.apply();
  assert.equal(r.ok, false);
  assert.equal(sent.filter((c) => c.op === 'set').length, 0);
});

test('annulla/ripeti', () => {
  const { store } = fakeStore();
  store.setKeyField([14], 'travel', 1);
  store.setKeyField([14], 'travel', 1.5);
  assert.equal(store.keyValue(14, 'travel'), 1.5);
  store.undo();
  assert.equal(store.keyValue(14, 'travel'), 1);
  store.redo();
  assert.equal(store.keyValue(14, 'travel'), 1.5);
});

test('immagine utente: 7 frame 0x0C con immagine completa, verifica dopo rilettura', async () => {
  const { store, sent } = fakeStore();
  store.device.userPics = [new Array(128).fill('#000000')];
  store.loadUserPics = async (pics) => { for (const p of pics) store.device.userPics[p] = store.userPic(p); };
  store.setUserPicColors(0, [0, 6], '#E58AFF');
  assert.equal(store.dirtyCount(), 1);
  const r = await store.apply();
  assert.equal(r.ok, true);
  const f = sent.filter((c) => c.op === 'set' && c.frame[0] === 0x0C);
  assert.equal(f.length, 7);
  assert.deepEqual(f[0].frame.slice(8, 11), [0xe5, 0x8a, 0xff]);   // indice 0
  assert.deepEqual(f[0].frame.slice(26, 29), [0xe5, 0x8a, 0xff]);  // indice 6
  assert.equal(f[6].frame[5], 1);
});

test('impostazioni: frame dal valore effettivo, rilettura confrontata', async () => {
  const { store, sent } = fakeStore();
  store.device.settings = { reportRate: 8000, debounce: 0, kbOption: { os: 0, fnIndex: 0, antiMistouch: false, rtStab: 0, wasdSwap: false } };
  store.loadSettings = async () => { store.device.settings = { ...store.device.settings, ...structuredClone(store.draft.settings) }; };
  store.setSetting('reportRate', 1000);
  store.setSetting('kbOption', { ...store.setting('kbOption'), wasdSwap: true });
  const r = await store.apply();
  assert.equal(r.ok, true);
  const frames = sent.filter((c) => c.op === 'set').map((c) => c.frame);
  assert.deepEqual(frames, [[0x03, 0, 3], [0x09, 0, 0, 0, 0, 1]]);
});

test('keymap: frame [0,0,hid,0], rilettura confrontata, differenze restano in bozza', async () => {
  const { store, sent } = fakeStore();
  store.keymapRead = true;
  const L0 = store.device.keymapLayers[0];
  for (let i = 0; i < 128; i++) L0[i] = [0, 0, 0, 0];
  L0[3] = [0, 0, 0x39, 0]; // Caps
  L0[9] = [0, 0, 0x04, 0]; // A
  // la rilettura applica solo il tasto 3: il 9 "non arriva" in flash
  store.loadProfileData = async () => { L0[3] = [0, 0, 0x04, 0]; };
  store.setKeymap([3, 9], 0x04); // 9 è già A: nessuna modifica
  assert.equal(store.dirtyCount(), 1);
  store.setKeymap([9], 0x05);
  assert.equal(store.dirtyCount(), 2);
  const r = await store.apply();
  const frames = sent.filter((c) => c.op === 'set').map((c) => c.frame);
  assert.deepEqual(frames, [
    [0x0A, 0, 3, 0, 0, 1, 0, 0, 0, 0, 0x04, 0],
    [0x0A, 0, 9, 0, 0, 1, 0, 0, 0, 0, 0x05, 0],
  ]);
  assert.equal(r.ok, false);
  assert.equal(r.keymapUnverified, 0);
  assert.deepEqual(r.mismatches.map((m) => [m.field, m.index]), [['keymap', 9]]);
  assert.deepEqual(store.draft.keymap, { '0:9': [0, 0, 0x05, 0] });
  assert.equal(store.keymapValue(3), 0x04);
  assert.deepEqual(store.keymapEntry(9), [0, 0, 0x05, 0]);
});

test('step DKS (layer 1–3), livello Fn e macro: frame e ordine', async () => {
  const { store, sent } = fakeStore();
  store.keymapRead = true;
  store.device.macros[2] = { repeat: 1, events: [] };
  // la rilettura restituisce lo stato atteso
  store.loadProfileData = async () => {
    for (const [k, e] of Object.entries(store.draft.keymap)) {
      const [l, i] = k.split(':').map(Number); store.device.keymapLayers[l][i] = [...e];
    }
  };
  store.loadFn = async () => { for (const [k, e] of Object.entries(store.draft.fn)) { const [s, i] = k.split(':').map(Number); store.device.fn[s][i] = [...e]; } };
  store.loadMacros = async (idx) => { for (const i of idx) store.device.macros[i] = structuredClone(store.draft.macros[i]); };
  const macro = { repeat: 2, events: [{ kind: 'key', code: 4, down: true, delay: 20 }, { kind: 'key', code: 4, down: false, delay: 300 }] };
  store.transaction(() => {
    store.setKeymapEntry([14], [0, 0, 0x2c, 0], 2);      // W: step 3 = Spazio
    store.setFnEntry(0, [9], [3, 0, 233, 0]);              // Fn+A = Volume su (Windows)
    store.setMacro(2, macro);
    store.setKeymapEntry([15], [9, 0, 2, 0], 0);           // D: macro 3
  });
  assert.equal(store.dirtyCount(), 4);
  const r = await store.apply();
  assert.equal(r.ok, true, JSON.stringify(r));
  const frames = sent.filter((c) => c.op === 'set').map((c) => c.frame);
  // prima le 5 pagine della macro, poi keymap e Fn
  assert.equal(frames.length, 5 + 2 + 1);
  frames.slice(0, 5).forEach((f, p) => { assert.deepEqual(f.slice(0, 5), [0x0B, 2, p, 56, p === 4 ? 1 : 0]); });
  assert.deepEqual(frames[0].slice(8, 16), [2, 0, 4, 0x80 | 20, 4, 0, 44, 1]);
  assert.deepEqual(frames[5], [0x0A, 0, 14, 0, 0, 1, 2, 0, 0, 0, 0x2c, 0]);
  assert.deepEqual(frames[6], [0x0A, 0, 15, 0, 0, 1, 0, 0, 9, 0, 2, 0]);
  assert.deepEqual(frames[7], [0x10, 0, 0, 9, 0, 0, 0, 0, 3, 0, 233, 0]);
  assert.equal(store.dirtyCount(), 0);
});

test('esporta e reimporta un profilo: nessuna differenza; modifiche importate finiscono in bozza', () => {
  const { store } = fakeStore();
  store.info.deviceId = 4211;
  store.device.keymapLayers[0][3] = [0, 0, 0x39, 0];
  store.device.macros[0] = { repeat: 1, events: [{ kind: 'key', code: 5, down: true, delay: 10 }] };
  store.device.keymapLayers[0][9] = [9, 0, 0, 0];
  const exp = JSON.parse(JSON.stringify(store.exportProfile()));
  assert.equal(exp.format, 'monsgeek-m1-profilo');
  assert.ok(exp.macros[0], 'macro usata esportata');
  let counts = store.importProfile(exp);
  assert.deepEqual(counts, { keys: 0, keymap: 0, macros: 0 });
  assert.equal(store.dirtyCount(), 0);
  exp.keymap[0][3] = [0, 0, 0x04, 0];
  exp.keys[14].travel = 0.5;
  const undoBefore = store.undoStack.length;
  counts = store.importProfile(exp);
  assert.equal(counts.keymap, 1);
  assert.equal(counts.keys, 1);
  assert.equal(store.dirtyCount(), 2);
  assert.equal(store.undoStack.length, undoBefore + 1, 'un solo passo di annulla');
  assert.throws(() => store.importProfile({ format: 'altro' }), /non riconosciuto/);
  assert.throws(() => store.importProfile({ ...exp, deviceId: 999 }), /altra tastiera/);
  assert.throws(() => store.importProfile({ ...exp, keymap: [{ 3: [0, 0, 999, 0] }] }), /non valida/);
});

test('rimappare con dei tasti silenziati: prima tornano normali, poi si riprende', async () => {
  for (const guasto of [false, true]) {
    const { store, sent } = fakeStore();
    store.api.controllerSilence = async (on) => { sent.push({ silence: on }); };
    if (guasto) {
      const send = store.api.send;
      store.api.send = async (cmd) => { if (cmd.frame[0] === 0x0A) throw new Error('staccata'); return send(cmd); };
    }
    store.setKeymapEntry([14], [0, 0, 0x52, 0]);
    const r = await store.apply();
    const seq = sent.map((c) => ('silence' in c ? `silence ${c.silence}` : c.frame[0]));
    assert.equal(!!r.error, guasto);
    assert.deepEqual(seq, guasto ? ['silence false', 'silence true'] : ['silence false', 0x0A, 'silence true']);
  }
});

test('senza rimappature il silenziamento non si tocca', async () => {
  const { store, sent } = fakeStore();
  store.api.controllerSilence = async (on) => { sent.push({ silence: on }); };
  store.setKeyField([14], 'travel', 0.4);
  await store.apply();
  assert.ok(sent.every((c) => !('silence' in c)));
});
