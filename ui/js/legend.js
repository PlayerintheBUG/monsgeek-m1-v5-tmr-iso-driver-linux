// Legenda dei colori accanto al modello 3D: spiega cosa vuol dire il colore
// dei tasti nella vista attiva (LED, attivazione, modalità, Rapid Trigger).

import { t, addStrings } from './i18n.js';
import { LIGHT_MODES } from './protocol.js';
import { MODE_COLORS, RT_COLORS, travelColor } from './keyboard3d.js';
import { PAD_COLORS } from './pad.js';

addStrings('it', {
  legend: {
    led: 'Colore = LED del tasto',
    ledEffect: 'Effetto «{name}» (anteprima simulata)',
    ledPic: 'Immagine utente {n}: colori reali per tasto',
    ledOff: 'Anteprima LED spenta',
    travel: 'Colore = punto di attivazione',
    short: 'sensibile', long: 'profondo',
    mode: 'Colore = modalità del tasto',
    rt: 'Colore = Rapid Trigger',
    rtOn: 'Attivo (numero = sensibilità in mm)',
    rtOff: 'Spento',
    pad: 'Colore = controllo assegnato',
    padKind: { stick: 'Stick', button: 'Pulsanti', trigger: 'Trigger', dpad: 'Croce', mouse: 'Mouse' },
    selected: 'Selezionato', focus: 'Tasto attivo', dirty: 'Modifica non applicata',
  },
});
addStrings('en', {
  legend: {
    led: 'Color = key LED',
    ledEffect: '“{name}” effect (simulated preview)',
    ledPic: 'User picture {n}: real per-key colors',
    ledOff: 'LED preview off',
    travel: 'Color = actuation point',
    short: 'sensitive', long: 'deep',
    mode: 'Color = key mode',
    rt: 'Color = Rapid Trigger',
    rtOn: 'On (number = sensitivity in mm)',
    rtOff: 'Off',
    pad: 'Color = assigned control',
    padKind: { stick: 'Stick', button: 'Buttons', trigger: 'Triggers', dpad: 'D-pad', mouse: 'Mouse' },
    selected: 'Selected', focus: 'Active key', dirty: 'Change not applied',
  },
});

function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function swatch(color, label, kind = '') {
  const row = h('div', 'lg-row');
  const sw = h('span', `lg-sw ${kind}`);
  sw.style.setProperty('--c', color);
  row.append(sw, h('span', '', label));
  return row;
}

/**
 * Ridisegna la legenda in `el` per la vista `view`.
 * opts: { led, ledPreview, userPicPreview, accent }
 */
export function renderLegend(el, view, opts = {}) {
  const rows = [];
  if (view === 'travel') {
    rows.push(h('div', 'lg-title', t('legend.travel')));
    const stops = [0.1, 0.9, 1.7, 2.5, 3.3].map((mm, i, a) => `${travelColor(mm)} ${(i / (a.length - 1)) * 100}%`);
    const bar = h('div', 'lg-bar');
    bar.style.background = `linear-gradient(90deg, ${stops.join(', ')})`;
    const scale = h('div', 'lg-scale');
    scale.append(h('span', '', `0.1 mm · ${t('legend.short')}`), bar, h('span', '', `3.3 mm · ${t('legend.long')}`));
    rows.push(scale);
  } else if (view === 'mode') {
    rows.push(h('div', 'lg-title', t('legend.mode')));
    for (const m of ['normal', 'dks', 'mt', 'tgl_hold', 'tgl_dots', 'snap']) rows.push(swatch(MODE_COLORS[m], t(`mode.${m}`)));
  } else if (view === 'rt') {
    rows.push(h('div', 'lg-title', t('legend.rt')));
    rows.push(swatch(RT_COLORS.on, t('legend.rtOn')), swatch(RT_COLORS.off, t('legend.rtOff')));
  } else if (view === 'pad') {
    rows.push(h('div', 'lg-title', t('legend.pad')));
    for (const kind of ['stick', 'button', 'trigger', 'dpad', 'mouse']) {
      rows.push(swatch(PAD_COLORS[kind], t(`legend.padKind.${kind}`)));
    }
  } else {
    rows.push(h('div', 'lg-title', t('legend.led')));
    const led = opts.led;
    const pic = opts.userPicPreview ?? (led?.mode === 13 ? (led.option ?? 0) : null);
    let text;
    if (!opts.ledPreview) text = t('legend.ledOff');
    else if (pic !== null) text = t('legend.ledPic', { n: pic + 1 });
    else {
      const key = LIGHT_MODES.find((m) => m.id === led?.mode)?.key;
      text = t('legend.ledEffect', { name: key ? t(`lightMode.${key}`) : '—' });
    }
    rows.push(h('div', 'lg-row', text));
  }
  // marcatori comuni a tutte le viste
  const marks = h('div', 'lg-marks');
  marks.append(
    swatch(opts.accent || '#22d3ee', t('legend.selected'), 'outline'),
    swatch('#ffffff', t('legend.focus'), 'outline'),
    swatch('#fbbf24', t('legend.dirty'), 'dot'),
  );
  rows.push(marks);
  el.replaceChildren(...rows);
}
