// Stato dell'applicazione: dati letti dalla tastiera, bozza delle modifiche,
// selezione, profondità live, annulla/ripeti e applicazione con rilettura.
//
// Regola: la UI mostra sempre il valore "effettivo" = bozza ?? dispositivo.
// Niente viene scritto finché l'utente non preme Applica; dopo la scrittura
// i dati toccati vengono riletti dalla tastiera e confrontati con la bozza.

import * as P from './protocol.js';
import { MAGNETIC_KEYS, KEY_BY_INDEX } from './layout.js';

/** Campi per-tasto, nell'ordine in cui la UI li mostra, con il sub di lettura. */
export const KEY_FIELDS = {
  travel: P.SUB.PRESS,
  liftTravel: P.SUB.LIFT,
  rtPress: P.SUB.RT_PRESS,
  rtLift: P.SUB.RT_LIFT,
  deadzone: P.SUB.BOTTOM_DEADZONE,
  topDeadzone: P.SUB.TOP_DEADZONE,
  mode: P.SUB.KEY_MODE,
  dksTravel: P.SUB.DKS_TRAVEL,
  dksModes: P.SUB.DKS_MODES,
  mtTime: P.SUB.MT_TIME,
  snapPartner: P.SUB.SNAP_PARTNER,
};
/** Sola lettura (fase 1). */
const READ_ONLY_SUBS = { switchType: P.SUB.SWITCH_TYPE };

const HISTORY_MAX = 100;
const SETTLE_AFTER_COMMIT_MS = 400;
// 0x0A con "salva" riscrive la flash; 0x8A la rilegge (provato: ok dopo 500 ms).
const SETTLE_AFTER_KEYMAP_MS = 700;

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Store {
  constructor(api) {
    this.api = api;
    this.listeners = new Map();

    this.connected = false; // driver raggiungibile e tastiera presente
    this.driverOnline = false;
    this.loading = false;
    this.busy = false; // applicazione in corso
    this.lastError = null;

    this.info = null; // { deviceId, fw, multiplier, precision, gamepad }
    this.profile = 0;
    this.keymapRead = false;
    this.device = { keys: {}, led: null, settings: {}, keymap: {}, userPics: [] };
    this.draft = this.emptyDraft();
    this.undoStack = [];
    this.redoStack = [];

    this.selection = new Set();
    this.focus = null;
    this.inTx = false; // indice del tasto mostrato nell'ispettore

    this.depth = new Float32Array(128); // mm
    this.depthStamp = new Float64Array(128);

    // Indici rilevati dagli eventi di profondità (per confermare il layout).
    this.seenIndices = new Set();

    api.on('open', () => { this.driverOnline = true; this.emit('status'); });
    api.on('close', () => { this.driverOnline = false; this.connected = false; this.emit('status'); });
    api.on('device', (m) => this.onDevice(m));
    api.on('depth', (m) => this.onDepth(m));
  }

  // ---------------------------------------------------------------- eventi
  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return () => this.listeners.get(event).delete(fn);
  }
  emit(event, data) {
    for (const fn of this.listeners.get(event) ?? []) {
      try { fn(data); } catch (e) { console.error(`store ${event}`, e); }
    }
  }

  // --------------------------------------------------- connessione e lettura
  async onDevice(m) {
    this.connected = !!m.connected;
    this.emit('status');
    if (this.connected) {
      try {
        await this.loadAll();
        await this.api.setDepthStream(true);
        await this.api.send(P.sMagnetismReport(true));
      } catch (e) {
        this.fail(e);
      }
    }
  }

  fail(e) {
    console.error(e);
    this.lastError = e.message || String(e);
    this.emit('error', this.lastError);
  }

  async loadAll() {
    this.loading = true;
    this.emit('status');
    try {
      const usb = P.decUsbVersion(await this.api.send(P.qUsbVersion()));
      const feat = P.decFeatureList(await this.api.send(P.qFeatureList()));
      const multiplier = P.multiplierFrom(feat, usb.fw);
      this.info = { ...usb, ...feat, multiplier };
      this.profile = P.decProfile(await this.api.send(P.qProfile()));
      await this.loadProfileData();
      await this.loadSettings();
      await this.loadUserPics();
    } finally {
      this.loading = false;
      this.emit('status');
      this.emit('change');
    }
  }

  /** Dati che dipendono dal profilo attivo: parametri per-tasto e luci. */
  async loadProfileData() {
    const m = this.info.multiplier;
    const arrays = {};
    for (const [field, sub] of Object.entries({ ...KEY_FIELDS, ...READ_ONLY_SUBS })) {
      const bytes = await this.api.queryAll(P.qMagnetismPages(sub));
      arrays[field] = P.decMagnetism(sub, bytes, m);
    }
    const keys = {};
    for (const k of MAGNETIC_KEYS) {
      const o = {};
      for (const f of Object.keys(arrays)) o[f] = arrays[f][k.index];
      keys[k.index] = o;
    }
    this.device.keys = keys;
    this.device.led = P.decLedParam(await this.api.send(P.qLedParam()));
    await this.loadKeymap();
  }

  /**
   * Keymap (layer 0) del profilo attivo via 0x8A: voci da 4 byte per indice.
   * Se la lettura fallisce si ripiega sul keymap di fabbrica (keymapRead = false).
   */
  async loadKeymap() {
    try {
      const entries = P.decKeymap(await this.api.queryAll(P.qKeymap(this.profile, 0)));
      this.device.keymap = Object.fromEntries(entries.map((e, i) => [i, e]));
      this.keymapRead = true;
    } catch (e) {
      console.warn('keymap non letto: uso quello di fabbrica', e);
      this.device.keymap = Object.fromEntries(MAGNETIC_KEYS.filter((k) => k.hid).map((k) => [k.index, P.keymapEntryForHid(k.hid)]));
      this.keymapRead = false;
    }
  }

  async loadSettings() {
    const s = {};
    const tryRead = async (name, q, dec) => {
      try { s[name] = dec(await this.api.send(q)); } catch (e) { s[name] = null; }
    };
    await tryRead('reportRate', P.qReportRate(), P.decReportRate);
    await tryRead('debounce', P.qDebounce(), P.decDebounce);
    await tryRead('kbOption', P.qKbOption(), P.decKbOption);
    await tryRead('sleep', P.qSleepTime(), P.decSleepTime);
    await tryRead('autoOs', P.qAutoOs(), P.decAutoOs);
    this.device.settings = s;
  }

  /**
   * Immagini utente (colori per tasto): 5 immagini in un'unica pagina flash,
   * non legate al profilo. `pics` = indici da rileggere (default tutti).
   */
  async loadUserPics(pics = [0, 1, 2, 3, 4]) {
    for (const pic of pics) {
      try {
        this.device.userPics[pic] = P.decUserPic(await this.api.queryAll(P.qUserPic(pic)));
      } catch (e) {
        console.warn(`immagine utente ${pic} non letta`, e);
        this.device.userPics[pic] ??= null;
      }
    }
  }

  // ------------------------------------------------------- profondità live
  onDepth(m) {
    if (!this.info) return;
    const now = performance.now();
    for (const [k, raw] of m.keys) {
      if (k > 127) continue;
      this.depth[k] = P.depthToMm(raw, this.info.multiplier);
      this.depthStamp[k] = now;
      if (!this.seenIndices.has(k)) {
        this.seenIndices.add(k);
        if (!KEY_BY_INDEX.has(k)) console.warn(`profondità da un indice non nel layout: ${k}`);
      }
    }
    this.emit('depth', m.keys);
  }

  // ---------------------------------------------------------------- bozza
  emptyDraft() { return { keys: {}, led: null, keymap: {}, userPics: {}, settings: {} }; }

  /** Valore effettivo di un campo per-tasto. */
  keyValue(index, field) {
    const d = this.draft.keys[index];
    if (d && field in d) return d[field];
    return this.device.keys[index]?.[field];
  }

  isKeyFieldDirty(index, field) {
    const d = this.draft.keys[index];
    return !!d && field in d;
  }

  get led() { return this.draft.led ?? this.device.led; }

  /** hid del tasto normale assegnato (bozza ?? letto), null per voci speciali. */
  keymapValue(index) { return this.draft.keymap[index] ?? P.keymapEntryHid(this.device.keymap[index]); }

  /** Voce effettiva da 4 byte (bozza ?? letta), o null se sconosciuta. */
  keymapEntry(index) {
    const d = this.draft.keymap[index];
    return d !== undefined ? P.keymapEntryForHid(d) : (this.device.keymap[index] ?? null);
  }

  /** Colore effettivo (bozza ?? letto) del tasto `index` nell'immagine `pic`. */
  userPicColor(pic, index) {
    return this.draft.userPics[pic]?.[index] ?? this.device.userPics[pic]?.[index] ?? null;
  }

  /** Immagine completa effettiva (128 colori) o null se non letta. */
  userPic(pic) {
    const dev = this.device.userPics[pic];
    if (!dev) return null;
    const d = this.draft.userPics[pic] ?? {};
    return dev.map((c, i) => d[i] ?? c);
  }

  /** Impostazione effettiva: reportRate, debounce, kbOption {...}, sleep {...}. */
  setting(name) { return this.draft.settings[name] ?? this.device.settings[name] ?? null; }

  snapshot() { return clone(this.draft); }

  pushHistory() {
    if (this.inTx) return; // dentro una transazione: un solo passo
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > HISTORY_MAX) this.undoStack.shift();
    this.redoStack = [];
  }

  /**
   * Raggruppa più modifiche in un solo passo di annulla e un solo evento
   * 'change' (es. Rapid Trigger su tasti con modalità diverse, reset).
   */
  transaction(fn) {
    if (this.inTx) { fn(); return; }
    this.pushHistory();
    this.inTx = true;
    try { fn(); } finally { this.inTx = false; this.emit('change'); }
  }

  changed() { if (!this.inTx) this.emit('change'); }

  /** Imposta un campo per più tasti (un solo passo di annulla). */
  setKeyField(indices, field, value) {
    this.pushHistory();
    for (const i of indices) {
      const devVal = this.device.keys[i]?.[field];
      const d = (this.draft.keys[i] ??= {});
      if (same(devVal, value)) delete d[field];
      else d[field] = clone(value);
      if (Object.keys(d).length === 0) delete this.draft.keys[i];
    }
    this.changed();
  }

  setLed(patch) {
    this.pushHistory();
    const next = { ...this.led, ...patch };
    this.draft.led = same(next, this.device.led) ? null : next;
    this.changed();
  }

  /**
   * Colori per tasto in bozza. `colors`: un "#rrggbb" per tutti gli `indices`
   * oppure una funzione (index) => "#rrggbb" (gradienti, riempimenti).
   */
  setUserPicColors(pic, indices, colors) {
    if (!this.device.userPics[pic]) return;
    this.pushHistory();
    const d = (this.draft.userPics[pic] ??= {});
    for (const i of indices) {
      const c = (typeof colors === 'function' ? colors(i) : colors)?.toLowerCase();
      if (!c) continue;
      if (this.device.userPics[pic][i] === c) delete d[i]; else d[i] = c;
    }
    if (!Object.keys(d).length) delete this.draft.userPics[pic];
    this.changed();
  }

  /** Impostazione in bozza (oggetto intero per kbOption e sleep). */
  setSetting(name, value) {
    this.pushHistory();
    if (same(value, this.device.settings[name])) delete this.draft.settings[name];
    else this.draft.settings[name] = clone(value);
    this.changed();
  }

  setKeymap(indices, hid) {
    this.pushHistory();
    for (const i of indices) {
      if (P.keymapEntryHid(this.device.keymap[i]) === hid) delete this.draft.keymap[i];
      else this.draft.keymap[i] = hid;
    }
    this.changed();
  }

  undo() {
    if (!this.undoStack.length) return;
    this.redoStack.push(this.snapshot());
    this.draft = this.undoStack.pop();
    this.emit('change');
  }

  redo() {
    if (!this.redoStack.length) return;
    this.undoStack.push(this.snapshot());
    this.draft = this.redoStack.pop();
    this.emit('change');
  }

  discard() {
    if (!this.dirtyCount()) return;
    this.pushHistory();
    this.draft = this.emptyDraft();
    this.emit('change');
  }

  /** Elenco leggibile delle modifiche in bozza. */
  changes() {
    const out = [];
    for (const [i, fields] of Object.entries(this.draft.keys)) {
      for (const [field, value] of Object.entries(fields)) {
        const from = this.device.keys[i]?.[field];
        if (nearlySame(from, value)) continue; // bozza "fantasma": uguale al dispositivo
        out.push({ kind: 'key', index: Number(i), field, from, to: value });
      }
    }
    if (this.draft.led && !ledSame(this.draft.led, this.device.led)) {
      out.push({ kind: 'led', from: this.device.led, to: this.draft.led });
    }
    for (const [i, hid] of Object.entries(this.draft.keymap)) {
      if (P.keymapEntryHid(this.device.keymap[i]) === hid) continue; // fantasma
      out.push({ kind: 'keymap', index: Number(i), from: this.device.keymap[i], to: hid });
    }
    for (const [pic, colors] of Object.entries(this.draft.userPics)) {
      const n = Object.entries(colors).filter(([i, c]) => this.device.userPics[pic]?.[i] !== c).length;
      if (n) out.push({ kind: 'userpic', pic: Number(pic), keys: n });
    }
    for (const [name, value] of Object.entries(this.draft.settings)) {
      if (!same(value, this.device.settings[name])) out.push({ kind: 'setting', name, from: this.device.settings[name], to: value });
    }
    return out;
  }

  dirtyCount() { return this.changes().length; }

  // ------------------------------------------------------------- selezione
  select(indices, mode = 'replace') {
    if (mode === 'replace') this.selection = new Set(indices);
    else if (mode === 'add') for (const i of indices) this.selection.add(i);
    else if (mode === 'toggle') for (const i of indices) {
      if (this.selection.has(i)) this.selection.delete(i); else this.selection.add(i);
    }
    const last = [...indices].pop();
    if (last !== undefined && this.selection.has(last)) this.focus = last;
    else if (!this.selection.has(this.focus)) this.focus = [...this.selection].pop() ?? null;
    this.emit('selection');
  }

  selectAll() { this.select(MAGNETIC_KEYS.map((k) => k.index)); }
  clearSelection() { this.select([]); }

  /** Valore comune ai tasti selezionati, oppure `MIXED` se diversi. */
  common(field, indices = this.selection) {
    let first; let init = false;
    for (const i of indices) {
      const v = this.keyValue(i, field);
      if (!init) { first = v; init = true; } else if (!same(first, v)) return MIXED;
    }
    return init ? first : undefined;
  }

  // ------------------------------------------------------------- applica
  async apply() {
    if (this.busy || !this.connected) return null;
    const changes = this.changes();
    if (!changes.length) {
      // eventuali valori in bozza uguali al dispositivo: si ripulisce e basta
      this.draft = this.emptyDraft();
      this.emit('change');
      return { ok: true, written: 0, mismatches: [] };
    }
    this.busy = true;
    this.emit('status');
    const m = this.info.multiplier;
    let written = 0;
    const touchedFields = new Set();
    try {
      // Tutti i frame vengono costruiti (e validati da protocol.js) PRIMA di
      // inviarne uno: un errore su luci o keymap non deve lasciare a metà i
      // parametri dei tasti già salvati in flash dal commit di 0x65.
      const keyChanges = [];
      for (const c of changes) {
        if (c.kind !== 'key') continue;
        const fields = this.draft.keys[c.index];
        touchedFields.add(c.field);
        const modeChange = changes.find((x) => x.kind === 'key' && x.index === c.index && x.field === 'mode');
        if (c.field === 'snapPartner' && modeChange?.to?.mode === 'snap') continue; // nei 4 frame snap
        let value = c.to;
        if (c.field === 'mode') {
          // la modalità si scrive sempre insieme al suo Rapid Trigger
          const rt = typeof value.rt === 'boolean' ? value.rt : !!this.device.keys[c.index]?.mode?.rt;
          value = { mode: value.mode, rt };
        }
        const entry = { index: c.index, field: c.field, value };
        if (c.field === 'mode' && value.mode === 'snap' && fields?.snapPartner !== undefined) {
          entry.snapPartner = fields.snapPartner;
        }
        keyChanges.push(entry);
      }
      const keyFrames = keyChanges.length ? P.buildKeyChanges(keyChanges, m) : [];
      const ledChange = changes.find((c) => c.kind === 'led');
      const ledFrame = ledChange ? P.sLedParam(ledChange.to) : null;
      const keymapFrames = changes.filter((c) => c.kind === 'keymap')
        .map((c) => P.sKeymapKey(this.profile, 0, c.index, c.to));
      const picChanges = changes.filter((c) => c.kind === 'userpic');
      const picFrames = picChanges.flatMap((c) => P.sUserPic(c.pic, this.userPic(c.pic)));
      const settingFrames = changes.filter((c) => c.kind === 'setting').map((c) => SETTING_ENCODERS[c.name](c.to));

      // 1. per-tasto (0x65): un solo gruppo, commit sull'ultimo frame.
      for (const frame of keyFrames) { await this.api.send(frame); written++; }
      if (keyFrames.length) await sleep(SETTLE_AFTER_COMMIT_MS);
      // 2. luci (0x07)
      if (ledFrame) { await this.api.send(ledFrame); written++; }
      // 3. keymap (0x0A) per singolo tasto, layer 0 del profilo attivo
      for (const frame of keymapFrames) { await this.api.send(frame); written++; }
      if (keymapFrames.length) await sleep(SETTLE_AFTER_KEYMAP_MS); // salvataggio in flash, poi 0x8A
      // 4. immagini utente (0x0C): 7 pagine, l'ultima fa salvare in flash
      for (const frame of picFrames) { await this.api.send(frame); written++; }
      if (picFrames.length) await sleep(SETTLE_AFTER_COMMIT_MS);
      // 5. impostazioni (0x03/0x06/0x09/0x11)
      for (const frame of settingFrames) { await this.api.send(frame); written++; }
      if (settingFrames.length) await sleep(SETTLE_AFTER_COMMIT_MS);
      // 6. rilettura e confronto
      const expectPics = Object.fromEntries(picChanges.map((c) => [c.pic, this.userPic(c.pic)]));
      const expectSettings = clone(this.draft.settings);
      const expectKeys = clone(this.draft.keys);
      const expectLed = clone(this.draft.led);
      const expectKeymap = Object.fromEntries(changes.filter((c) => c.kind === 'keymap').map((c) => [c.index, c.to]));
      await this.loadProfileData();
      const mismatches = [];
      for (const [i, fields] of Object.entries(expectKeys)) {
        for (const [field, value] of Object.entries(fields)) {
          const got = this.device.keys[i]?.[field];
          if (!nearlySame(got, value)) mismatches.push({ index: Number(i), field, expected: value, got });
        }
      }
      if (expectLed && !ledSame(expectLed, this.device.led)) {
        mismatches.push({ field: 'led', expected: expectLed, got: this.device.led });
      }
      if (picChanges.length) await this.loadUserPics(picChanges.map((c) => c.pic));
      for (const [pic, colors] of Object.entries(expectPics)) {
        const got = this.device.userPics[pic];
        const bad = colors.filter((c, i) => i < P.USERPIC_KEYS && got?.[i] !== c).length;
        if (bad) mismatches.push({ field: 'userpic', pic: Number(pic), keys: bad, expected: colors, got });
      }
      if (Object.keys(expectSettings).length) await this.loadSettings();
      for (const [name, value] of Object.entries(expectSettings)) {
        if (!same(this.device.settings[name], value)) mismatches.push({ field: 'setting', name, expected: value, got: this.device.settings[name] });
      }
      // Keymap riletto da loadProfileData (0x8A legge la flash). Se la lettura
      // non è disponibile lo si tiene come "applicato" localmente.
      if (this.keymapRead) {
        for (const [i, hid] of Object.entries(expectKeymap)) {
          const got = this.device.keymap[i];
          if (P.keymapEntryHid(got) !== hid) mismatches.push({ field: 'keymap', index: Number(i), expected: hid, got });
        }
      } else {
        for (const [i, hid] of Object.entries(expectKeymap)) this.device.keymap[i] = P.keymapEntryForHid(hid);
      }
      this.draft = this.emptyDraft();
      for (const mm of mismatches) {
        if (mm.field === 'keymap') this.draft.keymap[mm.index] = mm.expected;
        else if (mm.index !== undefined) (this.draft.keys[mm.index] ??= {})[mm.field] = mm.expected;
        else if (mm.field === 'led') this.draft.led = mm.expected;
        else if (mm.field === 'setting') this.draft.settings[mm.name] = mm.expected;
        else if (mm.field === 'userpic') {
          this.draft.userPics[mm.pic] = Object.fromEntries(mm.expected.map((c, i) => [i, c]).filter(([i, c]) => mm.got?.[i] !== c));
        }
      }
      this.undoStack = [];
      this.redoStack = [];
      return { ok: mismatches.length === 0, written, mismatches, keymapUnverified: this.keymapRead ? 0 : Object.keys(expectKeymap).length };
    } catch (e) {
      this.fail(e);
      return { ok: false, written, error: e.message, blocked: !!e.blocked };
    } finally {
      this.busy = false;
      this.emit('status');
      this.emit('change');
    }
  }

  async switchProfile(p) {
    if (this.busy || !this.connected || p === this.profile) return;
    this.busy = true;
    this.emit('status');
    try {
      await this.api.send(P.sProfile(p));
      await sleep(300);
      this.profile = P.decProfile(await this.api.send(P.qProfile()));
      this.draft = this.emptyDraft();
      this.undoStack = [];
      this.redoStack = [];
      await this.loadProfileData();
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
      this.emit('status');
      this.emit('change');
    }
  }
}

export const MIXED = Symbol('mixed');

/** Impostazione → frame (protocol.js). */
const SETTING_ENCODERS = {
  reportRate: (v) => P.sReportRate(v),
  debounce: (v) => P.sDebounce(v),
  kbOption: (v) => P.sKbOption(v),
  sleep: (v) => P.sSleepTime(v),
};
export const EDITABLE_SETTINGS = Object.keys(SETTING_ENCODERS);

function nearlySame(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 0.006;
  return same(a, b);
}

function ledSame(a, b) {
  if (!a || !b) return false;
  const keys = ['mode', 'speed', 'bright'];
  if (keys.some((k) => a[k] !== b[k])) return false;
  const lm = P.LIGHT_MODES.find((x) => x.id === a.mode);
  if (lm?.options && (a.option ?? 0) !== (b.option ?? 0)) return false;
  if (lm?.color) {
    if (a.colorKind !== b.colorKind) return false;
    if (a.colorKind === 'custom' && a.rgb?.toLowerCase() !== b.rgb?.toLowerCase()) return false;
  }
  return true;
}
