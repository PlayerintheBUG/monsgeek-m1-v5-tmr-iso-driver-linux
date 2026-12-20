// Pannello "Profili": i 4 profili della tastiera. Il cambio profilo
// (store.switchProfile, 0x04) è un'azione immediata: non passa dalla bozza
// né dal pulsante Applica. Esporta/importa/copia passano dalla bozza.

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
    file: 'File e copia',
    fileLead: 'Il file contiene corse, modalità, luci, keymap (con gli step DKS/Mod-Tap) e le macro usate dal profilo attivo. Livello Fn e immagini utente valgono per tutti i profili e non sono inclusi.',
    exportBtn: 'Esporta su file',
    importBtn: 'Importa da file…',
    copyTo: 'Copia nel profilo…',
    exported: 'Profilo esportato: {name}',
    imported: 'Importato in bozza: {keys} valori dei tasti, {keymap} voci di keymap, {macros} macro. Premi Applica per scriverlo.',
    importNothing: 'Il file è uguale al profilo attivo: nessuna modifica.',
    importError: 'Importazione non riuscita: {err}',
    copied: 'Profilo {from} copiato in bozza sul profilo {to}: premi Applica per scriverlo.',
    copyConfirm: 'Passare al profilo {to} e caricarvi in bozza il profilo {from}? Le modifiche non applicate andranno perse.',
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
    file: 'File and copy',
    fileLead: 'The file contains travels, modes, lights, keymap (with DKS/Mod-Tap steps) and the macros used by the active profile. The Fn layer and user pictures apply to all profiles and are not included.',
    exportBtn: 'Export to file',
    importBtn: 'Import from file…',
    copyTo: 'Copy to profile…',
    exported: 'Profile exported: {name}',
    imported: 'Imported into the draft: {keys} key values, {keymap} keymap entries, {macros} macros. Press Apply to write it.',
    importNothing: 'The file matches the active profile: no changes.',
    importError: 'Import failed: {err}',
    copied: 'Profile {from} copied into the draft of profile {to}: press Apply to write it.',
    copyConfirm: 'Switch to profile {to} and load profile {from} into its draft? Unapplied changes will be lost.',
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

  // ------------------------------------------------- esporta/importa/copia
  const exportBtn = h('button', { class: 'ghost', text: t('profiles.exportBtn') });
  const importBtn = h('button', { class: 'ghost', text: t('profiles.importBtn') });
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none' });
  const copySel = h('select', {}, h('option', { value: '', text: t('profiles.copyTo') }),
    ...[0, 1, 2, 3].map((p) => h('option', { value: String(p), text: t('profiles.name', { n: p + 1 }) })));
  el.append(section('profiles.file',
    h('div', { class: 'card', style: 'display:grid;gap:10px' },
      h('div', { style: 'color:var(--muted);font-size:12.5px', text: t('profiles.fileLead') }),
      h('div', { class: 'chips' }, exportBtn, importBtn, copySel, fileInput))));

  exportBtn.onclick = () => {
    const data = store.exportProfile();
    const stamp = data.exportedAt.slice(0, 16).replace(/[:T]/g, '-');
    const name = `m1-profilo${store.profile + 1}-${stamp}.json`;
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    ctx.toast(t('profiles.exported', { name }), 'good', 3500);
  };
  importBtn.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const f = fileInput.files?.[0];
    fileInput.value = '';
    if (!f) return;
    try {
      const counts = store.importProfile(JSON.parse(await f.text()));
      if (!counts.keys && !counts.keymap && !counts.macros && !store.dirtyCount()) ctx.toast(t('profiles.importNothing'), '', 3500);
      else ctx.toast(t('profiles.imported', counts), 'good', 6000);
    } catch (e) {
      ctx.toast(t('profiles.importError', { err: e.message }), 'bad', 6000);
    }
  };
  copySel.onchange = async () => {
    const to = Number(copySel.value);
    copySel.value = '';
    if (!Number.isInteger(to) || to === store.profile || store.busy || !store.connected) return;
    const from = store.profile;
    if (!confirm(t('profiles.copyConfirm', { from: from + 1, to: to + 1 }))) return;
    const data = store.exportProfile();
    await store.switchProfile(to);
    if (store.profile !== to) return;
    try {
      store.importProfile({ ...data, profile: to });
      ctx.toast(t('profiles.copied', { from: from + 1, to: to + 1 }), 'good', 6000);
    } catch (e) {
      ctx.toast(t('profiles.importError', { err: e.message }), 'bad', 6000);
    }
  };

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
