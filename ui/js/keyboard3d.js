// Tastiera 3D: modello della M1 V5 TMR ISO (assets/m1v5.glb, generato da
// tools/model/build_keyboard.py), keycap che scendono con la profondità live,
// scritte e fessure illuminate col colore dei LED (anteprima simulata
// dell'effetto), keycap personalizzati, selezione con clic / Ctrl / Shift /
// trascinamento, viste a colori per attivazione, modalità e Rapid Trigger.
//
// Il gruppo `board` è in millimetri: X a destra, Y in alto, Z verso il fronte;
// Y = 0 è la cornice della scocca. La scena usa la stessa unità.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { KEYS } from './layout.js';
import { parseGlb } from './glb.js';
import { makeCapMaterial, stockColorAt, NO_ART } from './capmaterial.js';
import { artMatrix } from './keycaps.js';
import { PAD_COLORS } from './pad.js';
import { t } from './i18n.js';

const MODEL_URL = new URL('../assets/m1v5.glb', import.meta.url);
const AO_URL = new URL('../assets/m1v5-ao.webp', import.meta.url);
const TILT = (4.94 * Math.PI) / 180; // inclinazione della scocca
const DEPTH_GAIN = 1.5; // esagerazione visiva della corsa
const MAX_TRAVEL_MM = 4;
const PLATE_Y = -8.4;
const GLOW_Y = -1.45; // appena sotto il bordo dei keycap: la luce esce dalle fessure
const CELL = 19.05;
const HALF_W = 167;
const HALF_D = 73;

const COLORS = {
  case: 0x5a585c,
  knob: 0x5b5a5e,
  dark: 0x0b0c0e,
  metal: 0x9a9aa0,
  neutralCap: 0x1c1f25, // viste a colori: keycap scuri uguali, contano i valori
  legendIdle: 0xd4d4d8,
  legendIdleDark: 0x202126,
};

const IDLE_MS = 2500; // dopo l'ultima attività si scende a pochi fotogrammi al secondo

const RT_COLORS = { on: '#22d3ee', off: '#2a3039' };

const MODE_COLORS = {
  normal: '#3b4250',
  dks: '#f59e0b',
  mt: '#a78bfa',
  tgl_hold: '#34d399',
  tgl_dots: '#10b981',
  snap: '#f472b6',
  unknown: '#6b7280',
};

// Scritte del set originale diverse dalle etichette usate nel resto della UI.
const FRONT_LEGENDS = {
  Backspace: '←', Delete: 'Delete', IntlRo: '\\|', Quote: '\'"', AltRight: 'Alt', Space: '—',
  ShiftLeft: '⇧Shift', ShiftRight: '⇧Shift',
};

export class Keyboard3D {
  constructor(container, store) {
    this.container = container;
    this.store = store;
    this.overlay = 'led'; // led | travel | mode | rt
    this.ledPreview = true;
    this.userPicPreview = null;
    this.selectionTint = true;
    this.keys = new Map(); // indice firmware -> tasto
    this.hovered = null;
    this.pressFx = new Map(); // indice -> istante dell'ultima attivazione (effetti reattivi)
    this.wasActuated = new Set();
    this.timer = { last: performance.now(), elapsed: 0 };
    this.keycaps = null; // {design, images} da keycaps.js
    this.padMap = null; // indice -> {text, kind} per la vista 'pad' (da pad.js)
    this.artTextures = new Map(); // id immagine -> {bitmap, texture}

    this.initRenderer();
    this.board = new THREE.Group();
    this.board.rotation.x = TILT;
    this.scene.add(this.board);
    this.initInteraction();

    // Si ridisegna a piena velocità solo quando qualcosa può cambiare: input,
    // profondità live, camera in movimento. Un effetto LED animato va a 30 fps;
    // a riposo bastano pochi fotogrammi al secondo.
    this.lastActive = performance.now();
    this.lastRender = 0;
    this.wake = () => { this.lastActive = performance.now(); };
    for (const ev of ['pointermove', 'pointerdown', 'pointerup', 'wheel']) container.addEventListener(ev, this.wake, { passive: true });
    this.controls.addEventListener('change', this.wake);
    store.on('depth', this.wake);
    store.on('change', () => this.refreshStatic());
    store.on('selection', () => this.refreshSelection());

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.resize();
    this.ready = this.loadModel();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  // ------------------------------------------------------------- scena
  initRenderer() {
    const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    // Neutral conserva i colori delle immagini stampate sui keycap.
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1;
    this.container.appendChild(r.domElement);
    this.renderer = r;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(16, 1, 20, 12000);
    this.defaultCam = new THREE.Vector3(0, 43, 38);
    this.camera.position.copy(this.defaultCam).multiplyScalar(20);

    const pmrem = new THREE.PMREMGenerator(r);
    this.scene.environment = pmrem.fromScene(studioScene(), 0.03).texture;
    this.scene.environmentIntensity = 1;
    pmrem.dispose();
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(-220, 420, 180);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xa9c0ff, 0.5);
    rim.position.set(260, 160, -320);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight(0xdfe6ff, 0.7);
    fill.position.set(80, 90, 420);
    this.scene.add(fill);

    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minPolarAngle = 0.02;
    this.controls.maxPolarAngle = 1.5;
    this.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.target.set(0, -6, 4);
  }

  async loadModel() {
    try {
      const res = await fetch(MODEL_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.buildBoard(parseGlb(await res.arrayBuffer()));
    } catch (e) {
      console.error('modello 3D non caricato', e);
      this.store.emit?.('error', t('view.modelError', { err: e.message }));
      return;
    }
    this.applyKeycaps();
    this.refreshSelection();
    this.fitCamera(false);
    this.wake();
  }

  buildBoard(model) {
    const geos = model.meshes.map((m) => toGeometry(m.primitives[0]));
    const ao = new THREE.TextureLoader().load(AO_URL.href, () => this.wake());
    ao.flipY = false;
    const mats = {
      Case: new THREE.MeshStandardMaterial({ color: COLORS.case, metalness: 0.55, roughness: 0.42, aoMap: ao, aoMapIntensity: 0.9 }),
      Knob: new THREE.MeshStandardMaterial({ color: COLORS.knob, metalness: 0.25, roughness: 0.55 }),
      Dark: new THREE.MeshStandardMaterial({ color: COLORS.dark, metalness: 0, roughness: 0.85 }),
      Metal: new THREE.MeshStandardMaterial({ color: COLORS.metal, metalness: 1, roughness: 0.3 }),
    };
    this.glowTex = makeGlowTexture();
    this.outlineMat = [0, 1].map(() => makeOutlineMaterial());
    const byCode = new Map(KEYS.filter((k) => !k.knob).map((k) => [k.code, k]));
    const capNodes = new Map();
    model.nodes.forEach((n, i) => { if (n.name.startsWith('key_')) capNodes.set(i, { n, code: n.name.slice(4) }); });
    const labels = new Map(); // indice del nodo tasto -> {front, top}
    for (const n of model.nodes) {
      const m = /^(front|top)_/.exec(n.name);
      if (m && capNodes.has(n.parent)) labels.set(n.parent, { ...labels.get(n.parent), [m[1]]: geos[n.mesh] });
    }
    for (const n of model.nodes) {
      if (n.mesh === null || /^(key|front|top)_/.test(n.name)) continue;
      const mesh = new THREE.Mesh(geos[n.mesh], mats[model.meshes[n.mesh].primitives[0].material] ?? mats.Dark);
      mesh.position.fromArray(n.translation);
      mesh.quaternion.fromArray(n.rotation);
      mesh.scale.fromArray(n.scale);
      this.board.add(mesh);
    }
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(320, 130), mats.Dark);
    plate.rotation.x = -Math.PI / 2;
    plate.position.y = PLATE_Y;
    this.board.add(plate);
    for (const [i, { n, code }] of capNodes) {
      const k = byCode.get(code);
      if (k) this.addKey(k, n.translation, geos[n.mesh], labels.get(i));
    }
  }

  addKey(k, pos, geo, label) {
    const group = new THREE.Group();
    group.position.fromArray(pos);
    const mat = makeCapMaterial(new THREE.Vector2(pos[0], -pos[2]));
    const cap = new THREE.Mesh(geo, mat);
    group.add(cap);

    // Contorno di selezione: lo stesso tasto un po' più grande, visto da dentro.
    const outline = new THREE.Mesh(geo, this.outlineMat[0]);
    outline.visible = false;
    group.add(outline);

    const front = makeLabel(label.front, 15, 3);
    const top = makeLabel(label.top, 11, 2);
    group.add(front.mesh, top.mesh);
    this.board.add(group);

    // Luce del LED: riempie la cella sotto il keycap e si vede dalle fessure.
    const { box } = geo.userData;
    const w = box[2] - box[0] + (CELL - 18);
    const d = box[3] - box[1] + (CELL - 18);
    const glowMat = new THREE.MeshBasicMaterial({
      map: this.glowTex, color: 0x000000, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.16, d * 1.16), glowMat);
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(pos[0], GLOW_Y, pos[2]);
    this.board.add(glow);

    const entry = {
      k, group, cap, mat, u: mat.uniforms, outline, front, top, glowMat, geo,
      x: pos[0], z: pos[2], y: 0, color: new THREE.Color(), frontKey: null, topKey: null,
      nx: pos[0] / 157, nz: pos[2] / 62,
    };
    cap.userData.entry = entry;
    this.keys.set(k.index, entry);
  }

  // ------------------------------------------------- keycap personalizzati
  /** design e immagini di keycaps.js; solo aspetto, nulla va alla tastiera. */
  setKeycaps(design, images) {
    this.keycaps = { design, images };
    this.applyKeycaps();
    this.refreshStatic();
  }

  artTexture(id) {
    const bitmap = this.keycaps?.images.get(id);
    if (!bitmap) return null;
    let e = this.artTextures.get(id);
    if (!e || e.bitmap !== bitmap) {
      e?.texture.dispose();
      // Passa da un canvas: per gli ImageBitmap WebGL ignora il tipo di alfa.
      const c = document.createElement('canvas');
      c.width = bitmap.width;
      c.height = bitmap.height;
      c.getContext('2d').drawImage(bitmap, 0, 0);
      const texture = new THREE.CanvasTexture(c);
      texture.flipY = false;
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
      e = { bitmap, texture, aspect: bitmap.width / bitmap.height };
      this.artTextures.set(id, e);
    }
    return e;
  }

  /** Porta colori e immagini del design nei materiali dei tasti. */
  applyKeycaps() {
    if (!this.keys.size) return;
    const d = this.keycaps?.design;
    const neutral = this.overlay !== 'led';
    const byCode = new Map([...this.keys.values()].map((e) => [e.k.code, e]));
    const all = [...this.keys.values()];
    const used = new Set();
    for (const e of all) {
      const code = e.k.code;
      const color = d?.colors[code] ?? (d?.base.kind === 'solid' ? d.base.color : null);
      const c = neutral ? new THREE.Color(COLORS.neutralCap) : color ? new THREE.Color(color) : null;
      if (c) e.u.uBase.value.set(c.r, c.g, c.b, 1);
      else e.u.uBase.value.set(0, 0, 0, 0);
      const shown = c ?? stockColorAt(e.z);
      e.light = 0.2126 * shown.r + 0.7152 * shown.g + 0.0722 * shown.b > 0.4;

      const own = d?.keys[code];
      const art = neutral ? null : own ?? d?.board;
      const tex = art && this.artTexture(art.image);
      if (!tex) {
        e.u.uArtMode.value.set(0, 0, 0);
        e.u.uArt.value = NO_ART();
        continue;
      }
      used.add(art.image);
      const spread = !own ? all : art.span ? art.span.map((x) => byCode.get(x)).filter(Boolean) : null;
      const rect = spread ? boundsOf(spread) : art.sides ? e.geo.userData.unfolded : e.geo.userData.top;
      e.u.uArt.value = tex.texture;
      e.u.uArtUv.value.set(...artMatrix(art, tex.aspect, rect));
      e.u.uArtMode.value.set(1, spread ? 1 : 0, art.sides ? 1 : 0);
    }
    for (const [id, e] of this.artTextures) {
      if (used.has(id) || (neutral && this.keycaps?.images.has(id))) continue;
      e.texture.dispose();
      this.artTextures.delete(id);
    }
    this.wake();
  }

  // ------------------------------------------------------------ interazione
  initInteraction() {
    const el = this.renderer.domElement;
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.boxEl = document.createElement('div');
    this.boxEl.className = 'kb-box';
    this.container.appendChild(this.boxEl);
    let start = null;
    let dragging = false;

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      start = { x: e.offsetX, y: e.offsetY, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
      dragging = false;
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      if (start) {
        const dx = e.offsetX - start.x; const dy = e.offsetY - start.y;
        if (!dragging && Math.hypot(dx, dy) > 5) dragging = true;
        if (dragging) {
          Object.assign(this.boxEl.style, {
            display: 'block',
            left: `${Math.min(start.x, e.offsetX)}px`, top: `${Math.min(start.y, e.offsetY)}px`,
            width: `${Math.abs(dx)}px`, height: `${Math.abs(dy)}px`,
          });
        }
        return;
      }
      this.setHover(this.pick(e));
    });
    el.addEventListener('pointerup', (e) => {
      if (e.button !== 0 || !start) return;
      const mode = start.ctrl ? 'toggle' : start.shift ? 'add' : 'replace';
      if (dragging) {
        const r = {
          x0: Math.min(start.x, e.offsetX), x1: Math.max(start.x, e.offsetX),
          y0: Math.min(start.y, e.offsetY), y1: Math.max(start.y, e.offsetY),
        };
        const inside = [];
        for (const [index, entry] of this.keys) {
          const p = this.toScreen(entry.group.localToWorld(new THREE.Vector3(0, 8, 0))); // centro della faccia superiore
          if (p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1) inside.push(index);
        }
        this.store.select(inside, mode === 'replace' ? 'replace' : 'add');
        this.boxEl.style.display = 'none';
      } else {
        const hit = this.pick(e);
        if (hit) this.store.select([hit.k.index], mode);
        else if (mode === 'replace') this.store.clearSelection();
      }
      start = null;
      dragging = false;
    });
    el.addEventListener('pointerleave', () => this.setHover(null));
    el.addEventListener('dblclick', (e) => {
      const hit = this.pick(e);
      if (!hit) return;
      // Doppio clic: seleziona tutti i tasti con la stessa modalità.
      const m = this.store.keyValue(hit.k.index, 'mode')?.mode;
      const same = [...this.keys.keys()].filter((i) => this.store.keyValue(i, 'mode')?.mode === m);
      this.store.select(same, 'replace');
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  pick(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const caps = [...this.keys.values()].map((x) => x.cap);
    const hit = this.raycaster.intersectObjects(caps, false)[0];
    return hit ? hit.object.userData.entry : null;
  }

  toScreen(v) {
    const p = v.clone().project(this.camera);
    const el = this.renderer.domElement;
    return { x: ((p.x + 1) / 2) * el.clientWidth, y: ((1 - p.y) / 2) * el.clientHeight };
  }

  setHover(entry) {
    if (this.hovered === entry) return;
    this.hovered = entry;
    this.wake();
    this.renderer.domElement.style.cursor = entry ? 'pointer' : 'default';
    this.container.dispatchEvent(new CustomEvent('keyhover', { detail: entry ? entry.k : null }));
  }

  resetView() { this.fitCamera(false); this.wake(); }

  setOverlay(mode) { this.overlay = mode; this.applyKeycaps(); this.refreshStatic(); }

  /** Mappa indice -> { text, kind } della vista 'pad' (padMap di pad.js). */
  setPadMap(map) { this.padMap = map; this.refreshStatic(); }
  setLedPreview(on) { this.ledPreview = on; this.onViewChange?.(); this.wake(); }

  /** Selezione solo col contorno, senza tingere il tasto (editor dei keycap). */
  setSelectionTint(on) { this.selectionTint = on; this.refreshSelection(); }

  /**
   * Mostra l'immagine utente `pic` (0..4) sui tasti a prescindere dalla
   * modalità luce attiva (editor dei colori per tasto); null = segue i LED.
   */
  setUserPicPreview(pic) { this.userPicPreview = Number.isInteger(pic) ? pic : null; this.onViewChange?.(); this.wake(); }

  resize() {
    const w = this.container.clientWidth; const h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.fitCamera();
    this.wake();
  }

  /**
   * Distanza della camera perché la tastiera riempia la vista: ricerca
   * binaria sulla distanza finché gli 8 spigoli della scocca proiettati
   * stanno dentro un riquadro (margine in alto per la barra degli strumenti).
   */
  fitCamera(keepDirection = true) {
    this.controls.target.set(0, -8, 0);
    this.board.updateMatrixWorld();
    const corners = [];
    for (const x of [-HALF_W, HALF_W]) {
      for (const [y, z] of [[-32, -HALF_D], [11, -HALF_D], [-20, HALF_D], [9, HALF_D]]) corners.push(this.board.localToWorld(new THREE.Vector3(x, y, z)));
    }
    const dir = (keepDirection ? this.camera.position.clone().sub(this.controls.target) : this.defaultCam.clone()).normalize();
    const el = this.renderer.domElement;
    const h = el.clientHeight || 1;
    // Spazio per la barra in alto e la legenda in basso: il centro ottico si
    // sposta nel mezzo della parte libera.
    const above = 62; const below = 74;
    this.camera.setViewOffset(el.clientWidth || 1, h, 0, (below - above) / 2, el.clientWidth || 1, h);
    const top = 1 - (2 * above) / h;
    const bottom = -1 + (2 * below) / h;
    const fits = (dist) => {
      this.camera.position.copy(this.controls.target).addScaledVector(dir, dist);
      this.camera.lookAt(this.controls.target);
      this.camera.updateMatrixWorld();
      for (const c of corners) {
        const p = c.clone().project(this.camera);
        if (p.z > 1 || Math.abs(p.x) > 0.96 || p.y > top || p.y < bottom) return false;
      }
      return true;
    };
    let lo = 100; let hi = 9000;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; }
    this.fitDistance = hi;
    this.controls.minDistance = hi * 0.22;
    this.controls.maxDistance = hi * 1.8;
    this.camera.position.copy(this.controls.target).addScaledVector(dir, hi);
    this.controls.update();
  }

  // ------------------------------------------------------ aggiornamenti
  setAccent(css) {
    try { this.accent = new THREE.Color(css || '#22d3ee'); } catch { this.accent = new THREE.Color('#22d3ee'); }
    this.refreshSelection();
  }

  refreshSelection() {
    const accent = this.accent ?? new THREE.Color('#22d3ee');
    this.outlineMat?.[0].color.copy(accent);
    for (const [index, e] of this.keys) {
      e.selected = this.store.selection.has(index);
      e.outline.visible = e.selected;
      e.outline.material = this.outlineMat[index === this.store.focus ? 1 : 0];
      // Tasto selezionato: tinto dell'accento, ben visibile anche con i LED accesi.
      e.tint = e.selected && this.selectionTint ? accent.clone().multiplyScalar(index === this.store.focus ? 0.26 : 0.18) : null;
    }
    this.refreshStatic();
  }

  /** Scritte e colori che cambiano solo con bozza/selezione/vista/keycap. */
  refreshStatic() {
    const led = this.overlay === 'led';
    const legends = this.keycaps?.design.legends ?? 'front';
    const onFront = led && (legends === 'front' || legends === 'both');
    const onTop = led && (legends === 'top' || legends === 'both');
    for (const [index, e] of this.keys) {
      const { text, sub, color } = this.legendFor(e.k, index);
      const dirty = this.isDirty(index);
      const shown = !led || onTop ? text : '';
      const topKey = `${shown}|${sub}|${led ? '' : color}|${dirty}`;
      if (topKey !== e.topKey) {
        e.topKey = topKey;
        e.top.mesh.visible = !!shown || dirty;
        drawLegend(e.top.canvas, shown, sub, dirty, led ? null : color);
        e.top.texture.needsUpdate = true;
      }
      const frontKey = onFront ? FRONT_LEGENDS[e.k.code] ?? e.k.label : '';
      if (frontKey !== e.frontKey) {
        e.frontKey = frontKey;
        e.front.mesh.visible = !!frontKey;
        drawFrontLegend(e.front.canvas, frontKey);
        e.front.texture.needsUpdate = true;
      }
      e.overlayColor = color ? new THREE.Color(color) : null;
    }
    this.wake();
  }

  isDirty(index) {
    return !!this.store.draft.keys[index] || this.store.isKeymapDirty(index);
  }

  legendFor(k, index) {
    const s = this.store;
    if (this.overlay === 'pad') {
      // Tasto in mappa: testo = controllo(i) assegnato, sub = etichetta del tasto
      const m = this.padMap?.get(index);
      if (m) return { text: m.text, sub: k.label, color: PAD_COLORS[m.kind] ?? null };
      return { text: k.label, sub: '', color: null };
    }
    if (this.overlay === 'travel') {
      const v = s.keyValue(index, 'travel');
      return v == null ? { text: k.label, sub: '' } : { text: v.toFixed(2), sub: 'mm', color: travelColor(v) };
    }
    if (this.overlay === 'mode') {
      const m = s.keyValue(index, 'mode');
      if (!m) return { text: k.label, sub: '' };
      return { text: k.label, sub: t(`mode.short.${m.mode}`), color: MODE_COLORS[m.mode] ?? MODE_COLORS.unknown };
    }
    if (this.overlay === 'rt') {
      const m = s.keyValue(index, 'mode');
      const on = !!m?.rt;
      const v = s.keyValue(index, 'rtPress');
      return { text: on ? (v ?? 0).toFixed(2) : 'RT', sub: on ? 'RT' : 'off', color: on ? RT_COLORS.on : RT_COLORS.off };
    }
    return { text: k.label, sub: '' };
  }

  // ---------------------------------------------------------- per frame
  /** L'anteprima dei LED cambia nel tempo anche senza input? */
  ledAnimated() {
    const led = this.store.led;
    if (this.overlay !== 'led' || !this.ledPreview || this.userPicPreview !== null) return false;
    return !!led && led.bright !== 0 && ![0, 1, 13].includes(led.mode);
  }

  tick() {
    if (document.hidden) return;
    const now = performance.now();
    const every = now - this.lastActive < IDLE_MS ? 0 : this.ledAnimated() ? 1000 / 31 : 500;
    if (now - this.lastRender < every) return;
    this.lastRender = now;
    this.frame(now);
  }

  frame(now) {
    const dt = Math.min((now - this.timer.last) / 1000, 0.05);
    this.timer.last = now;
    this.timer.elapsed += dt;
    const time = this.timer.elapsed;
    const s = this.store;
    const led = s.led;
    this.controls.update();

    for (const [index, e] of this.keys) {
      // Corsa: interpolazione morbida verso la profondità live.
      const depth = Math.min(s.depth[index] || 0, MAX_TRAVEL_MM);
      if (depth > 0.02) this.lastActive = now;
      e.y += (-depth * DEPTH_GAIN - e.y) * Math.min(1, dt * 35);
      e.group.position.y = e.y;

      const travel = s.keyValue(index, 'travel') ?? 2;
      const actuated = depth > 0.02 && depth >= travel;
      if (actuated && !this.wasActuated.has(index)) this.pressFx.set(index, now);
      if (actuated) this.wasActuated.add(index); else this.wasActuated.delete(index);

      // Colore: LED simulato o vista a colori.
      let intensity;
      if (this.overlay === 'led') {
        const pic = this.userPicPreview ?? (led?.mode === 13 ? (led.option ?? 0) : null);
        if (pic !== null && this.ledPreview) {
          // Immagine utente: colori reali letti dalla tastiera (0x8C) + bozza.
          const c = s.userPicColor(pic, index);
          e.color.set(c ?? '#000000');
          const lum = Math.max(e.color.r, e.color.g, e.color.b);
          const bright = this.userPicPreview !== null ? 1 : (led?.bright ?? 4) / 4;
          intensity = lum > 0.01 ? bright : 0;
        } else {
          intensity = this.ledPreview ? ledColorAt(e, index, time, led, this.pressFx, now, e.color) : 0;
        }
        if (!this.ledPreview) e.color.set(0x000000);
      } else {
        e.color.copy(e.overlayColor ?? new THREE.Color(0x30363f));
        intensity = 0.75;
      }
      const lit = intensity > 0.01;
      const ledView = this.overlay === 'led';
      // Scritte: colore del LED (shine-through) o plastica se spento.
      if (ledView && lit) {
        // il nucleo della luce è più chiaro del colore: resta leggibile anche col viola scuro
        e.front.mat.color.copy(e.color).multiplyScalar(0.8 + 0.8 * intensity).lerp(WHITE, 0.22);
        e.top.mat.color.copy(e.front.mat.color);
      } else {
        e.front.mat.color.set(COLORS.legendIdle);
        e.top.mat.color.set(ledView && e.light ? COLORS.legendIdleDark : 0xe4e7ee);
      }
      e.glowMat.color.copy(e.color).multiplyScalar(intensity * (ledView ? 1.1 : 0.25));
      e.u.uLed.value.copy(e.color).multiplyScalar(ledView ? intensity : 0);

      // Keycap: leggero bagliore se premuto oltre l'attivazione o sotto il mouse.
      const hover = this.hovered === e ? 0.05 : 0;
      const press = actuated ? 0.16 : depth > 0.02 ? 0.05 : 0;
      const tint = e.u.uTint.value;
      tint.copy(ledView && !lit ? WHITE : e.color).multiplyScalar(press);
      if (e.tint) tint.add(e.tint);
      tint.r += hover; tint.g += hover; tint.b += hover;
    }
    this.renderer.render(this.scene, this.camera);
  }
}

// --------------------------------------------------------------- helper

const WHITE = new THREE.Color(0xffffff);

/** Primitiva del GLB -> BufferGeometry; per i keycap anche le misure utili. */
function toGeometry(p) {
  const g = new THREE.BufferGeometry();
  const attr = (a) => new THREE.BufferAttribute(a.array, a.size, a.normalized);
  g.setAttribute('position', attr(p.attributes.POSITION));
  g.setAttribute('normal', attr(p.attributes.NORMAL));
  if (p.index) g.setIndex(attr(p.index));
  const { TEXCOORD_0: uv0, TEXCOORD_1: uv1 } = p.attributes;
  if (uv0 && !uv1) g.setAttribute('uv', attr(uv0));
  if (uv0 && uv1) {
    // UV in mm: glTF le salva con v capovolta (1 - v)
    const mm = ({ array }) => array.map((v, i) => (i % 2 ? 1 - v : v));
    const a = mm(uv0);
    const b = mm(uv1);
    g.setAttribute('capA', new THREE.BufferAttribute(a, 2));
    g.setAttribute('capB', new THREE.BufferAttribute(b, 2));
    const top = []; // solo la faccia superiore: i due spiegamenti coincidono
    for (let i = 0; i < a.length; i += 2) if (Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1]) < 0.01) top.push(a[i], a[i + 1]);
    g.computeBoundingBox();
    const { min, max } = g.boundingBox;
    g.userData = { top: bounds2(top), unfolded: bounds2(a), box: [min.x, min.z, max.x, max.z] };
  }
  return g;
}

function bounds2(a) {
  const r = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < a.length; i += 2) {
    r[0] = Math.min(r[0], a[i]); r[1] = Math.min(r[1], a[i + 1]);
    r[2] = Math.max(r[2], a[i]); r[3] = Math.max(r[3], a[i + 1]);
  }
  return r;
}

/** Rettangolo (mm, y verso il retro) che contiene i tasti indicati. */
function boundsOf(entries) {
  const pts = [];
  for (const e of entries) {
    const b = e.geo.userData.box;
    pts.push(e.x + b[0], -(e.z + b[1]), e.x + b[2], -(e.z + b[3]));
  }
  return bounds2(pts);
}

/** Scritta su una faccia del tasto: canvas con la proporzione della mesh. */
function makeLabel(geo, pxPerMm, order) {
  if (!geo.userData.size) {
    geo.computeBoundingBox();
    const s = geo.boundingBox.getSize(new THREE.Vector3());
    geo.userData.size = order === 3 ? [s.x, Math.hypot(s.y, s.z)] : [s.x, s.z];
  }
  const [w, h] = geo.userData.size;
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(1024, Math.round(w * pxPerMm));
  canvas.height = Math.round(h * pxPerMm);
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const mat = new THREE.MeshBasicMaterial({
    map: texture, transparent: true, toneMapped: false, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = order;
  mesh.visible = false;
  return { canvas, texture, mat, mesh };
}

function makeOutlineMaterial() {
  const m = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide, toneMapped: false });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position + normal * 0.75;');
  };
  m.customProgramCacheKey = () => 'm1-outline';
  return m;
}

/** Piccolo studio fotografico per i riflessi: stanza scura e tre pannelli luminosi. */
function studioScene() {
  const s = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(20, 12, 20), new THREE.MeshBasicMaterial({ color: 0x30333a, side: THREE.BackSide }));
  s.add(room);
  const panel = (w, h, power, pos) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power, power), side: THREE.DoubleSide }));
    m.position.set(...pos);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  panel(11, 5, 5, [-3, 5.6, -4]);
  panel(4, 6, 2.6, [-9, 2, 4]);
  panel(4, 6, 1.8, [9, 2, 1]);
  return s;
}

function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const img = g.createImageData(64, 64);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      // piena sotto il tasto, sfuma solo sul bordo per fondersi coi vicini
      const d = Math.max(Math.abs(x - 31.5), Math.abs(y - 31.5)) / 31.5;
      const v = Math.min(1, Math.max(0, (1 - d) / 0.28));
      const i = (y * 64 + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = Math.round(255 * v * v * (3 - 2 * v));
    }
  }
  g.putImageData(img, 0, 0);
  return new THREE.CanvasTexture(c);
}

/** Scritta sul fronte come nel set originale: piccola, centrata, "1 !" affiancati. */
function drawFrontLegend(canvas, text) {
  const g = canvas.getContext('2d');
  const W = canvas.width; const H = canvas.height;
  g.clearRect(0, 0, W, H);
  if (!text) return;
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const shown = isDual(text) ? `${text[0]} ${text[1]}` : text.replace('⇧', '⇧ ');
  fitFont(g, shown, Math.round(H * (text.length > 2 && !isDual(text) ? 0.36 : 0.44)), 650, W * 0.92);
  g.fillText(shown, W / 2, H * 0.33);
}

/** Etichetta doppia tipo "1!": carattere e simbolo con Shift. */
function isDual(text) {
  return text.length === 2 && !/^[A-Za-z0-9]{2}$/.test(text);
}

function fitFont(g, text, px, weight, maxW) {
  const font = (n) => `${weight} ${n}px "Inter", "Segoe UI", system-ui, sans-serif`;
  let n = Math.round(px);
  g.font = font(n);
  while (n > 9 && g.measureText(text).width > maxW) { n -= 1; g.font = font(n); }
  return n;
}

/** Scritta sopra il tasto: valori delle viste, etichette, punto "non applicato". */
function drawLegend(canvas, text, sub, dirty, tint) {
  const g = canvas.getContext('2d');
  const W = canvas.width; const H = canvas.height;
  const k = H / 160; // misure pensate per un canvas alto 160 px
  g.clearRect(0, 0, W, H);
  if (tint) {
    g.fillStyle = tint;
    g.globalAlpha = 0.62;
    roundRect(g, 2 * k, 2 * k, W - 4 * k, H - 4 * k, 20 * k);
    g.fill();
    g.globalAlpha = 1;
  }
  g.fillStyle = '#ffffff';
  g.textBaseline = 'middle';
  if (sub) {
    g.textAlign = 'center';
    fitFont(g, text, (text.length > 4 ? 48 : 66) * k, 650, W - 24 * k);
    g.fillText(text, W / 2, H * 0.4);
    fitFont(g, sub, 36 * k, 500, W - 24 * k);
    g.globalAlpha = 0.8;
    g.fillText(sub, W / 2, H * 0.76);
    g.globalAlpha = 1;
  } else if (isDual(text)) {
    g.textAlign = 'left';
    fitFont(g, text[1], 56 * k, 600, W);
    g.fillText(text[1], 24 * k, H * 0.28);
    g.fillText(text[0], 24 * k, H * 0.72);
  } else if (text) {
    const long = text.length > 2;
    g.textAlign = long ? 'left' : 'center';
    fitFont(g, text, (long ? 48 : 80) * k, 650, W - 40 * k);
    g.fillText(text, long ? 22 * k : W / 2, long ? H * 0.3 : H / 2);
  }
  if (dirty) {
    g.fillStyle = '#fbbf24';
    g.beginPath();
    g.arc(W - 22 * k, 22 * k, 11 * k, 0, Math.PI * 2);
    g.fill();
  }
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** Corsa → colore (corta = caldo, lunga = freddo). */
export function travelColor(mm) {
  const tt = Math.max(0, Math.min(1, (mm - 0.1) / 3.2));
  const c = new THREE.Color().setHSL(0.02 + tt * 0.55, 0.85, 0.55);
  return `#${c.getHexString()}`;
}

// --------------------------------------------------- anteprima effetti LED
/**
 * Colore simulato del LED di un tasto. Ritorna l'intensità 0..1 e scrive il
 * colore in `out`. È un'anteprima approssimata: il firmware calcola gli
 * effetti da sé e non ne espone il frame.
 */
function ledColorAt(e, index, time, led, pressFx, now, out) {
  if (!led || led.mode === 0 || led.bright === 0) { out.set(0x000000); return 0; }
  const bright = (led.bright ?? 4) / 4;
  const speed = 0.35 + (led.speed ?? 2) * 0.45;
  const t = time * speed;
  const x = e.nx; const z = e.nz; // -1..1
  const rainbow = led.colorKind === 'rainbow';
  const base = (hueShift = 0) => {
    if (rainbow) return out.setHSL((((x * 0.5 + 0.5) * 0.8 + hueShift) % 1 + 1) % 1, 1, 0.5);
    return out.set(led.rgb || '#ffffff');
  };
  const pressedAgo = (pressFx.has(index) ? (now - pressFx.get(index)) / 1000 : 99);
  let k = 1;
  switch (led.mode) {
    case 1: base(); break; // sempre acceso
    case 2: base(); k = 0.12 + 0.88 * (0.5 + 0.5 * Math.sin(t * 2.2)); break; // respiro
    case 3: out.setHSL((t * 0.08) % 1, 1, 0.5); break; // neon
    case 4: case 12: case 10: { // onde
      const dir = led.mode === 4 && led.option === 3 ? -1 : 1;
      const ph = led.mode === 4 ? z * dir : x;
      if (rainbow) out.setHSL(((ph * 0.35 - t * 0.12) % 1 + 1) % 1, 1, 0.5);
      else { base(); k = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(ph * 4 - t * 3)); }
      break;
    }
    case 15: case 11: case 9: { // circolari / caleidoscopio / convergenza
      const ang = Math.atan2(z, x) / (Math.PI * 2);
      const rad = Math.hypot(x, z * 0.5);
      const ph = led.mode === 15 ? ang * (led.option === 1 ? -1 : 1) : rad * (led.mode === 9 || led.option === 1 ? 1 : -1);
      if (rainbow) out.setHSL(((ph - t * 0.15) % 1 + 1) % 1, 1, 0.5);
      else { base(); k = 0.2 + 0.8 * (0.5 + 0.5 * Math.sin(ph * 12 - t * 3)); }
      break;
    }
    case 7: case 23: case 14: { // serpente / treno / laser: una banda che scorre
      const pos = (((t * 0.25) % 2) + 2) % 2 - 1;
      const d = led.mode === 14 ? Math.abs(z - pos) : Math.abs(x - pos);
      base(t * 0.05);
      k = Math.max(0.05, 1 - d * 3.5);
      break;
    }
    case 6: case 17: case 18: case 24: case 16: { // pioggia, meteora, fuochi, abbagliante
      const seed = Math.sin(index * 12.9898) * 43758.5453;
      const r = seed - Math.floor(seed);
      const cyc = (t * 0.6 + r * 7) % 1;
      base(r);
      k = led.mode === 16 ? 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(t * 6 + r * 20)) : Math.max(0.04, 1 - cyc * 3);
      break;
    }
    case 5: case 8: { // reattivi: si accende alla pressione e sfuma
      base();
      k = Math.max(0, 1 - pressedAgo * (0.6 + speed));
      break;
    }
    case 19: { // reazione inversa: acceso, si spegne alla pressione
      base();
      k = Math.min(1, 0.02 + pressedAgo * (0.6 + speed));
      break;
    }
    default: base(); k = 0.5;
  }
  return Math.max(0, Math.min(1, k * bright));
}

export { MODE_COLORS, RT_COLORS };
