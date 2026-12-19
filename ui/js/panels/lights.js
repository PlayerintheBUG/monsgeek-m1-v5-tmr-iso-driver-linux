// Pannello "Luci": impostazioni LED principali (0x07) in bozza via store.setLed.
// Fase 1: solo i comandi verificati in PROTOCOLLO.md. musicSync e screenColor
// sono mostrati disattivati con badge "In arrivo". Nessuna scrittura diretta:
// tutto passa dalla bozza e dal pulsante Applica.

import { addStrings } from '../i18n.js';

addStrings('it', {
  lights: {
    title: 'Luci',
    lead: 'Modalità, luminosità, velocità e colore delle luci principali. Le modifiche finiscono in bozza: premi Applica per scriverle sulla tastiera.',
    noticePreview: "L'anteprima sulla tastiera 3D è simulata: l'effetto reale lo calcola la tastiera.",
    modes: 'Modalità',
    adjust: 'Regolazione',
    brightness: 'Luminosità',
    speed: 'Velocità',
    color: 'Colore',
    rainbow: 'Arcobaleno',
    custom: 'Personalizzato',
    options: 'Opzioni',
    comingSide: 'Luci laterali',
    comingMusic: 'Sincronia musica e colore dello schermo',
    perKeyTitle: 'Colori per tasto',
    perKeyLead: 'Le immagini utente sono salvate nella tastiera, non nel profilo: la modalità “Immagine utente” mostra una delle 5 immagini. Le modifiche finiscono in bozza: premi Applica per scriverle sulla tastiera e rileggerle.',
    showOn3d: 'Mostra sulla tastiera 3D',
    showTools: 'Mostra strumenti',
    hideTools: 'Nascondi strumenti',
    noticeUseImage: 'La modalità luce attiva non visualizza questa immagine.',
    useImage: 'Usa questa immagine',
    notRead: 'Immagine non letta dalla tastiera.',
    draftKeys: { one: '1 tasto modificato in bozza', count: '{n} tasti modificati in bozza' },
    brush: 'Pennello',
    paintSelection: 'Colora selezione',
    brushActive: 'Pennello attivo',
    eyedropper: 'Contagocce',
    tools: 'Strumenti',
    fillAll: 'Riempi tutto',
    offSelection: 'Spegni selezione',
    gradient: 'Gradiente',
    dirH: 'Orizzontale',
    dirV: 'Verticale',
    dirD: 'Diagonale',
    applyGradient: 'Applica gradiente',
    copyFrom: 'Copia da immagine',
    opt: {
      snakeZigZag: 'Zig-zag', snakeSpiral: 'Spirale',
      waveDown: 'Giù', waveUp: 'Su',
      fireworksRight: 'Destra', fireworksLeft: 'Sinistra',
      kaleidoOutward: 'Verso fuori', kaleidoInward: 'Verso dentro',
      circleCcw: 'Antorario', circleCw: 'Orario',
      userPicture1: 'Immagine 1', userPicture2: 'Immagine 2', userPicture3: 'Immagine 3',
      userPicture4: 'Immagine 4', userPicture5: 'Immagine 5',
    },
  },
});
addStrings('en', {
  lights: {
    title: 'Lighting',
    lead: 'Modes, brightness, speed and color of the main lights. Changes go to the draft: press Apply to write them to the keyboard.',
    noticePreview: 'The preview on the 3D keyboard is simulated: the real effect is computed by the keyboard.',
    modes: 'Modes',
    adjust: 'Adjustment',
    brightness: 'Brightness',
    speed: 'Speed',
    color: 'Color',
    rainbow: 'Rainbow',
    custom: 'Custom',
    options: 'Options',
    comingSide: 'Side lighting',
    comingMusic: 'Music sync and screen color',
    perKeyTitle: 'Per-key colors',
    perKeyLead: 'User pictures are stored in the keyboard, not in the profile: the “User picture” light mode shows one of 5 pictures. Changes go to the draft: press Apply to write them to the keyboard and read them back.',
    showOn3d: 'Show on 3D keyboard',
    showTools: 'Show tools',
    hideTools: 'Hide tools',
    noticeUseImage: 'The active light mode does not show this picture.',
    useImage: 'Use this picture',
    notRead: 'Picture not read from the keyboard.',
    draftKeys: { one: '1 key modified in draft', count: '{n} keys modified in draft' },
    brush: 'Brush',
    paintSelection: 'Paint selection',
    brushActive: 'Brush active',
    eyedropper: 'Eyedropper',
    tools: 'Tools',
    fillAll: 'Fill all',
    offSelection: 'Turn off selection',
    gradient: 'Gradient',
    dirH: 'Horizontal',
    dirV: 'Vertical',
    dirD: 'Diagonal',
    applyGradient: 'Apply gradient',
    copyFrom: 'Copy from picture',
    opt: {
      snakeZigZag: 'Zigzag', snakeSpiral: 'Spiral',
      waveDown: 'Down', waveUp: 'Up',
      fireworksRight: 'Right', fireworksLeft: 'Left',
      kaleidoOutward: 'Outward', kaleidoInward: 'Inward',
      circleCcw: 'Counterclockwise', circleCw: 'Clockwise',
      userPicture1: 'Picture 1', userPicture2: 'Picture 2', userPicture3: 'Picture 3',
      userPicture4: 'Picture 4', userPicture5: 'Picture 5',
    },
  },
});

// Modalità non ancora verificate (fase 2, PROTOCOLLO.md).
const PHASE2 = new Set(['musicSync', 'screenColor']);

// Colori predefiniti (PROTOCOLLO.md, opt 0..6).
const PRESET_COLORS = ['#ff0000', '#ff8000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff'];

// Un'idea di animazione per gruppo di effetti (anteprima CSS simulata).
const PREVIEW = {
  alwaysOn: 'steady', neon: 'steady', userPicture: 'steady',
  breathe: 'pulse', dazzle: 'pulse',
  meteor: 'flow', ripple: 'flow', keyReaction: 'flow', snake: 'flow', rain: 'flow',
  wave: 'flow', linearWave: 'flow', train: 'flow', sinusoid: 'flow', rainFromTop: 'flow',
  reverseReaction: 'flow', convergence: 'flow', laser: 'flow',
  fireworks: 'burst',
  kaleidoscope: 'spin', circularWave: 'spin',
  off: 'off', musicSync: 'off', screenColor: 'off',
};

const PREVIEW_CSS = `
.lights-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(116px, 1fr)); gap: 8px; }
.lights-grid .card { padding: 7px 9px 8px; font-size: 12.5px; }
.lights-prev { position: relative; height: 20px; border-radius: 5px; overflow: hidden; background: #0c0e12; border: 1px solid var(--line); margin-bottom: 6px; }
.lights-prev i { position: absolute; inset: -60%; display: block; }
.lights-prev i.pv-steady { inset: 0; background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 65%, transparent), color-mix(in srgb, var(--accent) 20%, transparent)); }
.lights-prev i.pv-pulse { inset: 0; background: linear-gradient(135deg, var(--accent), color-mix(in srgb, var(--accent) 30%, transparent)); animation: m1lights-pulse 2.6s ease-in-out infinite; }
.lights-prev i.pv-flow { background: linear-gradient(90deg, transparent 25%, var(--accent) 50%, transparent 75%); background-size: 200% 100%; animation: m1lights-flow 2.2s linear infinite; }
.lights-prev i.pv-burst { background: radial-gradient(circle at 30% 35%, var(--accent), transparent 55%), radial-gradient(circle at 70% 65%, var(--accent), transparent 55%); animation: m1lights-burst 1.4s ease-in-out infinite; }
.lights-prev i.pv-spin { background: conic-gradient(from 0deg, transparent 0 60%, var(--accent) 75%, transparent 90%); animation: m1lights-spin 3s linear infinite; }
.lights-prev i.pv-off { inset: 0; background: #14181d; }
.lights-prev.disabled i { animation: none; opacity: .35; }
@keyframes m1lights-pulse { 50% { opacity: .25; } }
@keyframes m1lights-flow { to { background-position: -200% 0; } }
@keyframes m1lights-burst { 50% { opacity: .15; } }
@keyframes m1lights-spin { to { transform: rotate(1turn); } }
`;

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

export function mount(el, ctx) {
  const { store, t, tn, P, kb, layout } = ctx;

  const style = document.createElement('style');
  style.textContent = PREVIEW_CSS;
  el.append(style);

  const section = (titleKey, ...children) => h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t(titleKey) }), ...children);

  el.append(h('h2', { text: t('lights.title') }));
  el.append(h('p', { class: 'lead', text: t('lights.lead') }));
  // In "Immagine utente" la 3D mostra i colori veri letti dalla tastiera.
  const previewNotice = h('div', { class: 'notice', text: t('lights.noticePreview') });
  el.append(previewNotice);

  // ---------------------------------------------------------- modalità
  const cards = new Map();
  const grid = h('div', { class: 'lights-grid' });

  function selectMode(m) {
    const led = store.led;
    if (!led) return;
    const patch = { mode: m.id };
    // Neon (3) supporta solo l'arcobaleno (sLedParam).
    if (m.id === 3 && led.colorKind !== 'rainbow') patch.colorKind = 'rainbow';
    if (m.options) {
      const o = led.option ?? 0;
      if (o >= m.options.length || typeof m.options[o] !== 'string') {
        patch.option = m.options.findIndex((x) => typeof x === 'string');
      }
    } else if ((led.option ?? 0) !== 0) patch.option = 0;
    store.setLed(patch);
  }

  for (const m of P.LIGHT_MODES) {
    const disabled = PHASE2.has(m.key);
    const prev = h('div', { class: `lights-prev${disabled ? ' disabled' : ''}` },
      h('i', { class: `pv-${PREVIEW[m.key] ?? 'off'}` }));
    const nameRow = h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
      h('span', { text: t(`lightMode.${m.key}`) }));
    if (disabled) nameRow.append(h('span', { class: 'badge warn', text: t('common.phase2') }));
    const card = h('div', { class: `card${disabled ? '' : ' selectable'}` }, prev, nameRow);
    if (!disabled) card.onclick = () => selectMode(m);
    cards.set(m.id, card);
    grid.append(card);
  }
  el.append(section('lights.modes', grid));

  // ------------------------------------------------- luminosità/velocità
  function sliderField(labelKey, onCommit) {
    const input = h('input', { type: 'range', min: '0', max: '4', step: '1' });
    const value = h('span', { class: 'field-value' });
    const fill = () => input.style.setProperty('--p', `${(Number(input.value) / 4) * 100}%`);
    input.addEventListener('input', () => { value.textContent = input.value; fill(); });
    input.addEventListener('change', () => onCommit(Number(input.value)));
    fill();
    const field = h('div', { class: 'field' },
      h('div', { class: 'field-head' },
        h('span', { class: 'field-label' }, t(labelKey), h('small', { text: '0–4' })),
        value),
      input);
    return { field, input, value, fill };
  }

  const bright = sliderField('lights.brightness', (v) => store.setLed({ bright: v }));
  const speed = sliderField('lights.speed', (v) => store.setLed({ speed: v }));
  el.append(section('lights.adjust', h('div', { class: 'grid-2' }, bright.field, speed.field)));

  // ------------------------------------------------------------- colore
  const rainbowChip = h('button', { class: 'chip', text: t('lights.rainbow') });
  rainbowChip.onclick = () => store.setLed({ colorKind: 'rainbow' });
  const colorInput = h('input', { type: 'color' });
  const customChip = h('button', { class: 'chip', text: t('lights.custom') });
  customChip.onclick = () => store.setLed({
    colorKind: 'custom',
    rgb: colorInput.value || store.led?.rgb || '#22d3ee',
  });
  colorInput.addEventListener('change', () => store.setLed({ colorKind: 'custom', rgb: colorInput.value }));
  const swatches = PRESET_COLORS.map((c) => {
    const b = h('button', {
      class: 'chip', title: c,
      style: `width:26px;height:26px;padding:0;background:${c};border-color:${c}`,
    });
    b.onclick = () => store.setLed({ colorKind: 'custom', rgb: c });
    return { c, b };
  });
  const colorSection = section('lights.color',
    h('div', { class: 'chips' }, rainbowChip, customChip, colorInput, ...swatches.map((s) => s.b)));
  el.append(colorSection);

  // ------------------------------------------------------------ opzioni
  const optionsBox = h('div', { class: 'chips' });
  const optionsSection = section('lights.options', optionsBox);
  el.append(optionsSection);
  let optionsFor = undefined;

  function rebuildOptions(entry) {
    optionsFor = entry?.key;
    optionsBox.textContent = '';
    const valid = (entry?.options ?? [])
      .map((k, i) => (typeof k === 'string' ? { k, i } : null))
      .filter(Boolean);
    optionsSection.style.display = valid.length ? '' : 'none';
    for (const { k, i } of valid) {
      const chip = h('button', { class: 'chip', text: t(`lights.opt.${k}`) });
      chip.dataset.option = String(i);
      chip.onclick = () => store.setLed({ option: i });
      optionsBox.append(chip);
    }
    updateOptionActive();
  }
  function updateOptionActive() {
    const cur = store.led?.option ?? 0;
    for (const chip of optionsBox.children) {
      chip.classList.toggle('active', Number(chip.dataset.option) === cur);
    }
  }

  // --------------------------------------- colori per tasto (immagini utente)
  // Immagine utente = modalità luce 13, option 0..4. I colori sono letti dalla
  // tastiera (store.device.userPics) e modificati in bozza (store.setUserPicColors).
  let pic = store.led?.mode === 13 ? (store.led.option ?? 0) : 0;
  if (pic < 0 || pic > 4) pic = 0;
  let expanded = true;
  let show3d = true;
  let brushOn = false;
  let eyedropper = false;
  let currentColor = '#ffffff';
  let gFrom = '#ff0000';
  let gTo = '#0000ff';
  let gDir = 'h';
  let prevSelection = new Set(store.selection);

  const BASE_COLORS = ['#ffffff', '#ff0000', '#ff8000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff'];

  function syncPreview() {
    kb.setUserPicPreview(expanded && show3d ? pic : null);
  }

  function colorChip(c, onClick) {
    const b = h('button', {
      class: 'chip', title: c,
      style: `width:26px;height:26px;padding:0;background:${c};border-color:${c}`,
    });
    b.onclick = onClick;
    return b;
  }

  function setCurrentColor(c) {
    currentColor = c;
    if (brushColorInput.value !== c) brushColorInput.value = c;
    refreshActive();
  }

  // Selettore immagine 1..5.
  const picChipEls = [];
  const picChips = h('div', { class: 'chips', style: 'margin-bottom:12px' });
  for (let p = 0; p < 5; p++) {
    const chip = h('button', { class: 'chip', text: t(`lights.opt.userPicture${p + 1}`) });
    chip.onclick = () => { pic = p; syncPreview(); updatePerKey(); };
    picChipEls.push(chip);
    picChips.append(chip);
  }

  // Notice: la modalità attiva non mostra l'immagine scelta.
  const useImageBtn = h('button', { class: 'ghost', text: t('lights.useImage') });
  useImageBtn.onclick = () => store.setLed({ mode: 13, option: pic });
  const noticeUse = h('div', { class: 'notice', style: 'align-items:center' },
    h('span', { text: t('lights.noticeUseImage') }), useImageBtn);

  const draftInfo = h('div', { style: 'color:var(--muted);font-size:12.5px;margin:0 0 10px' });
  const notReadMsg = h('div', { class: 'notice', text: t('lights.notRead') });

  // Pennello: color picker + palette dell'immagine + colori base.
  const brushColorInput = h('input', { type: 'color' });
  brushColorInput.value = currentColor;
  brushColorInput.addEventListener('input', () => setCurrentColor(brushColorInput.value));
  const paletteBox = h('div', { class: 'chips' });
  const baseBox = h('div', { class: 'chips' });
  for (const c of BASE_COLORS) baseBox.append(colorChip(c, () => setCurrentColor(c)));

  const paintBtn = h('button', { class: 'ghost', text: t('lights.paintSelection') });
  paintBtn.onclick = () => {
    if (store.selection.size) store.setUserPicColors(pic, [...store.selection], currentColor);
  };

  const brushToggle = h('label', { class: 'toggle' },
    h('input', { type: 'checkbox' }), h('span'), h('em', { text: t('lights.brushActive') }));
  brushToggle.querySelector('input').addEventListener('change', (e) => {
    brushOn = e.target.checked;
    prevSelection = new Set(store.selection);
  });

  const eyedropperBtn = h('button', { class: 'chip', text: t('lights.eyedropper') });
  eyedropperBtn.onclick = () => { eyedropper = !eyedropper; refreshActive(); };

  // Strumenti.
  const fillBtn = h('button', { class: 'chip', text: t('lights.fillAll') });
  fillBtn.onclick = () => store.setUserPicColors(pic, layout.MAGNETIC_KEYS.map((k) => k.index), currentColor);
  const offBtn = h('button', { class: 'chip', text: t('lights.offSelection') });
  offBtn.onclick = () => {
    if (store.selection.size) store.setUserPicColors(pic, [...store.selection], '#000000');
  };

  const gFromInput = h('input', { type: 'color' });
  gFromInput.value = gFrom;
  gFromInput.addEventListener('input', () => { gFrom = gFromInput.value; });
  const gToInput = h('input', { type: 'color' });
  gToInput.value = gTo;
  gToInput.addEventListener('input', () => { gTo = gToInput.value; });
  const dirChips = [['h', t('lights.dirH')], ['v', t('lights.dirV')], ['d', t('lights.dirD')]].map(([d, label]) => {
    const c = h('button', { class: 'chip', text: label });
    c.onclick = () => { gDir = d; refreshActive(); };
    return { d, c };
  });
  const gradientBtn = h('button', { class: 'ghost', text: t('lights.applyGradient') });
  gradientBtn.onclick = () => applyGradient();

  const copyBox = h('div', { class: 'chips' });
  let copyForPic = -1;

  const tools = h('fieldset', { style: 'border:0;padding:0;margin:0;display:grid;gap:14px;min-width:0' },
    h('div', { class: 'field' },
      h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t('lights.brush') })),
      h('div', { class: 'chips', style: 'align-items:center' }, brushColorInput, paletteBox, baseBox)),
    h('div', { class: 'chips', style: 'align-items:center' }, paintBtn, brushToggle, eyedropperBtn),
    h('div', { class: 'field' },
      h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t('lights.tools') })),
      h('div', { class: 'chips' }, fillBtn, offBtn)),
    h('div', { class: 'field' },
      h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t('lights.gradient') })),
      h('div', { class: 'chips', style: 'align-items:center' },
        gFromInput, gToInput, ...dirChips.map((x) => x.c), gradientBtn)),
    h('div', { class: 'field' },
      h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t('lights.copyFrom') })),
      copyBox));

  const picBody = h('div',
    h('p', { class: 'lead', text: t('lights.perKeyLead') }),
    picChips, noticeUse, draftInfo, notReadMsg, tools);

  const show3dInput = h('input', { type: 'checkbox' });
  show3dInput.checked = show3d;
  show3dInput.addEventListener('change', () => { show3d = show3dInput.checked; syncPreview(); });
  const show3dToggle = h('label', { class: 'toggle' },
    show3dInput, h('span'), h('em', { text: t('lights.showOn3d') }));

  const expandBtn = h('button', { class: 'chip' });
  expandBtn.onclick = () => { expanded = !expanded; syncPreview(); updatePerKey(); };

  el.append(h('div', { class: 'section' },
    h('div', { style: 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px' },
      h('h3', { class: 'section-title', style: 'margin:0', text: t('lights.perKeyTitle') }),
      h('span', { style: 'flex:1' }),
      show3dToggle, expandBtn),
    picBody));

  function refreshActive() {
    for (let p = 0; p < 5; p++) picChipEls[p].classList.toggle('active', p === pic);
    for (const b of baseBox.children) b.classList.toggle('active', b.title === currentColor);
    for (const b of paletteBox.children) b.classList.toggle('active', b.title === currentColor);
    for (const { d, c } of dirChips) c.classList.toggle('active', d === gDir);
    eyedropperBtn.classList.toggle('active', eyedropper);
  }

  let paletteSig = null;
  function refreshPalette() {
    const img = store.userPic(pic);
    const uniq = img ? [...new Set(img)].slice(0, 12) : [];
    const sig = uniq.join(',');
    if (sig === paletteSig) return; // niente RICREAZIONI se i colori non sono cambiati
    paletteSig = sig;
    paletteBox.textContent = '';
    for (const c of uniq) paletteBox.append(colorChip(c, () => setCurrentColor(c)));
  }

  function refreshCopy() {
    if (copyForPic === pic) return;
    copyForPic = pic;
    copyBox.textContent = '';
    for (let p = 0; p < 5; p++) {
      if (p === pic) continue;
      const c = h('button', { class: 'chip', text: t(`lights.opt.userPicture${p + 1}`) });
      c.onclick = () => copyFrom(p);
      copyBox.append(c);
    }
  }

  function updatePerKey() {
    const led = store.led;
    const activePic = led && led.mode === 13 ? (led.option ?? 0) : null;
    noticeUse.style.display = activePic === pic ? 'none' : '';
    const n = Object.keys(store.draft.userPics[pic] ?? {}).length;
    draftInfo.textContent = n ? tn('lights.draftKeys', n) : '';
    draftInfo.style.display = n ? '' : 'none';
    const read = !!store.device.userPics[pic];
    notReadMsg.style.display = read ? 'none' : '';
    tools.disabled = !read;
    paintBtn.disabled = !store.selection.size;
    offBtn.disabled = !store.selection.size;
    expandBtn.textContent = expanded ? t('lights.hideTools') : t('lights.showTools');
    picBody.style.display = expanded ? '' : 'none';
    refreshPalette();
    refreshCopy();
    refreshActive();
  }

  function copyFrom(other) {
    const src = store.userPic(other);
    if (!src || !store.device.userPics[pic]) return;
    const idxs = layout.MAGNETIC_KEYS.map((k) => k.index);
    store.transaction(() => {
      store.setUserPicColors(pic, idxs, (i) => src[i] ?? '#000000');
    });
  }

  function applyGradient() {
    if (!store.device.userPics[pic]) return;
    const idxs = store.selection.size ? [...store.selection] : layout.MAGNETIC_KEYS.map((k) => k.index);
    const keys = idxs.map((i) => layout.KEY_BY_INDEX.get(i)).filter(Boolean);
    if (!keys.length) return;
    const cx = (k) => k.x + k.w / 2;
    const cy = (k) => k.y + k.h / 2;
    const minX = Math.min(...keys.map(cx));
    const maxX = Math.max(...keys.map(cx));
    const minY = Math.min(...keys.map(cy));
    const maxY = Math.max(...keys.map(cy));
    const dx = maxX - minX || 1;
    const dy = maxY - minY || 1;
    const rgb = (c) => {
      const v = parseInt(c.slice(1), 16);
      return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
    };
    const [r1, g1, b1] = rgb(gFrom);
    const [r2, g2, b2] = rgb(gTo);
    const hex = (v) => v.toString(16).padStart(2, '0');
    store.setUserPicColors(pic, keys.map((k) => k.index), (i) => {
      const k = layout.KEY_BY_INDEX.get(i);
      let tt;
      if (gDir === 'h') tt = (cx(k) - minX) / dx;
      else if (gDir === 'v') tt = (cy(k) - minY) / dy;
      else tt = ((cx(k) - minX) / dx + (cy(k) - minY) / dy) / 2;
      tt = Math.min(1, Math.max(0, tt));
      return `#${hex(Math.round(r1 + (r2 - r1) * tt))}${hex(Math.round(g1 + (g2 - g1) * tt))}${hex(Math.round(b1 + (b2 - b1) * tt))}`;
    });
  }

  // Pennello attivo / contagocce: reagiscono ai cambi di selezione dalla 3D.
  const offSelectionListener = store.on('selection', () => {
    const sel = store.selection;
    if (eyedropper) {
      eyedropper = false;
      const idx = store.focus ?? [...sel].pop();
      const c = idx != null ? store.userPicColor(pic, idx) : null;
      if (c) setCurrentColor(c);
    } else if (brushOn) {
      const added = [...sel].filter((i) => !prevSelection.has(i));
      if (added.length) store.setUserPicColors(pic, added, currentColor);
    }
    prevSelection = new Set(sel);
    refreshActive();
  });

  syncPreview();

  // --------------------------------------------------------- in arrivo
  const comingRow = (key) => h('div', { style: 'display:flex;justify-content:space-between;gap:10px;padding:3px 0' },
    h('span', { text: t(key) }), h('span', { class: 'badge warn', text: t('common.phase2') }));
  el.append(section('common.phase2',
    comingRow('lights.comingSide'), comingRow('lights.comingMusic')));

  // ------------------------------------------------------------- update
  function update() {
    previewNotice.hidden = store.led?.mode === 13;
    updatePerKey();
    const led = store.led;
    if (!led) return;
    const entry = P.LIGHT_MODES.find((m) => m.id === led.mode);

    for (const [id, card] of cards) card.classList.toggle('selected', id === led.mode);

    if (document.activeElement !== bright.input) bright.input.value = String(led.bright);
    bright.value.textContent = String(led.bright);
    bright.fill();

    const showSpeed = !!entry && entry.key !== 'alwaysOn' && entry.key !== 'off';
    speed.field.style.display = showSpeed ? '' : 'none';
    if (showSpeed) {
      if (document.activeElement !== speed.input) speed.input.value = String(led.speed);
      speed.value.textContent = String(led.speed);
      speed.fill();
    }

    const showColor = !!entry?.color;
    colorSection.style.display = showColor ? '' : 'none';
    if (showColor) {
      rainbowChip.classList.toggle('active', led.colorKind === 'rainbow');
      customChip.classList.toggle('active', led.colorKind !== 'rainbow');
      if (led.colorKind !== 'rainbow' && document.activeElement !== colorInput && led.rgb) {
        colorInput.value = led.rgb;
      }
      for (const { c, b } of swatches) {
        b.classList.toggle('active', led.colorKind === 'custom' && led.rgb?.toLowerCase() === c);
      }
    }

    if (entry?.key !== optionsFor) rebuildOptions(entry);
    else updateOptionActive();
  }

  update();
  return {
    update,
    destroy() {
      offSelectionListener();
      brushOn = false;
      eyedropper = false;
      kb.setUserPicPreview(null);
    },
  };
}
