// Keycap: stato e salvataggio dell'anteprima grafica dei keycap personalizzati.
// È SOLO un'anteprima sullo schermo: non scrive nulla sulla tastiera e non
// passa da store.draft né da Applica.
//
// Modello dati:
//   design = {
//     version: 1,
//     legends: 'front' | 'top' | 'both' | 'none',   // default 'front'
//     base: { kind: 'stock' } | { kind: 'solid', color: '#rrggbb' },
//     colors: { [code]: '#rrggbb' },                // colore base per singolo tasto
//     board: null | Art,                            // un'immagine stesa su tutta la tastiera
//     keys: { [code]: Art },                        // immagine per tasto: precede su board
//   }
//   Art = { image: string(id), scale: 1, x: 0, y: 0, rot: 0, sides: true, span: string[] | null }
//     scale 0.2..5 (1 = l'immagine copre l'area), x/y -1..1, rot gradi -180..180,
//     sides = l'immagine continua sui lati del tasto,
//     span = null: l'immagine si ripete intera sul tasto; array di code: l'immagine
//     è stesa una volta sola sul rettangolo che contiene quei tasti.
//
// Il modulo è importabile in Node: nessun accesso a window/document/indexedDB
// a livello di modulo; dentro i metodi tutto è protetto e, se IndexedDB manca
// o fallisce, la classe funziona lo stesso in memoria.

import { KEYS } from './layout.js';

// Codici validi: i tasti veri, esclusi i knob (non hanno indice firmware).
const KEY_CODES = new Set(KEYS.filter((k) => !k.knob).map((k) => k.code));
const LEGENDS = new Set(['front', 'top', 'both', 'none']);
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/gif']);
const MAX_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_IMAGE_SIDE = 2048; // lato massimo dopo il ridimensionamento
const SAVE_DELAY = 300; // ms: gli slider emettono molti cambi
const DB_NAME = 'm1-keycaps';

export function defaultDesign() {
  return { version: 1, legends: 'front', base: { kind: 'stock' }, colors: {}, board: null, keys: {} };
}

function clampNum(v, def, min, max) {
  const n = typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n)) return def; // NaN/Infinity → default
  return Math.min(max, Math.max(min, n));
}

// Normalizza un Art; restituisce null se non è un'immagine utilizzabile.
function normalizeArt(any) {
  if (!any || typeof any !== 'object' || Array.isArray(any)) return null;
  if (typeof any.image !== 'string' || !any.image) return null;
  let span = null;
  if (Array.isArray(any.span)) {
    const codes = [...new Set(any.span.filter((c) => typeof c === 'string' && KEY_CODES.has(c)))];
    span = codes.length ? codes : null;
  }
  return {
    image: any.image,
    scale: clampNum(any.scale, 1, 0.2, 5),
    x: clampNum(any.x, 0, -1, 1),
    y: clampNum(any.y, 0, -1, 1),
    rot: clampNum(any.rot, 0, -180, 180),
    sides: typeof any.sides === 'boolean' ? any.sides : true,
    span,
  };
}

function normalizeDesignInner(any) {
  const d = defaultDesign();
  if (!any || typeof any !== 'object' || Array.isArray(any)) return d;

  if (typeof any.legends === 'string' && LEGENDS.has(any.legends)) d.legends = any.legends;

  const b = any.base;
  if (b && typeof b === 'object' && !Array.isArray(b)) {
    if (b.kind === 'stock') d.base = { kind: 'stock' };
    else if (b.kind === 'solid' && typeof b.color === 'string' && COLOR_RE.test(b.color)) {
      d.base = { kind: 'solid', color: b.color.toLowerCase() };
    }
  }

  if (any.colors && typeof any.colors === 'object' && !Array.isArray(any.colors)) {
    for (const [code, color] of Object.entries(any.colors)) {
      // solo codice vero e colore #rrggbb: scarta anche __proto__ e simili
      if (!KEY_CODES.has(code)) continue;
      if (typeof color === 'string' && COLOR_RE.test(color)) d.colors[code] = color.toLowerCase();
    }
  }

  if (any.board != null) d.board = normalizeArt(any.board);

  if (any.keys && typeof any.keys === 'object' && !Array.isArray(any.keys)) {
    for (const [code, art] of Object.entries(any.keys)) {
      if (!KEY_CODES.has(code)) continue;
      const a = normalizeArt(art);
      if (a) d.keys[code] = a;
    }
  }
  return d;
}

/** Valida/ripulisce un oggetto (anche ostile o vecchio). Pura: non muta l'input. */
export function normalizeDesign(any) {
  try {
    return normalizeDesignInner(any);
  } catch {
    return defaultDesign(); // input ostile (getter che lanciano, proxy…)
  }
}

/** Id delle immagini non più usati da board/keys. Pura. */
export function pruneImages(design, ids) {
  const used = new Set();
  if (design?.board?.image) used.add(design.board.image);
  if (design?.keys && typeof design.keys === 'object') {
    for (const art of Object.values(design.keys)) if (art?.image) used.add(art.image);
  }
  return [...ids].filter((id) => !used.has(id));
}

/**
 * Coefficienti (per righe) della matrice 3x3 che porta un punto in mm (x a
 * destra, y verso il retro) nelle coordinate 0..1 dell'immagine (v = 0 in alto).
 * `rect` = [x0, y0, x1, y1] è l'area da coprire; scala 1 la copre tutta senza
 * deformare l'immagine; x/y spostano di una frazione dell'area. Funzione pura.
 */
export function artMatrix(art, aspect, rect) {
  const rw = rect[2] - rect[0];
  const rh = rect[3] - rect[1];
  const w = Math.max(rw, rh * aspect) * art.scale;
  const h = w / aspect;
  const cx = (rect[0] + rect[2]) / 2 + art.x * rw;
  const cy = (rect[1] + rect[3]) / 2 - art.y * rh;
  const a = (art.rot * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  // ruota al contrario il punto attorno al centro, poi scala (rot > 0 = orario)
  return [
    c / w, -s / w, 0.5 - (c * cx - s * cy) / w,
    -s / h, -c / h, 0.5 + (s * cx + c * cy) / h,
    0, 0, 1,
  ];
}

function imageError(code, message) {
  return Object.assign(new Error(message), { code });
}

function idbRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// Canvas → Blob webp (qualità .92). Se il browser non sa scrivere webp, toBlob
// ripiega da solo su png.
function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/webp', 0.92);
  });
}

export class KeycapStore {
  constructor() {
    this.design = defaultDesign();
    this.images = new Map(); // id → ImageBitmap
    this._listeners = new Map(); // evento → Set di fn
    this._fresh = new Set(); // immagini appena caricate, non ancora assegnate
    this._saveTimer = null;
    this._dbPromise = null;
  }

  /** Iscrizione a 'change' / 'error'; restituisce la funzione di disiscrizione. */
  on(ev, fn) {
    if (!this._listeners.has(ev)) this._listeners.set(ev, new Set());
    this._listeners.get(ev).add(fn);
    return () => this._listeners.get(ev)?.delete(fn);
  }

  _emit(ev, arg) {
    for (const fn of this._listeners.get(ev) ?? []) {
      try { fn(arg); } catch (e) { console.error(e); }
    }
  }

  // ---------------------------------------------------------- IndexedDB
  _openDb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (!this._dbPromise) {
      this._dbPromise = new Promise((resolve) => {
        let req;
        try { req = indexedDB.open(DB_NAME, 1); } catch { resolve(null); return; }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('design')) db.createObjectStore('design');
          if (!db.objectStoreNames.contains('images')) db.createObjectStore('images');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => { console.warn('keycaps: IndexedDB non disponibile, si usa la memoria', req.error); resolve(null); };
        req.onblocked = () => resolve(null);
      });
    }
    return this._dbPromise;
  }

  /** Carica design e immagini da IndexedDB (se presente). In memoria altrimenti. */
  async load() {
    try {
      const db = await this._openDb();
      if (!db) return;
      const txD = db.transaction('design', 'readonly');
      const saved = await idbRequest(txD.objectStore('design').get('current'));
      if (saved && typeof saved === 'object') this.design = normalizeDesign(saved);

      const txI = db.transaction('images', 'readonly');
      const store = txI.objectStore('images');
      const keysReq = store.getAllKeys();
      const valuesReq = store.getAll();
      const [keys, values] = await Promise.all([idbRequest(keysReq), idbRequest(valuesReq)]);
      if (typeof createImageBitmap === 'function') {
        for (let i = 0; i < keys.length; i++) {
          try {
            this.images.set(keys[i], await createImageBitmap(values[i]));
          } catch { /* blob illeggibile: saltato */ }
        }
      }
      this._emit('change');
    } catch (e) {
      console.warn('keycaps: caricamento non riuscito, si usa la memoria', e);
      this._emit('error', e);
    }
  }

  _scheduleSave() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => { this._saveNow(); }, SAVE_DELAY);
    this._saveTimer.unref?.(); // in Node non tiene in vita il processo
  }

  // Salvataggio ritardato: design e immagini non più usate (bitmap chiusi).
  async _saveNow() {
    this._saveTimer = null;
    const db = await this._openDb();
    if (!db) return; // sola memoria
    try {
      const tx = db.transaction(['design', 'images'], 'readwrite');
      tx.objectStore('design').put(this.design, 'current');
      const store = tx.objectStore('images');
      const keys = await idbRequest(store.getAllKeys());
      const unused = pruneImages(this.design, [...new Set([...this.images.keys(), ...keys])])
        .filter((id) => !this._fresh.has(id));
      for (const id of unused) {
        store.delete(id);
        const bitmap = this.images.get(id);
        if (bitmap) {
          try { bitmap.close?.(); } catch { /* già chiuso */ }
          this.images.delete(id);
        }
      }
      await idbDone(tx);
      if (unused.length) this._emit('change');
    } catch (e) {
      console.warn('keycaps: salvataggio IndexedDB non riuscito', e);
      this._emit('error', e);
    }
  }

  // ------------------------------------------------------------ immagini
  /** Aggiunge un file immagine; restituisce l'id. Lancia Error con code
   *  'type' | 'size' | 'decode'. */
  async addImage(file) {
    if (!file || !IMAGE_TYPES.has(file.type)) throw imageError('type', 'unsupported image type');
    if (file.size > MAX_IMAGE_BYTES) throw imageError('size', 'image too large');
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
      throw imageError('decode', 'decoding not available');
    }
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw imageError('decode', 'cannot decode image');
    }
    try {
      const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h); // mantiene l'alfa
      const blob = await canvasToBlob(canvas);
      const finalBitmap = await createImageBitmap(blob);
      bitmap.close?.();

      const id = crypto.randomUUID();
      this._fresh.add(id); // un salvataggio già in coda non deve scartarla
      this.images.set(id, finalBitmap);
      const db = await this._openDb();
      if (db) {
        try {
          const tx = db.transaction('images', 'readwrite');
          tx.objectStore('images').put(blob, id);
          await idbDone(tx);
        } catch (e) {
          console.warn('keycaps: salvataggio immagine non riuscito', e);
        }
      }
      this._emit('change');
      return id;
    } catch (e) {
      try { bitmap.close?.(); } catch { /* già chiuso */ }
      if (e?.code) throw e;
      throw imageError('decode', 'cannot decode image');
    }
  }

  // ------------------------------------------------------------- design
  /** Clona, applica il mutator, normalizza, salva (ritardato), emette change subito. */
  update(mutator) {
    const draft = structuredClone(this.design);
    mutator(draft);
    this.design = normalizeDesign(draft);
    // un'immagine caricata resta fra le miniature finché non viene usata
    this._fresh = new Set(pruneImages(this.design, this._fresh));
    this._scheduleSave();
    this._emit('change');
  }

  /** Imposta (o rimuove con null) una stessa immagine sui tasti indicati. */
  applyToKeys(codes, art) {
    this.update((d) => {
      for (const code of codes) {
        if (art == null) delete d.keys[code];
        else d.keys[code] = { ...art };
      }
    });
  }

  /** Modifica solo i campi indicati nell'Art dei tasti (crea se serve image). */
  patchKeys(codes, patch) {
    this.update((d) => {
      for (const code of codes) {
        const cur = d.keys[code];
        if (cur) d.keys[code] = { ...cur, ...patch };
        else if (typeof patch.image === 'string' && patch.image) d.keys[code] = { ...patch };
      }
    });
  }

  /** Colore base per i tasti indicati; null = ripristina l'originale. */
  setKeyColor(codes, color) {
    this.update((d) => {
      for (const code of codes) {
        if (color == null) delete d.colors[code];
        else d.colors[code] = color;
      }
    });
  }

  setBoard(art) {
    this.update((d) => { d.board = art ? { ...art } : null; });
  }

  patchBoard(patch) {
    this.update((d) => {
      if (d.board) d.board = { ...d.board, ...patch };
      else if (typeof patch.image === 'string' && patch.image) d.board = { ...patch };
    });
  }

  reset() {
    this.update((d) => {
      for (const k of Object.keys(d)) delete d[k];
      Object.assign(d, defaultDesign());
    });
  }
}
