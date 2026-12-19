// Pannello "Prestazioni": impostazioni magnetiche dei tasti SELEZIONATI.
// Fase 1: solo i campi verificati in PROTOCOLLO.md. Tutto passa dalla bozza
// dello store (setKeyField): nessun comando diretto alla tastiera.
//
// Forma del campo "mode": sul dispositivo è { mode, rt, raw } (raw = byte
// codificato, decMagnetism sub 7). Lo si scrive con la STESSA forma e con raw
// ricalcolato, altrimenti setKeyField non rimuove la bozza quando il
// valore coincide con quello di fabbrica e apply() segnalerebbe un falso
// mismatch al rilettura (confronto JSON).
//
// Passo di annulla: store.setKeyField crea UN passo per chiamata. Con valori
// misti una sola chiamata non è espressiva, quindi si raggruppa per il valore
// comune (RT per il cambio modalità, modalità per il toggle RT) e si accetta
// un passo di annulla per gruppo: è inevitabile con l'API pubblica.

import { addStrings } from '../i18n.js';
import { MIXED } from '../store.js';

addStrings('it', {
  perf: {
    title: 'Prestazioni',
    selectHint: 'Nessun tasto selezionato: usa i pulsanti qui sopra per scegliere un gruppo.',
    presetAll: 'Tutti',
    presetWasd: 'WASD',
    presetNumbers: 'Riga numeri',
    presetArrows: 'Frecce',
    mode: 'Modalità del tasto',
    rt: 'Rapid Trigger',
    mixedModeNote: 'I tasti selezionati hanno modalità diverse: le sezioni specifiche compaiono quando la modalità è comune.',
    travelSection: 'Corsa e zone morte',
    travel: 'Punto di attivazione',
    liftTravel: 'Punto di rilascio',
    rtPress: 'Sensibilità in pressione',
    rtLift: 'Sensibilità in rilascio',
    sameSens: 'Stessa sensibilità',
    deadzone: 'Zona morta inferiore',
    topDeadzone: 'Zona morta superiore',
    dksSection: 'DKS',
    dksTravel: 'Corsa iniziale DKS',
    dksModes: 'Modi DKS alle 4 soglie',
    dksNote: 'Il significato dei valori 0–3 segue la webapp ufficiale ed è ancora da confermare.',
    dksNone: 'nessuna', dksPress: 'pressione', dksHold: 'tieni', dksRelease: 'rilascio',
    mtSection: 'Mod-Tap',
    mtTime: 'Tempo di pressione lunga',
    snapSection: 'Snap Tap',
    snapPartner: 'Tasto abbinato',
    choosePartner: 'Scegli il tasto abbinato',
    waitingPartner: 'Clicca il secondo tasto sulla tastiera…',
    snapSingle: 'Snap Tap richiede un solo tasto selezionato.',
    snapDone: 'Snap Tap configurato: {a} ↔ {b}',
    reset: 'Ripristina valori di fabbrica',
    diagram: 'Diagramma della corsa',
    switchType: 'Tipo di switch',
  },
});
addStrings('en', {
  perf: {
    title: 'Performance',
    selectHint: 'No key selected: use the buttons above to pick a group.',
    presetAll: 'All',
    presetWasd: 'WASD',
    presetNumbers: 'Number row',
    presetArrows: 'Arrows',
    mode: 'Key mode',
    rt: 'Rapid Trigger',
    mixedModeNote: 'The selected keys have different modes: the mode-specific sections appear once the mode is shared.',
    travelSection: 'Travel and dead zones',
    travel: 'Actuation point',
    liftTravel: 'Release point',
    rtPress: 'Press sensitivity',
    rtLift: 'Release sensitivity',
    sameSens: 'Same sensitivity',
    deadzone: 'Bottom dead zone',
    topDeadzone: 'Top dead zone',
    dksSection: 'DKS',
    dksTravel: 'DKS initial travel',
    dksModes: 'DKS modes at the 4 thresholds',
    dksNote: 'The meaning of values 0–3 follows the official webapp and still needs confirmation.',
    dksNone: 'none', dksPress: 'press', dksHold: 'hold', dksRelease: 'release',
    mtSection: 'Mod-Tap',
    mtTime: 'Long press time',
    snapSection: 'Snap Tap',
    snapPartner: 'Partner key',
    choosePartner: 'Choose the partner key',
    waitingPartner: 'Click the second key on the keyboard…',
    snapSingle: 'Snap Tap requires a single selected key.',
    snapDone: 'Snap Tap set: {a} ↔ {b}',
    reset: 'Reset to factory values',
    diagram: 'Travel diagram',
    switchType: 'Switch type',
  },
});

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') el.setAttribute('style', v);
    else if (v !== null && v !== undefined) el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

const MODES = ['normal', 'dks', 'mt', 'tgl_hold', 'tgl_dots', 'snap'];
const DKS_MODE_LABELS = ['perf.dksNone', 'perf.dksPress', 'perf.dksHold', 'perf.dksRelease'];

// Arrotonda al passo (0.01 mm, 10 ms) senza residui floating point.
const quantize = (v, step) => Number((Math.round(v / step) * step).toFixed(6));
const fmtNum = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

// Diagramma della corsa: 0 mm in alto, 4 mm in basso (come la gauge dell'ispettore).
const DG = { y0: 12, h: 180 };
const dgY = (mm) => DG.y0 + (Math.max(0, Math.min(4, mm)) / 4) * DG.h;

const DIAGRAM_SVG = `
<svg viewBox="0 0 170 226" style="width:170px;height:226px;display:block" role="img">
  <defs>
    <pattern id="perfHatch" width="6" height="6" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
      <line x1="0" y1="0" x2="0" y2="6" stroke="rgba(255,255,255,.16)" stroke-width="2"/>
    </pattern>
  </defs>
  <rect x="45" y="12" width="60" height="180" rx="4" fill="#0c0e12" stroke="rgba(255,255,255,.12)"/>
  <rect id="dgTopZone" x="45" y="12" width="60" height="0" fill="url(#perfHatch)"/>
  <rect id="dgBottomZone" x="45" y="192" width="60" height="0" fill="url(#perfHatch)"/>
  <rect id="dgRtBand" x="45" y="0" width="60" height="0" fill="var(--accent)" opacity="0.18" style="display:none"/>
  <line id="dgRel" x1="35" x2="115" y1="0" y2="0" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="4 3"/>
  <line id="dgAct" x1="35" x2="115" y1="0" y2="0" stroke="#ffffff" stroke-width="1.5"/>
  <g id="dgLive" style="display:none">
    <line id="dgLiveLine" x1="35" x2="115" y1="0" y2="0" stroke="var(--accent)" stroke-width="2"/>
    <polygon id="dgLiveTri" points="30,-5 38,0 30,5" fill="var(--accent)"/>
  </g>
  <text x="118" y="16" font-size="9" fill="var(--dim)">0</text>
  <text x="118" y="61" font-size="9" fill="var(--dim)">1</text>
  <text x="118" y="106" font-size="9" fill="var(--dim)">2</text>
  <text x="118" y="151" font-size="9" fill="var(--dim)">3</text>
  <text x="118" y="196" font-size="9" fill="var(--dim)">4 mm</text>
  <text id="dgDepth" x="45" y="216" font-size="10" fill="var(--accent)"></text>
</svg>`;

export function mount(el, ctx) {
  const { store, t, tn, toast, P, layout } = ctx;
  const TL = P.TRAVEL_LIMITS;

  let dragging = null; // slider in trascinamento: update() non tocca il suo valore
  let editing = null; // input numerico con il focus
  let sameSensOn = false;
  let snapWait = null; // { a, prev } mentre si sceglie il tasto abbinato
  let offSnapSel = null;

  const fields = {}; // key -> { field, range, num, valueEl, limits }

  const section = (titleKey, ...children) => h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t(titleKey) }), ...children);

  // ------------------------------------------------------------ intestazione
  const leadEl = h('p', { class: 'lead' });
  const emptyEl = h('div', { class: 'empty', text: t('perf.selectHint') });

  const codes = (list) => list
    .map((c) => layout.KEY_BY_CODE.get(c)?.index)
    .filter((i) => Number.isInteger(i));
  const presets = [
    { key: 'perf.presetAll', run: () => store.selectAll() },
    { key: 'perf.presetWasd', run: () => store.select(codes(['KeyW', 'KeyA', 'KeyS', 'KeyD'])) },
    { key: 'perf.presetNumbers', run: () => store.select(codes(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0'])) },
    { key: 'perf.presetArrows', run: () => store.select(codes(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])) },
  ].map((p) => {
    const chip = h('button', { class: 'chip', text: t(p.key) });
    chip.onclick = p.run;
    return chip;
  });

  el.append(h('h2', { text: t('perf.title') }), leadEl,
    h('div', { class: 'chips', style: 'margin-bottom:14px' }, ...presets), emptyEl);

  // ------------------------------------------------------------------ form
  const mainCol = h('div');
  const sideCol = h('div');
  const formEl = h('div', { style: 'display:none' },
    h('div', { style: 'display:grid;grid-template-columns:minmax(0,1fr) 190px;gap:20px;align-items:start' },
      mainCol, sideCol));
  el.append(formEl);

  // --------------------------------------------------------- slider generico
  function setRange(range, limits, v) {
    range.value = String(v);
    const pct = ((v - limits.min) / (limits.max - limits.min)) * 100;
    range.style.setProperty('--p', `${Math.max(0, Math.min(100, pct))}%`);
  }

  function commit(key, raw) {
    const f = fields[key];
    const lim = f.limits;
    if (!Number.isFinite(raw)) return null;
    const v = quantize(Math.min(lim.max, Math.max(lim.min, raw)), lim.step);
    const sel = [...store.selection];
    if (!sel.length) return null;
    store.transaction(() => {
      store.setKeyField(sel, key, v);
      // "Stessa sensibilità": rtLift segue rtPress (stesso passo di annulla).
      if (key === 'rtPress' && sameSensOn) store.setKeyField(sel, 'rtLift', v);
    });
    return v;
  }

  function sliderField(key, labelKey, unitKey, limits) {
    const range = h('input', { type: 'range', min: limits.min, max: limits.max, step: limits.step });
    const num = h('input', { type: 'number', min: limits.min, max: limits.max, step: limits.step, style: 'width:78px' });
    const valueEl = h('span', { class: 'field-value' });
    const field = h('div', { class: 'field' },
      h('div', { class: 'field-head' },
        h('span', { class: 'field-label' }, t(labelKey), h('small', { text: t(unitKey) })),
        valueEl),
      h('div', { style: 'display:flex;gap:8px;align-items:center' }, range, num));

    // Durante il trascinamento aggiorna SOLO etichetta e riempimento.
    const paint = (v) => {
      setRange(range, limits, v);
      valueEl.classList.remove('mixed');
      valueEl.textContent = fmtNum(v);
      if (document.activeElement !== num) num.value = String(v);
    };
    range.addEventListener('input', () => paint(parseFloat(range.value)));
    range.addEventListener('pointerdown', () => { dragging = key; });
    range.addEventListener('change', () => { dragging = null; commit(key, parseFloat(range.value)); });
    num.addEventListener('focus', () => { editing = key; });
    num.addEventListener('blur', () => { if (editing === key) editing = null; });
    num.addEventListener('change', () => {
      const v = commit(key, parseFloat(num.value));
      if (v != null) { setRange(range, limits, v); num.value = String(v); }
    });

    fields[key] = { key, field, range, num, valueEl, limits };
    return field;
  }

  function refreshSlider(f) {
    const key = f.key;
    f.field.classList.toggle('dirty', [...store.selection].some((i) => store.isKeyFieldDirty(i, key)));
    const common = store.common(key);
    const busy = dragging === key || editing === key;
    if (common === MIXED) {
      f.valueEl.textContent = t('sel.mixed');
      f.valueEl.classList.add('mixed');
      f.num.value = '';
      f.num.placeholder = t('common.unknown');
      if (!busy) {
        const fv = store.focus != null ? store.keyValue(store.focus, key) : undefined;
        setRange(f.range, f.limits, typeof fv === 'number' ? fv : (f.limits.min + f.limits.max) / 2);
      }
      return;
    }
    f.valueEl.classList.remove('mixed');
    f.num.placeholder = '';
    if (typeof common !== 'number') { f.valueEl.textContent = t('common.unknown'); return; }
    f.valueEl.textContent = fmtNum(common);
    if (!busy) {
      setRange(f.range, f.limits, common);
      if (document.activeElement !== f.num) f.num.value = String(common);
    }
  }

  // ---------------------------------------------------- sezione modalità
  const modeChips = MODES.map((m) => {
    const chip = h('button', { class: 'chip', text: t(`mode.${m}`) });
    chip.dataset.mode = m;
    chip.onclick = () => setModeEverywhere(m);
    return chip;
  });
  function setModeEverywhere(mode) {
    // Mantiene il RT di ciascun tasto: si raggruppa per RT corrente (un passo
    // di annulla per gruppo RT; con RT misto è inevitabile con l'API pubblica).
    const groups = new Map();
    for (const i of store.selection) {
      const rt = !!store.keyValue(i, 'mode')?.rt;
      if (!groups.has(rt)) groups.set(rt, []);
      groups.get(rt).push(i);
    }
    store.transaction(() => { for (const [rt, indices] of groups) store.setKeyField(indices, 'mode', modeValue(mode, rt)); });
  }
  // Forma identica a quella letta dal firmware: { mode, rt, raw } (vedi nota in testa).
  function modeValue(mode, rt) {
    return { mode, rt, raw: (rt ? 0x80 : 0) | P.KEY_MODE[mode] };
  }

  const rtCb = h('input', { type: 'checkbox' });
  rtCb.addEventListener('change', () => {
    const rt = rtCb.checked;
    // Raggruppa per modalità corrente: con modalità miste una sola chiamata
    // sovrascriverebbe la modalità degli altri tasti → un passo di annulla
    // per modalità (scelta documentata in testa al file).
    const groups = new Map();
    for (const i of store.selection) {
      const mode = store.keyValue(i, 'mode')?.mode ?? 'normal';
      if (!groups.has(mode)) groups.set(mode, []);
      groups.get(mode).push(i);
    }
    store.transaction(() => { for (const [mode, indices] of groups) store.setKeyField(indices, 'mode', modeValue(mode, rt)); });
  });
  const modeNote = h('p', { class: 'lead', style: 'display:none;margin:8px 0 0', text: t('perf.mixedModeNote') });
  mainCol.append(section('perf.mode',
    h('div', { class: 'chips', style: 'margin-bottom:10px' }, ...modeChips),
    h('label', { class: 'toggle' }, rtCb, h('span'), h('em', { text: t('perf.rt') })),
    modeNote));

  // ---------------------------------------------------- sezione corsa/ZM
  const sameSensCb = h('input', { type: 'checkbox' });
  sameSensCb.addEventListener('change', () => {
    sameSensOn = sameSensCb.checked;
    fields.rtLift.range.disabled = sameSensOn;
    fields.rtLift.num.disabled = sameSensOn;
    if (sameSensOn) {
      // Allinea rtLift a rtPress con un'unica scrittura.
      const rp = store.common('rtPress');
      if (typeof rp === 'number') store.setKeyField([...store.selection], 'rtLift', rp);
    }
  });
  const sameSensRow = h('label', { class: 'toggle small', style: 'margin-top:8px' },
    sameSensCb, h('span'), h('em', { text: t('perf.sameSens') }));

  mainCol.append(section('perf.travelSection',
    h('div', { class: 'grid-2' },
      sliderField('travel', 'perf.travel', 'unit.mm', TL.travel),
      sliderField('liftTravel', 'perf.liftTravel', 'unit.mm', TL.travel),
      sliderField('rtPress', 'perf.rtPress', 'unit.mm', TL.rt),
      sliderField('rtLift', 'perf.rtLift', 'unit.mm', TL.rt),
      sliderField('deadzone', 'perf.deadzone', 'unit.mm', TL.deadzone),
      sliderField('topDeadzone', 'perf.topDeadzone', 'unit.mm', TL.deadzone)),
    sameSensRow));

  // --------------------------------------------------------- sezione DKS
  const dksSelects = [0, 1, 2, 3].map((g) => {
    const sel = h('select');
    DKS_MODE_LABELS.forEach((k, v) => sel.append(h('option', { value: v, text: t(k) })));
    sel.addEventListener('change', () => {
      store.setKeyField([...store.selection], 'dksModes', dksSelects.map((s) => Number(s.value)));
    });
    return sel;
  });
  const secDks = h('div', { class: 'section', style: 'display:none' },
    h('h3', { class: 'section-title', text: t('perf.dksSection') }),
    h('div', { class: 'card', style: 'display:grid;gap:12px' },
      sliderField('dksTravel', 'perf.dksTravel', 'unit.mm', TL.travel),
      h('div', { class: 'field' },
        h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t('perf.dksModes') })),
        h('p', { class: 'lead', style: 'margin:0', text: t('perf.dksNote') }),
        h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, ...dksSelects))));
  mainCol.append(secDks);

  function refreshDks() {
    const common = store.common('dksModes');
    const arr = Array.isArray(common)
      ? common
      : (store.focus != null ? store.keyValue(store.focus, 'dksModes') : null);
    dksSelects.forEach((s, g) => {
      if (document.activeElement === s) return;
      const v = arr?.[g];
      if (v == null) return;
      if (![...s.options].some((o) => Number(o.value) === v)) s.append(h('option', { value: v, text: `? ${v}` }));
      s.value = String(v);
    });
  }

  // ---------------------------------------------------- sezione Mod-Tap
  const secMt = h('div', { class: 'section', style: 'display:none' },
    h('h3', { class: 'section-title', text: t('perf.mtSection') }),
    h('div', { class: 'card' }, sliderField('mtTime', 'perf.mtTime', 'unit.ms', { min: 100, max: 1000, step: 10 })));
  mainCol.append(secMt);

  // ---------------------------------------------------- sezione Snap Tap
  const snapVal = h('span', { class: 'field-value' });
  const snapChoose = h('button', { class: 'ghost', text: t('perf.choosePartner') });
  const snapSingleNote = h('p', { class: 'lead', style: 'display:none;margin:0', text: t('perf.snapSingle') });
  snapChoose.onclick = () => {
    if (store.selection.size !== 1) return;
    const a = [...store.selection][0];
    snapWait = { a, prev: [a] };
    snapChoose.textContent = t('perf.waitingPartner');
    offSnapSel = store.on('selection', onSnapPicked);
  };
  function onSnapPicked() {
    const w = snapWait;
    if (!w) return;
    const sel = [...store.selection];
    let b = sel.find((i) => !w.prev.includes(i));
    if (b == null) b = store.focus;
    const valid = b != null && b !== w.a && layout.KEY_BY_INDEX.has(b);
    offSnapSel?.(); offSnapSel = null;
    snapWait = null;
    snapChoose.textContent = t('perf.choosePartner');
    store.select(w.prev); // ripristina la selezione precedente
    if (!valid) return;
    const rtOf = (i) => !!store.keyValue(i, 'mode')?.rt;
    store.transaction(() => {
      store.setKeyField([w.a], 'snapPartner', b);
      store.setKeyField([b], 'snapPartner', w.a);
      store.setKeyField([w.a], 'mode', modeValue('snap', rtOf(w.a)));
      store.setKeyField([b], 'mode', modeValue('snap', rtOf(b)));
    });
    const label = (i) => layout.KEY_BY_INDEX.get(i)?.label || String(i);
    toast(t('perf.snapDone', { a: label(w.a), b: label(b) }), 'good');
  }
  const secSnap = h('div', { class: 'section', style: 'display:none' },
    h('h3', { class: 'section-title', text: t('perf.snapSection') }),
    h('div', { class: 'card', style: 'display:grid;gap:10px' },
      h('div', { class: 'field' },
        h('div', { class: 'field-head' },
          h('span', { class: 'field-label', text: t('perf.snapPartner') }),
          snapVal)),
      snapChoose,
      snapSingleNote));
  mainCol.append(secSnap);

  function refreshSnap() {
    const single = store.selection.size === 1;
    snapChoose.disabled = !single;
    snapSingleNote.style.display = single ? 'none' : '';
    const common = store.common('snapPartner');
    if (common === MIXED) {
      snapVal.textContent = t('sel.mixed');
      snapVal.classList.add('mixed');
      return;
    }
    snapVal.classList.remove('mixed');
    const p = typeof common === 'number' ? layout.KEY_BY_INDEX.get(common) : null;
    snapVal.textContent = p ? (p.label || p.code) : (common == null ? t('common.unknown') : `#${common}`);
  }

  // ------------------------------------------------------- ripristino
  const resetBtn = h('button', { class: 'ghost', text: t('perf.reset') });
  resetBtn.onclick = () => {
    const sel = [...store.selection];
    if (!sel.length) return;
    // Un passo di annulla per campo (setKeyField ne crea uno per chiamata):
    // 5 campi → 5 passi, inevitabile con l'API pubblica a campo singolo.
    store.transaction(() => {
      store.setKeyField(sel, 'travel', 2.0);
      store.setKeyField(sel, 'liftTravel', 2.0);
      store.setKeyField(sel, 'deadzone', 0.3);
      store.setKeyField(sel, 'topDeadzone', 0);
      store.setKeyField(sel, 'mode', modeValue('normal', false));
    });
  };
  mainCol.append(h('div', { class: 'section' }, resetBtn));

  // ------------------------------------------------- colonna laterale
  const diagramBox = h('div');
  diagramBox.innerHTML = DIAGRAM_SVG;
  const svg = diagramBox.querySelector('svg');
  const dg = {
    topZone: svg.querySelector('#dgTopZone'),
    bottomZone: svg.querySelector('#dgBottomZone'),
    rtBand: svg.querySelector('#dgRtBand'),
    rel: svg.querySelector('#dgRel'),
    act: svg.querySelector('#dgAct'),
    live: svg.querySelector('#dgLive'),
    liveLine: svg.querySelector('#dgLiveLine'),
    liveTri: svg.querySelector('#dgLiveTri'),
    depth: svg.querySelector('#dgDepth'),
  };
  sideCol.append(section('perf.diagram', h('div', { class: 'card', style: 'padding:10px' }, diagramBox)));

  const switchVal = h('div', { class: 'field-value', style: 'margin-top:8px' });
  sideCol.append(h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t('perf.switchType') }),
    h('div', { class: 'card' },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px' },
        h('span', { class: 'field-label', text: t('perf.switchType') }),
        h('span', { class: 'badge', text: t('common.readOnly') })),
      switchVal)));

  // ------------------------------------------- diagramma: valori mostrati
  function dval(key, def) {
    const c = store.common(key);
    if (c !== MIXED && typeof c === 'number') return c;
    const fv = store.focus != null ? store.keyValue(store.focus, key) : undefined;
    return typeof fv === 'number' ? fv : def;
  }
  function updateDiagram() {
    const travel = dval('travel', 2);
    const lift = dval('liftTravel', 2);
    const dz = dval('deadzone', 0.3);
    const tdz = dval('topDeadzone', 0);
    const cm = store.common('mode');
    const rtOn = cm && cm !== MIXED
      ? !!cm.rt
      : [...store.selection].some((i) => store.keyValue(i, 'mode')?.rt);
    dg.topZone.setAttribute('y', dgY(0));
    dg.topZone.setAttribute('height', Math.max(0, dgY(tdz) - dgY(0)));
    dg.bottomZone.setAttribute('y', dgY(4 - dz));
    dg.bottomZone.setAttribute('height', Math.max(0, dgY(4) - dgY(4 - dz)));
    dg.act.setAttribute('y1', dgY(travel));
    dg.act.setAttribute('y2', dgY(travel));
    if (rtOn) {
      // Banda RT autour del punto di attivazione (indicativa).
      dg.rel.style.display = 'none';
      dg.rtBand.style.display = '';
      const top = dgY(travel - dval('rtLift', 0.1));
      dg.rtBand.setAttribute('y', top);
      dg.rtBand.setAttribute('height', Math.max(0, dgY(travel + dval('rtPress', 0.1)) - top));
    } else {
      dg.rtBand.style.display = 'none';
      dg.rel.style.display = '';
      dg.rel.setAttribute('y1', dgY(lift));
      dg.rel.setAttribute('y2', dgY(lift));
    }
  }

  // Indicatore live della profondità del tasto focus (fermato in destroy()).
  let rafId = 0;
  function loop() {
    rafId = requestAnimationFrame(loop);
    const idx = store.focus;
    if (idx == null || !layout.KEY_BY_INDEX.has(idx)) {
      dg.live.style.display = 'none';
      dg.depth.textContent = '';
      return;
    }
    dg.live.style.display = '';
    const d = Math.max(0, Math.min(4, store.depth[idx] || 0));
    const y = dgY(d);
    dg.liveLine.setAttribute('y1', y);
    dg.liveLine.setAttribute('y2', y);
    dg.liveTri.setAttribute('transform', `translate(0 ${y})`);
    const k = layout.KEY_BY_INDEX.get(idx);
    dg.depth.textContent = `${k.label || k.code} · ${d.toFixed(2)} ${t('unit.mm')}`;
  }
  rafId = requestAnimationFrame(loop);

  const onPointerUp = () => { dragging = null; };
  window.addEventListener('pointerup', onPointerUp);

  // ---------------------------------------------------------------- update
  function update() {
    const sel = [...store.selection];
    const n = sel.length;
    leadEl.textContent = n ? tn('sel', n) : '';
    emptyEl.style.display = n ? 'none' : '';
    formEl.style.display = n ? '' : 'none';
    if (!n) return;

    // Modalità + Rapid Trigger
    const cm = store.common('mode');
    const modeName = cm && cm !== MIXED ? cm.mode : null;
    for (const chip of modeChips) chip.classList.toggle('active', modeName === chip.dataset.mode);
    const rts = new Set(sel.map((i) => !!store.keyValue(i, 'mode')?.rt));
    rtCb.checked = rts.size === 1 ? [...rts][0] : false;
    rtCb.indeterminate = rts.size > 1;
    modeNote.style.display = cm === MIXED ? '' : 'none';

    // Visibilità campi legati allo stato RT
    fields.liftTravel.field.style.display = rts.has(false) ? '' : 'none';
    fields.rtPress.field.style.display = fields.rtLift.field.style.display = rts.has(true) ? '' : 'none';
    sameSensRow.style.display = rts.has(true) ? '' : 'none';

    for (const f of Object.values(fields)) refreshSlider(f);

    // Sezioni specifica modalità (solo se la modalità è comune)
    secDks.style.display = modeName === 'dks' ? '' : 'none';
    secMt.style.display = modeName === 'mt' ? '' : 'none';
    secSnap.style.display = modeName === 'snap' ? '' : 'none';
    if (modeName === 'dks') refreshDks();
    if (modeName === 'snap') refreshSnap();

    // Tipo di switch (sola lettura)
    const st = store.common('switchType');
    switchVal.textContent = st == null || st === MIXED ? t('common.unknown') : String(st);

    updateDiagram();
  }

  update();
  return {
    update,
    destroy() {
      cancelAnimationFrame(rafId);
      window.removeEventListener('pointerup', onPointerUp);
      offSnapSel?.();
    },
  };
}
