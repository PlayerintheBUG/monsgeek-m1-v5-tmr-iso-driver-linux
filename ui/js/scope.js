// scope.js — Grafici dal vivo degli stick, usati dalla scheda Controller:
// createScope (dove si trova lo stick e fin dove è arrivato), createCurve
// (risposta ingresso → uscita con il punto attuale), createTravel (corsa dei
// quattro tasti dello stick). Solo SVG/DOM, nessun timer: si aggiornano quando
// arriva uno stato nuovo.
//
// Le funzioni pure (travelOf, mouseCurve, inverse, createReach) sono testate in Node.

import { responseCurve, shapeCurve, s } from './pad.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const pct = (v) => `${Math.round(v * 100)}%`;

// Come TRAVEL_LO/TRAVEL_HI del mapper (20 e 690 in unità da 0,005 mm).
const TRAVEL_LO_MM = 0.1;
const TRAVEL_HI_MM = 3.45;

/** Corsa in mm → 0..1, la stessa scala della zona morta e della corsa massima. */
export function travelOf(mm) {
  return clamp(((mm ?? 0) - TRAVEL_LO_MM) / (TRAVEL_HI_MM - TRAVEL_LO_MM), 0, 1);
}

/** Velocità del mouse (0..1 di vmax) → deflessione, come `deflect` del driver. */
export function mouseCurve(t, mouse) {
  if (t * Math.max(1, mouse?.vmax ?? 1) <= (mouse?.deadzone ?? 0)) return 0;
  return shapeCurve(t, mouse?.curve, mouse?.gamma);
}

/** Ingresso che dà l'uscita `v` su una curva crescente (per disegnare il punto). */
export function inverse(fn, v) {
  let lo = 0; let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (fn(mid) < v) lo = mid; else hi = mid;
  }
  return hi;
}

/**
 * Percorso e punto più lontano dell'ultimo movimento. Restano visibili anche a
 * stick tornato al centro (un colpo di mouse dura troppo poco per vederlo) e
 * ricominciano da capo al movimento successivo.
 */
export function createReach(limit = 90) {
  const path = [];
  let max = 0;
  let resting = true;
  return {
    path,
    get max() { return max; },
    push(x, y) {
      const r = Math.hypot(x, y);
      if (r < 0.01) {
        if (!resting) path.push([0, 0]);
        resting = true;
        return;
      }
      if (resting) { path.length = 0; path.push([0, 0]); max = 0; resting = false; }
      const last = path[path.length - 1];
      if (Math.hypot(x - last[0], y - last[1]) > 0.004) path.push([x, y]);
      if (path.length > limit) path.shift();
      max = Math.max(max, Math.min(r, Math.SQRT2));
    },
  };
}

// ---------------------------------------------------------------- createScope
const C = 170; // centro
const R = 140; // raggio che corrisponde al 100 %

/**
 * Quadrante di uno stick. `color` è il colore del punto. Con `onChange`
 * (stick sinistro) zona morta e corsa massima si trascinano sul grafico.
 * update({ response, out: [x, y], input: [x, y] | null })
 */
export function createScope({ color, onChange, label = '' } = {}) {
  const svg = s('svg', { viewBox: '0 0 340 340', class: 'scope', role: 'img', 'aria-label': label, style: `--c:${color}` });
  const limit = s('circle', { cx: C, cy: C, r: R, class: 'scope-limit' });
  const square = s('rect', { x: C - R, y: C - R, width: 2 * R, height: 2 * R, rx: 4, class: 'scope-limit' });
  const dead = s('circle', { cx: C, cy: C, r: 0, class: 'scope-dead' });
  const ring = s('circle', { cx: C, cy: C, r: R, class: 'scope-ring' });
  const peak = s('circle', { cx: C, cy: C, r: 0, class: 'scope-peak' });
  const path = s('polyline', { class: 'scope-path', points: '' });
  const vec = s('line', { x1: C, y1: C, x2: C, y2: C, class: 'scope-vec' });
  const dotIn = s('circle', { cx: C, cy: C, r: 7, class: 'scope-in' });
  const dotOut = s('circle', { cx: C, cy: C, r: 12, class: 'scope-out' });
  svg.append(
    s('rect', { x: 0.5, y: 0.5, width: 339, height: 339, rx: 14, class: 'scope-bg' }),
    s('g', { class: 'scope-grid' },
      s('line', { x1: C, y1: C - R, x2: C, y2: C + R }),
      s('line', { x1: C - R, y1: C, x2: C + R, y2: C }),
      ...[0.25, 0.5, 0.75].map((k) => s('circle', { cx: C, cy: C, r: k * R }))),
    ...[0.5, 1].map((k) => s('text', { x: C + 5, y: C - k * R - 5, class: 'scope-txt', text: pct(k) })),
    limit, square, dead, ring, peak, path, vec, dotIn, dotOut);

  const value = document.createElement('div');
  value.className = 'scope-value';
  const cells = ['X', 'Y', 'now', 'max'].map((k) => {
    const cell = document.createElement('span');
    const b = document.createElement('b');
    cell.append(k === 'now' ? '●' : k, ' ', b);
    cell.classList.toggle('hot', k === 'now');
    value.append(cell);
    return b;
  });
  const wrap = document.createElement('div');
  wrap.className = 'scope-wrap';
  wrap.append(svg, value);

  const reach = createReach();
  let response = null;

  if (onChange) {
    svg.classList.add('editable');
    let drag = null;
    let draft = null;
    const radius = (e) => {
      const b = svg.getBoundingClientRect();
      return Math.hypot(((e.clientX - b.left) / b.width) * 340 - C, ((e.clientY - b.top) / b.height) * 340 - C) / R;
    };
    svg.addEventListener('pointerdown', (e) => {
      if (!response) return;
      const r = radius(e);
      const lo = Math.abs(r - response.deadzone);
      const hi = Math.abs(r - response.saturation);
      if (Math.min(lo, hi) > 0.1) return;
      drag = lo <= hi ? dead : ring;
      draft = { deadzone: response.deadzone, saturation: response.saturation };
      svg.setPointerCapture(e.pointerId);
      drag.classList.add('hot');
    });
    svg.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const r = radius(e);
      if (drag === dead) draft.deadzone = clamp(r, 0, Math.min(0.4, draft.saturation - 0.05));
      else draft.saturation = clamp(r, Math.max(0.5, draft.deadzone + 0.05), 1);
      onChange({ ...draft });
    });
    const end = () => { drag?.classList.remove('hot'); drag = null; };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
  } else {
    ring.style.display = 'none';
  }

  const at = (v) => (C + v * R).toFixed(1);
  function update({ response: resp, out = [0, 0], input = null } = {}) {
    response = resp ?? null;
    dead.setAttribute('r', ((resp?.deadzone ?? 0) * R).toFixed(1));
    ring.setAttribute('r', ((resp?.saturation ?? 1) * R).toFixed(1));
    square.style.display = resp?.square ? '' : 'none';
    limit.style.display = resp?.square ? 'none' : '';

    const [x, y] = out;
    reach.push(x, y);
    path.setAttribute('points', reach.path.map(([a, b]) => `${at(a)},${at(b)}`).join(' '));
    peak.setAttribute('r', (Math.min(reach.max, 1) * R).toFixed(1));
    peak.style.display = reach.max > 0 ? '' : 'none';
    for (const [el, ax, ay] of [[vec, 'x2', 'y2'], [dotOut, 'cx', 'cy']]) {
      el.setAttribute(ax, at(x));
      el.setAttribute(ay, at(y));
    }
    dotIn.style.display = input && Math.hypot(...input) > 0.01 ? '' : 'none';
    if (input) {
      dotIn.setAttribute('cx', at(input[0]));
      dotIn.setAttribute('cy', at(input[1]));
    }
    const txt = [pct(x), pct(-y), pct(Math.min(1, Math.hypot(x, y))), pct(Math.min(1, reach.max))];
    cells.forEach((c, i) => { c.textContent = txt[i].replace('-0%', '0%'); });
  }
  return { el: wrap, update };
}

// ---------------------------------------------------------------- createCurve
const X0 = 34; const Y0 = 148; const W = 236; const H = 134;

/**
 * Curva ingresso → uscita. update(fn, points): fn(0..1) → 0..1, points =
 * [{ x, y, text }] i punti attuali.
 */
export function createCurve({ color, xLabel = '', yLabel = '' } = {}) {
  const px = (v) => (X0 + v * W).toFixed(1);
  const py = (v) => (Y0 - v * H).toFixed(1);
  const area = s('path', { class: 'curve-area' });
  const line = s('path', { class: 'curve-line' });
  const live = s('g', {});
  const svg = s('svg', { viewBox: '0 0 280 182', class: 'curve', style: `--c:${color}` },
    s('g', { class: 'scope-grid' },
      ...[0, 0.25, 0.5, 0.75, 1].flatMap((k) => [
        s('line', { x1: px(k), y1: py(0), x2: px(k), y2: py(1) }),
        s('line', { x1: px(0), y1: py(k), x2: px(1), y2: py(k) })])),
    ...[0, 0.5, 1].flatMap((k) => [
      s('text', { x: X0 - 5, y: Number(py(k)) + 4, class: 'scope-txt', 'text-anchor': 'end', text: pct(k) }),
      s('text', { x: px(k), y: Y0 + 14, class: 'scope-txt', 'text-anchor': k === 1 ? 'end' : 'middle', text: pct(k) })]),
    s('text', { x: X0 + W / 2, y: Y0 + 29, class: 'scope-txt', 'text-anchor': 'middle', text: `${xLabel} → ${yLabel}` }),
    area, line, live);
  let sig = '';
  function update(fn, points = []) {
    let d = '';
    for (let i = 0; i <= 80; i++) d += `${i ? 'L' : 'M'}${px(i / 80)} ${py(fn(i / 80))}`;
    if (d !== sig) {
      sig = d;
      line.setAttribute('d', d);
      area.setAttribute('d', `${d}L${px(1)} ${py(0)}L${px(0)} ${py(0)}Z`);
    }
    live.replaceChildren(...points.flatMap((p) => [
      s('path', { class: 'curve-guide', d: `M${px(p.x)} ${py(0)}L${px(p.x)} ${py(p.y)}L${px(0)} ${py(p.y)}` }),
      s('circle', { cx: px(p.x), cy: py(p.y), r: 6, class: 'scope-out' }),
      s('text', { x: Number(px(p.x)) + (p.x > 0.8 ? -10 : 10), y: Number(py(p.y)) + 14, class: 'curve-pt', 'text-anchor': p.x > 0.8 ? 'end' : 'start', text: p.text ?? '' })]));
  }
  return { el: svg, update };
}

// --------------------------------------------------------------- createTravel
/** Barre della corsa dei tasti. update([{ label, mm }], response) */
export function createTravel({ color } = {}) {
  const el = document.createElement('div');
  el.className = 'travel';
  el.style.setProperty('--c', color);
  const rows = Array.from({ length: 4 }, () => {
    const row = document.createElement('div');
    row.innerHTML = '<b></b><div class="travel-bar"><i></i><u></u><u></u></div><span></span>';
    el.append(row);
    const [name, bar, val] = row.children;
    return { name, fill: bar.children[0], lo: bar.children[1], hi: bar.children[2], val };
  });
  return {
    el,
    update(keys, response) {
      rows.forEach((r, i) => {
        const { label = '—', mm = 0 } = keys[i] ?? {};
        r.name.textContent = label;
        r.fill.style.width = pct(travelOf(mm));
        r.lo.style.left = pct(response?.deadzone ?? 0);
        r.hi.style.left = pct(response?.saturation ?? 1);
        r.val.textContent = `${mm.toFixed(2)} mm`;
      });
    },
  };
}

export { responseCurve };
