// pad.js — Disegno SVG del controller Xbox virtuale (la tastiera come gamepad).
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
/**
 * Pad SVG interattivo. nameOf(controlId) dà il nome per i lettori di schermo.
 * onPick(controlId) al clic/Invio/Spazio; 'stick' per il
 * cerchio dello stick sinistro (4 direzioni), 'mouse_toggle' per quello destro.
 * update({ profile, state, picking }) aggiorna i nodi esistenti.
 */
export function createPad({ onPick, nameOf = (id) => id } = {}) {
  const registry = []; // { id, kind, group, bind } per gli aggiornamenti
  const byId = new Map();

  /** Gruppo cliccabile e accessibile da tastiera con il suo testo di bind. */
  function ctl(id, kind, bindAttrs, ...shapes) {
    const group = s('g', { class: `pad-ctl kind-${kind}`, role: 'button', tabindex: '0', 'aria-label': nameOf(id) });
    const pick = () => onPick?.(id);
    group.addEventListener('click', pick);
    group.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
    });
    let bind = null;
    if (bindAttrs) {
      bind = s('text', bindAttrs);
      group.append(bind);
    }
    group.append(...shapes);
    const entry = { id, kind, group, bind };
    registry.push(entry);
    byId.set(id, entry);
    return group;
  }

  const svg = s('svg', { viewBox: '0 0 720 380', class: 'pad-svg', role: 'group' });

  // Trigger e dorsali in una riga sola, con il tasto assegnato sotto. Il
  // riempimento dei trigger segue la corsa (state.lt/rt).
  const shoulder = (id, kind, cx, fill) => ctl(id, kind, { x: cx, y: 44, class: 'pad-bind', 'text-anchor': 'middle' },
    s('rect', { x: cx - 44, y: 4, width: 88, height: 24, rx: 12, class: 'pad-shape' }), fill,
    s('text', { x: cx, y: 21, class: 'pad-key', 'text-anchor': 'middle', text: id }));
  const trigFill = (cx) => s('rect', { x: cx - 42, y: 6, width: 0, height: 20, rx: 10, class: 'trig-fill' });
  const ltFill = trigFill(140);
  const rtFill = trigFill(580);
  svg.append(shoulder('LT', 'trigger', 140, ltFill), shoulder('LB', 'button', 240),
    shoulder('RB', 'button', 480), shoulder('RT', 'trigger', 580, rtFill));

  // Tutto il resto è disegnato con la scocca, più in basso.
  const body = s('g', { transform: 'translate(0 -52)' });
  svg.append(body);

  // Scocca
  body.append(s('path', {
    class: 'pad-body',
    d: 'M 168 118 C 120 128, 70 158, 58 215 C 48 265, 62 320, 98 358 C 122 384, 158 380, 178 354 C 192 336, 212 326, 238 322 C 275 392, 445 392, 482 322 C 508 326, 528 336, 542 354 C 562 380, 598 384, 622 358 C 658 320, 672 265, 662 215 C 650 158, 600 128, 552 118 C 523 112, 496 119, 466 124 C 427 130, 396 132, 360 132 C 324 132, 293 130, 254 124 C 224 119, 197 112, 168 118 Z',
  }));

  // Paddle posteriori P1..P4
  // (sotto la scocca, uno accanto all'altro: dietro le impugnature non si leggevano)
  const paddles = [['P1', 78], ['P2', 166], ['P3', 554], ['P4', 642]];
  for (const [id, cx] of paddles) {
    const bindText = s('tspan', { class: 'pad-bind' });
    const nameText = s('text', { x: cx, y: 418, class: 'pad-pl', 'text-anchor': 'middle' }, `${id} `, bindText);
    body.append(ctl(id, 'button', null,
      s('rect', { x: cx - 40, y: 400, width: 80, height: 26, rx: 13, class: 'pad-shape paddle' }),
      nameText));
    byId.get(id).bind = bindText;
  }

  // Stick sinistro: il cerchio avvia i 4 passi delle direzioni; L3 = pulsante LS
  const lsDot = s('circle', { cx: 218, cy: 236, r: 18, class: 'pad-stickdot' });
  const lsRing = s('circle', { cx: 218, cy: 236, r: 48, class: 'pad-ring' });
  body.append(
    ctl('stick', 'stick', { x: 218, y: 314, class: 'pad-bind', 'text-anchor': 'middle' },
      s('circle', { cx: 218, cy: 236, r: 48, class: 'pad-shape well' }), lsRing, lsDot),
    ctl('LS', 'button', { x: 282, y: 264, class: 'pad-bind', 'text-anchor': 'middle' },
      s('circle', { cx: 282, cy: 236, r: 11, class: 'pad-shape small' }),
      s('text', { x: 282, y: 240, class: 'pad-key small', 'text-anchor': 'middle', text: 'L3' })),
  );

  // Croce direzionale
  body.append(s('rect', { x: 328, y: 294, width: 20, height: 20, rx: 3, class: 'pad-shape well static' }));
  const dpUp = s('rect', { x: 328, y: 268, width: 20, height: 27, rx: 4, class: 'pad-shape well' });
  const dpDown = s('rect', { x: 328, y: 315, width: 20, height: 27, rx: 4, class: 'pad-shape well' });
  const dpLeft = s('rect', { x: 303, y: 294, width: 26, height: 20, rx: 4, class: 'pad-shape well' });
  const dpRight = s('rect', { x: 347, y: 294, width: 26, height: 20, rx: 4, class: 'pad-shape well' });
  body.append(
    ctl('dpad_up', 'dpad', { x: 338, y: 260, class: 'pad-bind', 'text-anchor': 'middle' }, dpUp),
    ctl('dpad_down', 'dpad', { x: 338, y: 360, class: 'pad-bind', 'text-anchor': 'middle' }, dpDown),
    ctl('dpad_left', 'dpad', { x: 295, y: 309, class: 'pad-bind', 'text-anchor': 'end' }, dpLeft),
    ctl('dpad_right', 'dpad', { x: 381, y: 309, class: 'pad-bind', 'text-anchor': 'start' }, dpRight),
  );

  // Pulsanti centrali
  body.append(
    ctl('Guide', 'button', { x: 360, y: 200, class: 'pad-bind', 'text-anchor': 'middle' },
      s('circle', { cx: 360, cy: 158, r: 26, class: 'pad-shape well' }),
      s('text', { x: 360, y: 164, class: 'pad-key', 'text-anchor': 'middle', text: '⌂' })),
    ctl('Back', 'button', { x: 306, y: 239, class: 'pad-bind', 'text-anchor': 'middle' },
      s('circle', { cx: 306, cy: 206, r: 15, class: 'pad-shape well' }),
      s('text', { x: 306, y: 211, class: 'pad-key', 'text-anchor': 'middle', text: '⧉' })),
    ctl('Start', 'button', { x: 414, y: 239, class: 'pad-bind', 'text-anchor': 'middle' },
      s('circle', { cx: 414, cy: 206, r: 15, class: 'pad-shape well' }),
      s('text', { x: 414, y: 211, class: 'pad-key', 'text-anchor': 'middle', text: '≡' })),
  );

  // Pulsanti fronte
  const faces = [
    ['Y', 498, 178, 184, 213], ['X', 452, 222, 228, 257],
    ['B', 544, 222, 228, 257], ['A', 498, 266, 272, 301],
  ];
  for (const [id, cx, cy, ty, by] of faces) {
    body.append(ctl(id, 'button', { x: cx, y: by, class: 'pad-bind', 'text-anchor': 'middle' },
      s('circle', { cx, cy, r: 20, class: 'pad-shape face' }),
      s('text', { x: cx, y: ty, class: 'pad-key', 'text-anchor': 'middle', text: id })));
  }

  // Stick destro = mouse; R3 = pulsante RS
  const rsDot = s('circle', { cx: 566, cy: 312, r: 12, class: 'pad-stickdot mouse' });
  body.append(
    ctl('mouse_toggle', 'mouse', { x: 566, y: 361, class: 'pad-bind', 'text-anchor': 'middle' },
      s('circle', { cx: 566, cy: 312, r: 33, class: 'pad-shape well' }), rsDot),
    s('text', { x: 605, y: 316, class: 'pad-bind mouse-lbl', 'text-anchor': 'start', text: 'mouse' }),
    ctl('RS', 'button', { x: 520, y: 340, class: 'pad-bind', 'text-anchor': 'middle' },
      s('circle', { cx: 520, cy: 312, r: 11, class: 'pad-shape small' }),
      s('text', { x: 520, y: 316, class: 'pad-key small', 'text-anchor': 'middle', text: 'R3' })),
  );

  // ------------------------------------------------------------- aggiornamento
  function update({ profile, state, picking } = {}) {
    const stickOnly = !!profile?.stick_only;
    for (const c of registry) {
      // Testo del tasto assegnato
      if (c.bind) {
        if (c.id === 'stick') {
          // le 4 direzioni in un'unica etichetta, nell'ordine di W A S D
          const keys = ['stick_up', 'stick_left', 'stick_down', 'stick_right']
            .map((id) => controlOf(profile, id)).filter((i) => i != null).map(keyLabel);
          c.bind.textContent = keys.length ? keys.join(' ') : '—';
        } else if (c.id === 'mouse_toggle') {
          c.bind.textContent = keyLabel(controlOf(profile, c.id));
        } else {
          c.bind.textContent = keyLabel(controlOf(profile, c.id));
        }
      }
      // Con stick_only i controlli ignorati sono attenuati
      c.group.classList.toggle('dim', stickOnly && c.kind !== 'stick' && c.kind !== 'mouse');
      // Controllo in fase di assegnazione
      const pickingThis = !!picking && (picking.control === c.id
        || (c.id === 'stick' && String(picking.control ?? '').startsWith('stick_')));
      c.group.classList.toggle('picking', pickingThis);
    }

    if (!state) return;
    const buttons = new Set(state.buttons ?? []);
    for (const c of registry) {
      if (c.kind === 'button') c.group.classList.toggle('on', buttons.has(c.id));
    }
    ltFill.setAttribute('width', (84 * Math.max(0, Math.min(1, state.lt ?? 0))).toFixed(1));
    rtFill.setAttribute('width', (84 * Math.max(0, Math.min(1, state.rt ?? 0))).toFixed(1));
    byId.get('LT').group.classList.toggle('on', (state.lt ?? 0) > 0.05);
    byId.get('RT').group.classList.toggle('on', (state.rt ?? 0) > 0.05);

    const [dx, dy] = state.dpad ?? [0, 0];
    byId.get('dpad_up').group.classList.toggle('on', dy < 0);
    byId.get('dpad_down').group.classList.toggle('on', dy > 0);
    byId.get('dpad_left').group.classList.toggle('on', dx < 0);
    byId.get('dpad_right').group.classList.toggle('on', dx > 0);

    const [sx, sy] = state.stick ?? [0, 0];
    lsDot.setAttribute('cx', (218 + sx * 28).toFixed(1));
    lsDot.setAttribute('cy', (236 + sy * 28).toFixed(1));
    lsRing.style.opacity = Math.abs(sx) + Math.abs(sy) > 0.02 ? 0.85 : 0.25;
    const [rx, ry] = state.right ?? [0, 0];
    rsDot.setAttribute('cx', (566 + rx * 19).toFixed(1));
    rsDot.setAttribute('cy', (312 + ry * 19).toFixed(1));
  }

  return { el: svg, update };
}
