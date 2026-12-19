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
    comingPerKey: 'Colori per singolo tasto',
    comingSide: 'Luci laterali',
    comingMusic: 'Sincronia musica e colore dello schermo',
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
    comingPerKey: 'Per-key colors',
    comingSide: 'Side lighting',
    comingMusic: 'Music sync and screen color',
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
  const { store, t, P } = ctx;

  const style = document.createElement('style');
  style.textContent = PREVIEW_CSS;
  el.append(style);

  const section = (titleKey, ...children) => h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t(titleKey) }), ...children);

  el.append(h('h2', { text: t('lights.title') }));
  el.append(h('p', { class: 'lead', text: t('lights.lead') }));
  el.append(h('div', { class: 'notice', text: t('lights.noticePreview') }));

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

  // --------------------------------------------------------- in arrivo
  const comingRow = (key) => h('div', { style: 'display:flex;justify-content:space-between;gap:10px;padding:3px 0' },
    h('span', { text: t(key) }), h('span', { class: 'badge warn', text: t('common.phase2') }));
  el.append(section('common.phase2',
    comingRow('lights.comingPerKey'), comingRow('lights.comingSide'), comingRow('lights.comingMusic')));

  // ------------------------------------------------------------- update
  function update() {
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
  return { update, destroy() {} };
}
