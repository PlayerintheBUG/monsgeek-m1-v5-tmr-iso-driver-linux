// Pannello "Profili": i 4 profili della tastiera. Il cambio profilo
// (store.switchProfile, 0x04) è un'azione immediata: non passa dalla bozza
// né dal pulsante Applica. Fase 1: esportazione/importazione/copia in arrivo.

import { addStrings } from '../i18n.js';

addStrings('it', {
  profiles: {
    title: 'Profili',
    lead: 'Ogni profilo ha keymap, corse e luci propri, salvati nella tastiera. Il cambio profilo è immediato: non passa da Applica.',
    name: 'Profilo {n}',
    active: 'Attivo',
    summary: 'Riepilogo del profilo attivo',
    rtKeys: 'Tasti con Rapid Trigger',
    travelAvg: 'Corsa media',
    travelMin: 'Corsa minima',
    travelMax: 'Corsa massima',
    lightMode: 'Modalità luce',
    comingExport: 'Esporta profilo su file',
    comingImport: 'Importa profilo da file',
    comingCopy: 'Copia profilo',
  },
});
addStrings('en', {
  profiles: {
    title: 'Profiles',
    lead: 'Each profile has its own keymap, travels and lights, stored in the keyboard. Switching profile is immediate: it does not go through Apply.',
    name: 'Profile {n}',
    active: 'Active',
    summary: 'Active profile summary',
    rtKeys: 'Keys with Rapid Trigger',
    travelAvg: 'Average travel',
    travelMin: 'Min travel',
    travelMax: 'Max travel',
    lightMode: 'Light mode',
    comingExport: 'Export profile to file',
    comingImport: 'Import profile from file',
    comingCopy: 'Copy profile',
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

const fmt = (v) => String(Math.round(v * 1000) / 1000);

export function mount(el, ctx) {
  const { store, t, P, layout } = ctx;

  const section = (titleKey, ...children) => h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t(titleKey) }), ...children);

  el.append(h('h2', { text: t('profiles.title') }));
  el.append(h('p', { class: 'lead', text: t('profiles.lead') }));

  // ------------------------------------------------------------ card
  async function pick(p) {
    if (p === store.profile || store.busy || !store.connected) return;
    if (store.dirtyCount() && !confirm(t('profiles.confirmDiscard'))) return;
    await store.switchProfile(p);
    if (store.profile === p) ctx.toast(t('profiles.switched', { n: p + 1 }), 'good', 2500);
  }

  const cards = [];
  const grid = h('div', { class: 'grid-2' });
  for (let p = 0; p < 4; p++) {
    const badge = h('span', { class: 'badge accent', text: t('profiles.active') });
    const card = h('div', { class: 'card selectable' },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px' },
        h('strong', { text: t('profiles.name', { n: p + 1 }) }), badge));
    card.onclick = () => pick(p);
    cards.push({ card, badge });
    grid.append(card);
  }
  el.append(h('div', { class: 'section' }, grid));

  // ------------------------------------------------- riepilogo attivo
  const dd = {};
  const row = (key) => {
    const d = h('dd');
    dd[key] = d;
    return [h('dt', { text: t(`profiles.${key}`) }), d];
  };
  el.append(section('profiles.summary',
    h('div', { class: 'card' },
      h('dl', { class: 'kv' }, ...row('rtKeys'), ...row('travelAvg'), ...row('travelMin'), ...row('travelMax'), ...row('lightMode')))));

  // -------------------------------------------------------- in arrivo
  const comingRow = (key) => h('div', { style: 'display:flex;justify-content:space-between;gap:10px;padding:3px 0' },
    h('span', { text: t(key) }), h('span', { class: 'badge warn', text: t('common.phase2') }));
  el.append(section('common.phase2',
    comingRow('profiles.comingExport'), comingRow('profiles.comingImport'), comingRow('profiles.comingCopy')));

  // ------------------------------------------------------------- update
  function update() {
    for (let p = 0; p < 4; p++) {
      cards[p].card.classList.toggle('selected', p === store.profile);
      cards[p].badge.style.display = p === store.profile ? '' : 'none';
    }

    let rt = 0;
    const travels = [];
    for (const k of layout.MAGNETIC_KEYS) {
      const mode = store.keyValue(k.index, 'mode');
      if (mode && mode.rt) rt++;
      const tr = store.keyValue(k.index, 'travel');
      if (typeof tr === 'number') travels.push(tr);
    }
    dd.rtKeys.textContent = String(rt);
    if (travels.length) {
      dd.travelAvg.textContent = fmt(travels.reduce((a, b) => a + b, 0) / travels.length);
      dd.travelMin.textContent = fmt(Math.min(...travels));
      dd.travelMax.textContent = fmt(Math.max(...travels));
    } else {
      dd.travelAvg.textContent = dd.travelMin.textContent = dd.travelMax.textContent = t('common.unknown');
    }

    const entry = P.LIGHT_MODES.find((m) => m.id === store.led?.mode);
    dd.lightMode.textContent = t(`lightMode.${entry ? entry.key : 'unknown'}`);
  }

  update();
  return { update, destroy() {} };
}
