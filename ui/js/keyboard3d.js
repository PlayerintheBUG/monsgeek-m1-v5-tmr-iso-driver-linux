// Tastiera 3D: keycap che scendono con la profondità live, legende
// retroilluminate col colore dei LED (anteprima simulata dell'effetto),
// selezione con clic / Ctrl / Shift / trascinamento, viste a colori per
// attivazione, modalità e Rapid Trigger.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/RoundedBoxGeometry.js';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { KEYS, BOARD } from './layout.js';
import { t } from './i18n.js';

const S = 0.05; // 1 px del disegno = 0.05 unità (passo tasti 46 px = 2.3 u = 19.05 mm)
const MM = 2.3 / 19.05; // unità per mm
const DEPTH_GAIN = 1.6; // esagerazione visiva della corsa
const CAP_H = 0.95;
const CAP_GAP = 0.16;
const PLATE_Y = 0;
const CAP_REST_Y = PLATE_Y + 0.55 + CAP_H / 2;
const MAX_TRAVEL_MM = 4;

const COLORS = {
  cap: 0x1b1e24,
  capTop: 0x20242b,
  case: 0x2b2f36,
  plate: 0x0c0e11,
  legendIdle: 0x6b7280,
  select: 0xffffff,
};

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

export class Keyboard3D {
  constructor(container, store) {
    this.container = container;
    this.store = store;
    this.overlay = 'led'; // led | travel | mode | rt
    this.ledPreview = true;
    this.keys = new Map(); // index|code -> entry
    this.hovered = null;
    this.pressFx = new Map(); // indice -> istante dell'ultima attivazione (effetti reattivi)
    this.wasActuated = new Set();
    this.clock = new THREE.Clock();

    this.initRenderer();
    this.buildBoard();
    this.initInteraction();

    store.on('change', () => this.refreshStatic());
    store.on('selection', () => this.refreshSelection());
    this.refreshStatic();
    this.refreshSelection();

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  // ------------------------------------------------------------- scena
  initRenderer() {
    const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    this.container.appendChild(r.domElement);
    this.renderer = r;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(16, 1, 1, 1200);
    this.defaultCam = new THREE.Vector3(0, 40, 40);
    this.camera.position.copy(this.defaultCam);

    const hemi = new THREE.HemisphereLight(0xcfd8ff, 0x0b0c10, 0.9);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(-18, 40, 22);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x8fb4ff, 0.7);
    rim.position.set(25, 12, -30);
    this.scene.add(rim);

    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minPolarAngle = 0.15;
    this.controls.maxPolarAngle = 1.25;
    this.controls.minAzimuthAngle = -0.7;
    this.controls.maxAzimuthAngle = 0.7;
    this.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.target.set(0, 0, 0.6);
  }

  buildBoard() {
    const W = BOARD.width * S;
    const D = BOARD.height * S;
    this.board = new THREE.Group();
    this.scene.add(this.board);

    // Scocca in alluminio e piastra.
    const caseGeo = new RoundedBoxGeometry(W + 2.4, 1.6, D + 2.4, 4, 0.7);
    const caseMat = new THREE.MeshStandardMaterial({ color: COLORS.case, metalness: 0.75, roughness: 0.38 });
    const caseMesh = new THREE.Mesh(caseGeo, caseMat);
    caseMesh.position.y = PLATE_Y - 0.25;
    this.board.add(caseMesh);
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(W + 0.5, 0.1, D + 0.5),
      new THREE.MeshStandardMaterial({ color: COLORS.plate, metalness: 0.2, roughness: 0.9 }),
    );
    plate.position.y = PLATE_Y + 0.56;
    this.board.add(plate);

    this.glowTex = makeGlowTexture();
    this.capMat = new THREE.MeshStandardMaterial({ color: COLORS.cap, roughness: 0.62, metalness: 0.04 });

    for (const k of KEYS) {
      const cx = (k.x + k.w / 2) * S - W / 2;
      const cz = (k.y + k.h / 2) * S - D / 2;
      if (k.knob) { this.addKnobSegment(k, cx, cz); continue; }
      this.addKey(k, cx, cz);
    }
  }

  addKnobSegment(k, cx, cz) {
    if (this.knob) return; // un solo cilindro per i tre segmenti
    const knobKeys = KEYS.filter((x) => x.knob);
    const x0 = Math.min(...knobKeys.map((x) => x.x));
    const x1 = Math.max(...knobKeys.map((x) => x.x + x.w));
    const W = BOARD.width * S;
    const r = ((x1 - x0) * S) / 2;
    const geo = new THREE.CylinderGeometry(r, r, 1.9, 48, 1);
    const mat = new THREE.MeshStandardMaterial({ color: 0x3a3f47, metalness: 0.9, roughness: 0.28 });
    const knob = new THREE.Mesh(geo, mat);
    knob.position.set(((x0 + x1) / 2) * S - W / 2, PLATE_Y + 1.5, cz);
    this.board.add(knob);
    // zigrinatura
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(r * 0.98, 0.05, 8, 64),
      new THREE.MeshStandardMaterial({ color: 0x8b93a0, metalness: 1, roughness: 0.2 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.copy(knob.position).add(new THREE.Vector3(0, 0.96, 0));
    this.board.add(ring);
    this.knob = knob;
  }

  addKey(k, cx, cz) {
    const w = k.w * S - CAP_GAP;
    const d = k.h * S - CAP_GAP;
    const group = new THREE.Group();
    group.position.set(cx, CAP_REST_Y, cz);

    let geo;
    if (k.code === 'Enter') geo = isoEnterGeometry(k);
    else geo = new RoundedBoxGeometry(w, CAP_H, d, 3, 0.2);
    const mat = this.capMat.clone();
    const cap = new THREE.Mesh(geo, mat);
    group.add(cap);

    // Legenda retroilluminata sulla faccia superiore.
    const lw = k.code === 'Enter' ? (k.w * S - CAP_GAP) : w;
    const ld = k.code === 'Enter' ? (40 * S - CAP_GAP) : d;
    const legendCanvas = document.createElement('canvas');
    const aspect = lw / ld;
    legendCanvas.width = Math.round(160 * Math.min(aspect, 8));
    legendCanvas.height = 160;
    const legendTex = new THREE.CanvasTexture(legendCanvas);
    legendTex.colorSpace = THREE.SRGBColorSpace;
    legendTex.anisotropy = 4;
    const legendMat = new THREE.MeshBasicMaterial({ map: legendTex, transparent: true, toneMapped: false, depthWrite: false });
    const legend = new THREE.Mesh(new THREE.PlaneGeometry(lw * 0.86, ld * 0.86), legendMat);
    legend.rotation.x = -Math.PI / 2;
    legend.position.y = CAP_H / 2 + 0.012;
    if (k.code === 'Enter') legend.position.z = -(k.h * S) / 2 + (40 * S) / 2;
    group.add(legend);

    // Contorno di selezione.
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo, 30),
      new THREE.LineBasicMaterial({ color: COLORS.select, transparent: true, opacity: 0.95 }),
    );
    edges.visible = false;
    group.add(edges);

    this.board.add(group);

    // Alone LED sotto il keycap (sulla piastra, non segue la corsa).
    const glowMat = new THREE.MeshBasicMaterial({
      map: this.glowTex, color: 0x000000, transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, toneMapped: false,
    });
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(k.w * S * 1.5, k.h * S * 1.5), glowMat);
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(cx, PLATE_Y + 0.62, cz);
    this.board.add(glow);

    const entry = {
      k, group, cap, mat, legend, legendMat, legendCanvas, legendTex, edges, glow, glowMat,
      y: 0, legendKey: '', color: new THREE.Color(), nx: cx / ((BOARD.width * S) / 2), nz: cz / ((BOARD.height * S) / 2),
    };
    cap.userData.entry = entry;
    this.keys.set(k.index, entry);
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
          const p = this.toScreen(entry.group.position);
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
    this.renderer.domElement.style.cursor = entry ? 'pointer' : 'default';
    this.container.dispatchEvent(new CustomEvent('keyhover', { detail: entry ? entry.k : null }));
  }

  resetView() {
    this.controls.target.set(0, 0, 0.6);
    this.fitCamera(false);
  }

  setOverlay(mode) { this.overlay = mode; this.refreshStatic(); }
  setLedPreview(on) { this.ledPreview = on; this.onViewChange?.(); }

  /**
   * Mostra l'immagine utente `pic` (0..4) sui tasti a prescindere dalla
   * modalità luce attiva (editor dei colori per tasto); null = segue i LED.
   */
  setUserPicPreview(pic) { this.userPicPreview = Number.isInteger(pic) ? pic : null; this.onViewChange?.(); }

  resize() {
    const w = this.container.clientWidth; const h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.fitCamera();
  }

  /**
   * Distanza della camera perché la tastiera riempia la vista: ricerca
   * binaria sulla distanza finché gli 8 spigoli della scocca proiettati
   * stanno dentro un riquadro (margine in alto per la barra degli strumenti).
   */
  fitCamera(keepDirection = true) {
    const W = BOARD.width * S + 2.6; const D = BOARD.height * S + 2.6;
    const corners = [];
    for (const x of [-W / 2, W / 2]) for (const y of [-1.1, 2.6]) for (const z of [-D / 2, D / 2]) corners.push(new THREE.Vector3(x, y, z));
    const dir = (keepDirection ? this.camera.position.clone().sub(this.controls.target) : this.defaultCam.clone()).normalize();
    const el = this.renderer.domElement;
    const h = el.clientHeight || 1;
    const top = 1 - (2 * 64) / h; // 64 px liberi in alto per la barra
    const bottom = -1 + (2 * 26) / h;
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
    let lo = 10; let hi = 600;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; }
    // Centra verticalmente lo spazio libero spostando il target.
    this.fitDistance = hi;
    this.controls.minDistance = hi * 0.55;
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
    const base = new THREE.Color(COLORS.cap);
    for (const [index, e] of this.keys) {
      const sel = this.store.selection.has(index);
      e.selected = sel;
      e.edges.visible = sel;
      e.edges.material.color.copy(index === this.store.focus ? new THREE.Color(0xffffff) : accent);
      // Tasto selezionato: keycap tinto dell'accento, ben visibile anche con i LED accesi.
      e.mat.color.copy(sel ? base.clone().lerp(accent, index === this.store.focus ? 0.55 : 0.38) : base);
    }
    this.refreshStatic();
  }

  /** Legende e colori che cambiano solo con bozza/selezione/vista. */
  refreshStatic() {
    for (const [index, e] of this.keys) {
      const { text, sub, color } = this.legendFor(e.k, index);
      const dirty = this.isDirty(index);
      const keyStr = `${text}|${sub}|${color}|${dirty}|${this.overlay}`;
      if (keyStr !== e.legendKey) {
        e.legendKey = keyStr;
        drawLegend(e.legendCanvas, text, sub, dirty, this.overlay !== 'led' ? color : null);
        e.legendTex.needsUpdate = true;
      }
      e.overlayColor = color ? new THREE.Color(color) : null;
    }
  }

  isDirty(index) {
    return !!this.store.draft.keys[index] || this.store.draft.keymap[index] !== undefined;
  }

  legendFor(k, index) {
    const s = this.store;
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
  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const time = this.clock.elapsedTime;
    const s = this.store;
    const led = s.led;
    const now = performance.now();
    this.controls.update();

    for (const [index, e] of this.keys) {
      // Corsa: interpolazione morbida verso la profondità live.
      const depth = Math.min(s.depth[index] || 0, MAX_TRAVEL_MM);
      const target = -depth * MM * DEPTH_GAIN;
      e.y += (target - e.y) * Math.min(1, dt * 35);
      e.group.position.y = CAP_REST_Y + e.y;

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
      // Legenda: colore del LED (shine-through) o grigio se spento.
      if (this.overlay === 'led') {
        if (lit) e.legendMat.color.copy(e.color).multiplyScalar(0.55 + 0.9 * intensity);
        else e.legendMat.color.set(COLORS.legendIdle);
      } else {
        e.legendMat.color.set(0xd8dde6);
      }
      e.glowMat.color.copy(e.color).multiplyScalar(intensity * (this.overlay === 'led' ? 0.85 : 0.18));

      // Keycap: leggero bagliore se premuto oltre l'attivazione o sotto il mouse.
      const hover = this.hovered === e ? 0.06 : 0;
      const press = actuated ? 0.18 : depth > 0.02 ? 0.06 : 0;
      if (this.overlay === 'led') {
        e.mat.emissive.copy(lit ? e.color : new THREE.Color(0xffffff)).multiplyScalar(press * (lit ? 1 : 0.4) + hover);
      } else {
        e.mat.emissive.copy(e.color).multiplyScalar(0.05 + press * 0.5 + hover);
      }
    }
    this.renderer.render(this.scene, this.camera);
  }
}

// --------------------------------------------------------------- helper

function isoEnterGeometry(k) {
  // Enter ISO a "L rovesciata": parte alta larga (y 0..40 px), bassa stretta.
  const w = k.w * S; const h = k.h * S; const g = CAP_GAP / 2;
  const topH = 46 * S; const inset = 10 * S;
  const shape = new THREE.Shape();
  const x0 = -w / 2 + g; const x1 = w / 2 - g; const z0 = -h / 2 + g; const z1 = h / 2 - g;
  shape.moveTo(x0, z0);
  shape.lineTo(x1, z0);
  shape.lineTo(x1, z1);
  shape.lineTo(x0 + inset, z1);
  shape.lineTo(x0 + inset, z0 + topH - g * 2);
  shape.lineTo(x0, z0 + topH - g * 2);
  shape.lineTo(x0, z0);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: CAP_H - 0.3, bevelEnabled: true, bevelThickness: 0.15, bevelSize: 0.14, bevelSegments: 3, curveSegments: 4,
  });
  geo.rotateX(Math.PI / 2); // estrusione verso -y
  geo.translate(0, CAP_H / 2 - 0.15, 0);
  geo.computeVertexNormals();
  return geo;
}

function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.45, 'rgba(255,255,255,0.45)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function fitFont(g, text, px, weight, maxW) {
  const font = (n) => `${weight} ${n}px "Inter", "Segoe UI", system-ui, sans-serif`;
  let n = px;
  g.font = font(n);
  while (n > 18 && g.measureText(text).width > maxW) { n -= 2; g.font = font(n); }
  return n;
}

function drawLegend(canvas, text, sub, dirty, tint) {
  const g = canvas.getContext('2d');
  const W = canvas.width; const H = canvas.height;
  g.clearRect(0, 0, W, H);
  if (tint) {
    g.fillStyle = tint;
    g.globalAlpha = 0.62;
    roundRect(g, 4, 4, W - 8, H - 8, 18);
    g.fill();
    g.globalAlpha = 1;
  }
  g.fillStyle = '#ffffff';
  g.textBaseline = 'middle';
  const font = (px, weight = 600) => `${weight} ${px}px "Inter", "Segoe UI", system-ui, sans-serif`;
  // Legende doppie tipo "1!": simbolo shift in alto, carattere in basso.
  const dual = text.length === 2 && !/^[A-Za-z0-9]{2}$/.test(text) && !/^F\d$/.test(text);
  if (sub) {
    g.textAlign = 'center';
    fitFont(g, text, text.length > 4 ? 44 : 60, 650, W - 24);
    g.fillText(text, W / 2, H * 0.42);
    g.font = font(30, 500);
    g.globalAlpha = 0.75;
    g.fillText(sub, W / 2, H * 0.76);
    g.globalAlpha = 1;
  } else if (dual) {
    g.textAlign = 'left';
    g.font = font(54);
    g.fillText(text[1], 22, H * 0.28);
    g.fillText(text[0], 22, H * 0.72);
  } else {
    const long = text.length > 2;
    g.textAlign = long ? 'left' : 'center';
    fitFont(g, text, long ? 46 : 76, long ? 600 : 650, W - 36);
    g.fillText(text, long ? 22 : W / 2, long ? H * 0.3 : H / 2);
  }
  if (dirty) {
    g.fillStyle = '#fbbf24';
    g.beginPath();
    g.arc(W - 20, 20, 9, 0, Math.PI * 2);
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
