// pad.js — Il controller Xbox virtuale: foto con etichette (la tastiera come gamepad).
// Helper puri (CONTROLS, controlOf, padMap, responseCurve) separati dal
// componente DOM (createPad). I grafici degli stick sono in scope.js.
//
// Importabile in Node per i test: non importa keyboard3d.js (che importa
// 'three') e non tocca il DOM a livello di modulo.

import { KEY_BY_INDEX } from './layout.js';

// Colore per kind: lo stesso usato nella vista 3D 'pad' e nella legenda.
export const PAD_COLORS = {
  stick: '#22d3ee',
  button: '#a78bfa',
  trigger: '#f59e0b',
  dpad: '#34d399',
  mouse: '#f472b6',
};

// Elenco ordinato dei controlli assegnabili, con l'etichetta corta per i
// tasti 3D. kind: stick | button | trigger | dpad | mouse.
export const CONTROLS = [
  { id: 'LT', short: 'LT', kind: 'trigger' },
  { id: 'RT', short: 'RT', kind: 'trigger' },
  { id: 'LB', short: 'LB', kind: 'button' },
  { id: 'RB', short: 'RB', kind: 'button' },
  { id: 'P1', short: 'P1', kind: 'button' },
  { id: 'P2', short: 'P2', kind: 'button' },
  { id: 'P3', short: 'P3', kind: 'button' },
  { id: 'P4', short: 'P4', kind: 'button' },
  { id: 'Guide', short: '⌂', kind: 'button' },
  { id: 'Back', short: 'Back', kind: 'button' },
  { id: 'Start', short: 'Start', kind: 'button' },
  { id: 'A', short: 'A', kind: 'button' },
  { id: 'B', short: 'B', kind: 'button' },
  { id: 'X', short: 'X', kind: 'button' },
  { id: 'Y', short: 'Y', kind: 'button' },
  { id: 'LS', short: 'LS', kind: 'button' },
  { id: 'RS', short: 'RS', kind: 'button' },
  { id: 'dpad_up', short: '✚↑', kind: 'dpad' },
  { id: 'dpad_down', short: '✚↓', kind: 'dpad' },
  { id: 'dpad_left', short: '✚←', kind: 'dpad' },
  { id: 'dpad_right', short: '✚→', kind: 'dpad' },
  { id: 'stick_up', short: 'L↑', kind: 'stick' },
  { id: 'stick_down', short: 'L↓', kind: 'stick' },
  { id: 'stick_left', short: 'L←', kind: 'stick' },
  { id: 'stick_right', short: 'L→', kind: 'stick' },
  { id: 'mouse_toggle', short: '🖱', kind: 'mouse' },
];

const STICK_DIR = { stick_up: 'up', stick_down: 'down', stick_left: 'left', stick_right: 'right' };
const DPAD_DIR = { dpad_up: 'up', dpad_down: 'down', dpad_left: 'left', dpad_right: 'right' };

/** Indice firmware assegnato a un controllo, o null. */
export function controlOf(profile, id) {
  if (!profile) return null;
  if (id in STICK_DIR) return profile.stick?.[STICK_DIR[id]] ?? null;
  if (id in DPAD_DIR) return profile.dpad?.[DPAD_DIR[id]] ?? null;
  if (id === 'LT' || id === 'RT') return profile.triggers?.[id] ?? null;
  if (id === 'mouse_toggle') return profile.mouse?.toggle_key ?? null;
  return profile.buttons?.[id] ?? null; // A B X Y LB RB Back Start Guide LS RS P1..P4
}

/**
 * Mappa indice firmware -> { text, kind } per la vista 3D 'pad'. Più controlli
 * sullo stesso tasto: testi uniti da " ". Con stick_only contano solo stick e
 * mouse_toggle.
 */
export function padMap(profile) {
  const map = new Map();
  if (!profile) return map;
  const stickOnly = !!profile.stick_only;
  for (const c of CONTROLS) {
    if (stickOnly && c.kind !== 'stick' && c.kind !== 'mouse') continue;
    const index = controlOf(profile, c.id);
    if (index == null) continue;
    const prev = map.get(index);
    if (prev) prev.text = `${prev.text} ${c.short}`;
    else map.set(index, { text: c.short, kind: c.kind });
  }
  return map;
}

export function shapeCurve(v, curve, gamma) {
  if (curve === 'gamma') return Math.pow(v, Math.max(0.05, gamma ?? 1));
  if (curve === 'ease_in') return v * v;
  if (curve === 'ease_out') return 1 - (1 - v) * (1 - v);
  return v; // linear
}

/**
 * Risposta dello stick come nel mapper del driver: 0 sotto la zona morta,
 * 1 sopra la corsa massima, in mezzo la curva normalizzata.
 */
export function responseCurve(t, response) {
  const dz = response?.deadzone ?? 0;
  const sat = response?.saturation ?? 1;
  if (t <= dz) return 0;
  if (t >= sat) return 1;
  const span = sat - dz;
  if (span <= 0) return 1;
  return shapeCurve((t - dz) / span, response?.curve, response?.gamma);
}

// ---------------------------------------------------------------- SVG helper
const SVGNS = 'http://www.w3.org/2000/svg';

/** createElementNS con attributi; `text` impostato come textContent. */
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Etichetta del tasto da layout.js (o #indice se non nel layout). */
function keyLabel(index) {
  if (index == null) return '—';
  return KEY_BY_INDEX.get(index)?.label ?? `#${index}`;
}

// ------------------------------------------------------------------ createPad
// La foto del pad (assets/pad.webp, da tools/model/build_pad.py) è in
// millimetri: x dal centro, y dal bordo alto. Qui le stesse misure.
const MM = 2.6;
const X = (mm) => 360 + mm * MM;
const Y = (mm) => (mm + 21) * MM;
const pts = (list) => list.map(([x, y]) => `${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join(' ');

const BUMPER = [[23, 8], [25, 1.8], [30, 0.4], [37, 1], [47, 5], [55, 11.2], [57, 15], [45, 11.5], [30, 6.5]];
const TRIGGER = [[26, 1], [28.5, -2], [36, -2.4], [44, 0], [51, 5], [54, 10], [47, 4.5], [37, 0.6], [30, 0]];
const PADDLE_IN = [[10, 79], [18, 79], [18.5, 83], [16.5, 90], [12, 91], [9.7, 85]];
const PADDLE_OUT = [[27, 79], [34, 79], [38.5, 88], [37.5, 96], [32.5, 96], [28, 88]];
const flip = (list) => list.map(([x, y]) => [-x, y]);
const STICK_L = [-40.5, 30];
const STICK_R = [21, 54.5];
const CAP = 20; // lato dell'immagine dello stick
const TRAVEL = 3.2; // spostamento dello stick a fondo corsa

const dot = (x, y, r) => ({ tag: 'circle', cx: X(x), cy: Y(y), r: r * MM });
const area = (list) => ({ tag: 'polygon', points: pts(list) });
const arm = (x, y, w, h) => ({ tag: 'rect', x: X(x), y: Y(y), width: w * MM, height: h * MM, rx: 3 });

// Ogni controllo: [id, name, zona sulla foto, etichetta { col | x, y }, linea].
// `col` L/R = colonna laterale; la linea va dall'etichetta al pulsante evitando gli altri.
const LAYOUT = [
  ['LT', 'LT', area(flip(TRIGGER)), { col: 'L', y: -3 }, [[-60, -3], [-47, 1]]],
  ['LB', 'LB', area(flip(BUMPER)), { col: 'L', y: 9.5 }, [[-53, 9.5]]],
  ['stick', 'L', dot(...STICK_L, 11.8), { col: 'L', y: 22 }, [[-62, 22], [-51.6, 26]]],
  ['LS', 'L3', dot(...STICK_L, 8.6), { col: 'L', y: 34.5 }, [[-54, 34.5], [-48, 34.5]]],
  ['dpad_right', '✚ →', arm(-17, 52.1, 7.8, 7.8), { col: 'L', y: 47 }, [[-57, 47], [-54, 43.2], [-17, 43.2], [-12.5, 52]]],
  ['dpad_up', '✚ ↑', arm(-24.9, 44.4, 7.8, 7.8), { col: 'L', y: 59.5 }, [[-46, 59.5], [-37, 48.3], [-25, 48.3]]],
  ['dpad_left', '✚ ←', arm(-32.6, 52.1, 7.8, 7.8), { col: 'L', y: 72 }, [[-44, 72], [-32, 58]]],
  ['dpad_down', '✚ ↓', arm(-24.9, 59.9, 7.8, 7.8), { col: 'L', y: 84.5 }, [[-44, 84.5], [-24, 66]]],
  ['RT', 'RT', area(TRIGGER), { col: 'R', y: -3 }, [[60, -3], [47, 1]]],
  ['RB', 'RB', area(BUMPER), { col: 'R', y: 9.5 }, [[53, 9.5]]],
  ['Y', 'Y', dot(41, 19.1, 5.6), { col: 'R', y: 22 }, [[52, 22], [46.6, 20]]],
  ['B', 'B', dot(51.9, 30, 5.6), { col: 'R', y: 34.5 }, [[62, 34.5], [57, 32]]],
  ['X', 'X', dot(30.1, 30, 5.6), { col: 'R', y: 47 }, [[62, 47], [57, 38.5], [48.5, 36.5], [42, 30], [35.7, 30]]],
  ['A', 'A', dot(41, 40.9, 5.6), { col: 'R', y: 59.5 }, [[58, 59.5], [45.4, 44.6]]],
  ['mouse_toggle', 'R', dot(...STICK_R, 11.8), { col: 'R', y: 72 }, [[47, 72], [31.5, 60]]],
  ['RS', 'R3', dot(...STICK_R, 8.6), { col: 'R', y: 84.5 }, [[41, 84.5], [24.5, 61.6]]],
  ['Back', 'View', dot(-11.6, 30, 3.8), { x: -36, y: -14.5 }, [[-27, -9.8], [-13, 26.2]]],
  ['Guide', 'Home', dot(0, 14.5, 6.4), { x: 0, y: -14.5 }, [[0, -9.8], [0, 8]]],
  ['Start', 'Menu', dot(11.6, 30, 3.8), { x: 36, y: -14.5 }, [[27, -9.8], [13, 26.2]]],
  ['P1', 'P1', area(flip(PADDLE_OUT)), { x: -35.4, y: 106.5 }, [[-35.4, 101.8], [-35.4, 96]]],
  ['P2', 'P2', area(flip(PADDLE_IN)), { x: -11.8, y: 106.5 }, [[-11.8, 101.8], [-14, 91]]],
  ['P3', 'P3', area(PADDLE_IN), { x: 11.8, y: 106.5 }, [[11.8, 101.8], [14, 91]]],
  ['P4', 'P4', area(PADDLE_OUT), { x: 35.4, y: 106.5 }, [[35.4, 101.8], [35.4, 96]]],
];

/**
 * Foto del pad con le zone cliccabili e un'etichetta per controllo. nameOf(id)
 * dà il nome per i lettori di schermo. onPick(controlId) al clic/Invio/Spazio;
 * 'stick' per lo stick sinistro (4 direzioni), 'mouse_toggle' per il destro.
 * update({ profile, state, picking }) aggiorna i nodi esistenti.
 */
export function createPad({ onPick, nameOf = (id) => id } = {}) {
  const kindOf = new Map(CONTROLS.map((c) => [c.id, c.kind])).set('stick', 'stick');
  const cap = ([x, y]) => s('image', {
    href: 'assets/pad-stick.webp', x: X(x - CAP / 2), y: Y(y - CAP / 2), width: CAP * MM, height: CAP * MM,
  });
  const leftCap = cap(STICK_L);
  const rightCap = cap(STICK_R);
  const svg = s('svg', { viewBox: '0 0 720 351', class: 'pad-svg', role: 'group' },
    s('image', { href: 'assets/pad.webp', x: X(-84), y: Y(-10), width: 168 * MM, height: 124 * MM }),
    leftCap, rightCap);

  const byId = new Map();
  for (const [id, name, { tag, ...shape }, tagAt, line] of LAYOUT) {
    const w = tagAt.col ? 128 : (tagAt.y < 0 ? 88 : 58);
    const x = tagAt.col === 'L' ? 2 : tagAt.col === 'R' ? 590 : X(tagAt.x) - w / 2;
    const y = Y(tagAt.y) - 12;
    const from = tagAt.col ? [[(tagAt.col === 'L' ? 130 : 590), Y(tagAt.y)]] : [];
    const path = [...from, ...line.map(([a, b]) => [X(a), Y(b)])].map((q) => q.map((v) => v.toFixed(1)).join(',')).join(' ');
    const fill = s('rect', { x, y, width: 0, height: 24, rx: 6, class: 'pad-fill' });
    const bind = s('text', { x: x + w - 8, y: y + 16.5, class: 'pad-bind', 'text-anchor': 'end' });
    const kind = kindOf.get(id);
    const group = s('g', { class: `pad-ctl kind-${kind}${id === 'LS' || id === 'RS' ? ' press' : ''}`, style: `--c:${PAD_COLORS[kind]}`, role: 'button', tabindex: '0', 'aria-label': nameOf(id) },
      s('polyline', { points: path, class: 'pad-line' }),
      s(tag, { ...shape, class: 'pad-zone' }),
      s('g', { class: 'pad-tag' },
        s('rect', { x, y, width: w, height: 24, rx: 6, class: 'pad-box' }), fill,
        s('text', { x: x + 8, y: y + 16.5, class: 'pad-name', text: name }), bind));
    group.addEventListener('click', () => onPick?.(id));
    group.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick?.(id); }
    });
    svg.append(group);
    byId.set(id, { kind, group, bind, fill, w });
  }

  function update({ profile, state, picking } = {}) {
    for (const [id, c] of byId) {
      // Lo stick mostra le 4 direzioni insieme, nell'ordine di W A S D.
      c.bind.textContent = id === 'stick'
        ? ['stick_up', 'stick_left', 'stick_down', 'stick_right']
          .map((k) => controlOf(profile, k)).filter((i) => i != null).map(keyLabel).join(' ') || '—'
        : keyLabel(controlOf(profile, id));
      c.group.classList.toggle('dim', !!profile?.stick_only && c.kind !== 'stick' && c.kind !== 'mouse');
      c.group.classList.toggle('picking', !!picking && (picking.control === id
        || (id === 'stick' && String(picking.control ?? '').startsWith('stick_'))));
    }
    if (!state) return;
    const [dx, dy] = state.dpad ?? [0, 0];
    const moved = ([x, y] = [0, 0]) => Math.min(1, Math.hypot(x, y));
    // Quanto è premuto ogni controllo, 0..1.
    const level = {
      LT: state.lt ?? 0, RT: state.rt ?? 0, stick: moved(state.stick), mouse_toggle: moved(state.right),
      dpad_up: +(dy < 0), dpad_down: +(dy > 0), dpad_left: +(dx < 0), dpad_right: +(dx > 0),
    };
    for (const b of state.buttons ?? []) level[b] = 1;
    for (const [id, c] of byId) {
      const v = Math.max(0, Math.min(1, level[id] ?? 0));
      c.group.classList.toggle('on', v > 0.02);
      c.fill.setAttribute('width', (v * c.w).toFixed(1));
    }
    for (const [el, pos] of [[leftCap, state.stick], [rightCap, state.right]]) {
      const [x, y] = pos ?? [0, 0];
      el.setAttribute('transform', `translate(${(x * TRAVEL * MM).toFixed(1)} ${(y * TRAVEL * MM).toFixed(1)})`);
    }
  }

  return { el: svg, update };
}
