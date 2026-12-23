// Avvio dell'app: collega API, store, tastiera 3D, ispettore e pannelli.

import { Api } from './api.js';
import { Store } from './store.js';
import { ControllerStore } from './controller-store.js';
import { padMap } from './pad.js';
import { Keyboard3D } from './keyboard3d.js';
import { KeycapStore } from './keycaps.js';
import { Inspector } from './inspector.js';
import { t, tn, getLang, setLang, onLangChange, translateDom, addStrings } from './i18n.js';
import * as P from './protocol.js';
import * as layout from './layout.js';
import { renderLegend } from './legend.js';

const $ = (sel) => document.querySelector(sel);
const TAB_KEY = 'm1ui.tab';
const VIEW_KEY = 'm1ui.view';

const api = new Api();
const store = new Store(api);
const kb = new Keyboard3D($('#kb'), store);
// Controller: la tastiera come controller Xbox virtuale (stato nel driver).
const controller = new ControllerStore(api);
controller.on('change', () => kb.setPadMap(padMap(controller.profile)));
kb.setPadMap(padMap(controller.profile));
// Keycap: anteprima grafica locale (nessuna scrittura sulla tastiera).
const keycaps = new KeycapStore();
keycaps.on('change', () => kb.setKeycaps?.(keycaps.design, keycaps.images));
keycaps.load().catch((e) => console.warn('keycaps: caricamento non riuscito', e));
new Inspector($('#inspector'), store);
window.m1 = { api, store, kb, P, keycaps, controller }; // utile per il debug dalla console

// ------------------------------------------------------------- notifiche
export function toast(msg, kind = '', ms = 4200) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}
store.on('error', (msg) => toast(msg, 'bad'));

// ----------------------------------------------------------------- stato
function renderStatus() {
  const el = $('#status');
  const label = el.querySelector('.label');
  el.className = 'status';
  let empty = '';
  if (!store.driverOnline) { el.classList.add('bad'); label.textContent = t('status.driverOffline'); empty = t('status.driverOffline'); }
  else if (!store.connected) { el.classList.add('busy'); label.textContent = t('status.searching'); empty = t('status.searching'); }
  else if (store.loading) { el.classList.add('busy'); label.textContent = t('status.loading'); }
  else if (store.busy) { el.classList.add('busy'); label.textContent = t('status.applying'); }
  else {
    el.classList.add('ok');
    const fw = store.info ? `V${(store.info.fw >> 8).toString(16)}${(store.info.fw & 0xff).toString(16).padStart(2, '0')}` : '';
    label.textContent = `${t('status.connected')} · ${fw}`;
  }
  $('#stageEmpty').textContent = empty;
  $('#stageEmpty').classList.toggle('show', !!empty);
  renderDraft();
  renderProfilesMini();
}
store.on('status', renderStatus);

// ----------------------------------------------------------------- bozza
function renderDraft() {
  const n = store.dirtyCount();
  const c = $('#draftCount');
  c.textContent = n ? tn('draft', n) : t('draft.none');
  c.classList.toggle('dirty', n > 0);
  const ready = store.connected && !store.busy && !store.loading;
  $('#applyBtn').disabled = !n || !ready;
  $('#discardBtn').disabled = !n || store.busy;
  $('#undoBtn').disabled = !store.undoStack.length || store.busy;
  $('#redoBtn').disabled = !store.redoStack.length || store.busy;
}
store.on('change', renderDraft);

async function apply() {
  const res = await store.apply();
  if (!res) return;
  if (res.error) toast(res.blocked ? t('draft.blocked', { err: res.error }) : t('draft.failed', { err: res.error }), 'bad', 7000);
  else if (res.mismatches.length) toast(t('draft.mismatch', { n: res.mismatches.length }), 'warn', 7000);
  else if (res.keymapUnverified) toast(t('draft.appliedKeymap'), 'good', 6000);
  else toast(t('draft.applied', { n: res.written }), 'good');
}
$('#applyBtn').onclick = apply;
$('#discardBtn').onclick = () => store.discard();
$('#undoBtn').onclick = () => store.undo();
$('#redoBtn').onclick = () => store.redo();

// --------------------------------------------------------------- profili
function renderProfilesMini() {
  const el = $('#profilesMini');
  el.innerHTML = '';
  for (let p = 0; p < 4; p++) {
    const b = document.createElement('button');
    b.textContent = `P${p + 1}`;
    b.title = t('profiles.switchTo', { n: p + 1 });
    b.className = p === store.profile ? 'active' : '';
    b.disabled = !store.connected || store.busy || store.loading;
    b.onclick = () => switchProfile(p);
    el.appendChild(b);
  }
}
async function switchProfile(p) {
  if (p === store.profile) return;
  if (store.dirtyCount() && !confirm(t('profiles.confirmDiscard'))) return;
  await store.switchProfile(p);
  toast(t('profiles.switched', { n: store.profile + 1 }), 'good', 2500);
}
addStrings('it', { profiles: { switchTo: 'Passa al profilo {n}', confirmDiscard: 'Cambiando profilo le modifiche in bozza vanno perse. Continuare?', switched: 'Profilo {n} attivo' } });
addStrings('en', { profiles: { switchTo: 'Switch to profile {n}', confirmDiscard: 'Switching profile discards the pending changes. Continue?', switched: 'Profile {n} active' } });

// ------------------------------------------------------------ selezione
function renderSelection() {
  const n = store.selection.size;
  $('#selCount').textContent = n ? tn('sel', n) : t('sel.none');
  $('#selClear').style.display = n ? '' : 'none';
}
store.on('selection', renderSelection);
$('#selAll').onclick = () => store.selectAll();
$('#selClear').onclick = () => store.clearSelection();

// ------------------------------------------------------------------ vista
function setView(v, { persist = true } = {}) {
  kb.setOverlay(v);
  if (persist) localStorage.setItem(VIEW_KEY, v);
  for (const b of document.querySelectorAll('#viewSeg button')) b.classList.toggle('active', b.dataset.view === v);
  updateLegend();
}
function getView() { return kb.overlay; }

// Legenda dei colori della vista attiva (si aggiorna con vista, luci, lingua).
function updateLegend() {
  renderLegend($('#stageLegend'), kb.overlay, {
    led: store.led,
    ledPreview: kb.ledPreview,
    userPicPreview: kb.userPicPreview ?? null,
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
  });
}
kb.onViewChange = updateLegend;
onLangChange(updateLegend);
for (const b of document.querySelectorAll('#viewSeg button')) b.onclick = () => setView(b.dataset.view);
$('#resetView').onclick = () => kb.resetView();
$('#ledPreview').onchange = (e) => kb.setLedPreview(e.target.checked);

// Colore d'accento = colore dei LED (o ciano di default per arcobaleno/spento).
function renderAccent() {
  const led = store.led;
  let c = '#22d3ee';
  const lm = led && P.LIGHT_MODES.find((m) => m.id === led.mode);
  if (lm?.color && led.colorKind !== 'rainbow' && led.rgb) c = led.rgb;
  if (led?.mode === 13) {
    // immagine utente: accento = colore più luminoso dell'immagine attiva
    const pic = store.userPic(led.option ?? 0) ?? [];
    let best = 0;
    for (const x of pic) {
      const v = [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16));
      const lumX = Math.max(...v);
      if (lumX > best) { best = lumX; c = x; }
    }
  }
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // colori troppo scuri non leggibili come accento: ciano di default
  if (Math.max(r, g, b) < 110) c = '#22d3ee';
  document.documentElement.style.setProperty('--accent', c);
  document.documentElement.style.setProperty('--accent-ink', lum > 150 ? '#06121a' : '#ffffff');
}
store.on('change', () => { renderAccent(); kb.setAccent(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()); updateLegend(); });

// --------------------------------------------------------------- pannelli
const ctx = { store, api, kb, t, tn, addStrings, onLangChange, toast, P, layout, keycaps, controller, setView, getView };
let current = null;
let currentTab = null;

async function showTab(tab) {
  currentTab = tab;
  localStorage.setItem(TAB_KEY, tab);
  for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  const el = $('#panel');
  current?.destroy?.();
  current = null;
  el.innerHTML = '';
  try {
    const mod = await import(`./panels/${tab}.js`);
    if (currentTab !== tab) return;
    current = mod.mount(el, ctx) ?? null;
  } catch (e) {
    console.error(e);
    el.innerHTML = `<div class="empty">${t('panel.missing')}<br><small>${String(e.message)}</small></div>`;
  }
}
addStrings('it', { panel: { missing: 'Sezione non disponibile.' } });
addStrings('en', { panel: { missing: 'Section not available.' } });
for (const b of document.querySelectorAll('#tabs button')) b.onclick = () => showTab(b.dataset.tab);

const rerender = () => current?.update?.();
store.on('change', rerender);
store.on('selection', rerender);
store.on('status', rerender);

// ------------------------------------------------------------------ lingua
function renderLang() {
  document.documentElement.lang = getLang();
  $('#langBtn').textContent = getLang().toUpperCase();
  translateDom();
  renderStatus();
  renderSelection();
  current?.update?.();
  kb.refreshStatic();
}
$('#langBtn').onclick = () => setLang(getLang() === 'it' ? 'en' : 'it');
onLangChange(() => { renderLang(); showTab(currentTab); });

// ------------------------------------------------------------- scorciatoie
window.addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); store.undo(); }
  else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); store.redo(); }
  else if (mod && e.key === 'Enter') { e.preventDefault(); if (!$('#applyBtn').disabled) apply(); }
  else if (mod && e.key.toLowerCase() === 'a' && document.activeElement === document.body) { e.preventDefault(); store.selectAll(); }
  else if (e.key === 'Escape') store.clearSelection();
});
window.addEventListener('beforeunload', (e) => {
  if (store.dirtyCount()) { e.preventDefault(); e.returnValue = ''; }
});

// ------------------------------------------------------------------ avvio
renderLang();
setView(localStorage.getItem(VIEW_KEY) || 'led');
showTab(localStorage.getItem(TAB_KEY) || 'performance');
renderAccent();
