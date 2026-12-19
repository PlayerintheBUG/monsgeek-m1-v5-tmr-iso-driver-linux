// Pannello "Tasti": funzione (keymap) dei tasti selezionati.
// Il keymap del profilo attivo è letto dalla tastiera (0x8A, layer 0) e
// riletto dopo "Applica". Si assegnano tasti normali; multimedia, mouse,
// macro, layer Fn e combinazioni sono fase 2 (lette e descritte, ma
// assegnabili solo più avanti). Il tasto Fn non è rimappabile (nessun codice HID di fabbrica).
//
// Passo di annulla: store.setKeymap accetta UN hid per chiamata e ogni tasto
// ha il proprio hid di fabbrica → "Ripristina funzione di fabbrica" fa una
// chiamata per tasto (un passo di annulla per tasto): inevitabile con l'API
// pubblica.

import { addStrings } from '../i18n.js';
import { KEY_GROUPS, HID_BY_CODE, hidName as baseHidName, entryLabel } from '../keycodes.js';

addStrings('it', {
  keys: {
    title: 'Tasti',
    notice: 'Impossibile leggere il keymap dalla tastiera: qui vedi quello di fabbrica più le modifiche fatte in questa scheda. Dopo “Applica” verifica premendo i tasti.',
    current: 'Funzione',
    factory: 'Di fabbrica',
    assign: 'Assegna funzione',
    search: 'Cerca per nome…',
    pressKey: 'Premi un tasto',
    listening: 'In attesa di un tasto… Esc annulla',
    unsupported: 'Codice “{code}” non supportato in fase 1.',
    resetFactory: 'Ripristina funzione di fabbrica',
    fnWarn: 'Il tasto Fn non è rimappabile: è escluso dall’assegnazione.',
    comingSoon: 'Funzioni non ancora disponibili',
    soonMedia: 'Multimedia',
    soonMouse: 'Mouse',
    soonMacro: 'Macro',
    soonFnLayer: 'Livello Fn',
    soonCombos: 'Combinazioni',
    group: {
      letters: 'Lettere', digits: 'Cifre', function: 'Funzione', modifiers: 'Modificatori',
      editing: 'Modifica', navigation: 'Navigazione', symbols: 'Simboli', system: 'Sistema',
      numpad: 'Tastierino numerico',
    },
  },
});
addStrings('en', {
  keys: {
    title: 'Keys',
    notice: 'Could not read the keymap from the keyboard: here you see the factory one plus the changes made in this tab. After “Apply” verify by pressing the keys.',
    current: 'Current',
    factory: 'Factory',
    assign: 'Assign function',
    search: 'Search by name…',
    pressKey: 'Press a key',
    listening: 'Waiting for a key… Esc cancels',
    unsupported: 'Code “{code}” not supported in phase 1.',
    resetFactory: 'Reset to factory function',
    fnWarn: 'The Fn key cannot be remapped: it is excluded from the assignment.',
    comingSoon: 'Functions not available yet',
    soonMedia: 'Media',
    soonMouse: 'Mouse',
    soonMacro: 'Macro',
    soonFnLayer: 'Fn layer',
    soonCombos: 'Combos',
    group: {
      letters: 'Letters', digits: 'Digits', function: 'Function', modifiers: 'Modifiers',
      editing: 'Editing', navigation: 'Navigation', symbols: 'Symbols', system: 'System',
      numpad: 'Numpad',
    },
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

export function mount(el, ctx) {
  const { store, t, toast, layout } = ctx;

  const section = (titleKey, ...children) => h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t(titleKey) }), ...children);

  el.append(h('h2', { text: t('keys.title') }));
  const noticeEl = h('div', { class: 'notice', text: t('keys.notice') });
  el.append(noticeEl);

  const emptyEl = h('div', { class: 'empty', text: t('sel.none') });
  el.append(emptyEl);

  const bodyEl = h('div', { style: 'display:none' });
  el.append(bodyEl);

  // ------------------------------------------- funzione attuale / di fabbrica
  const listEl = h('div', { style: 'max-height:220px;overflow:auto' });
  const fnWarn = h('div', { class: 'notice', style: 'display:none;margin-top:10px', text: t('keys.fnWarn') });
  bodyEl.append(section('keys.current', h('div', { class: 'card' }, listEl), fnWarn));

  const hidName = (hid) => (hid == null ? t('common.unknown') : baseHidName(hid));
  function renderList() {
    listEl.replaceChildren(...[...store.selection].map((i) => {
      const k = layout.KEY_BY_INDEX.get(i);
      return h('div', { style: 'display:flex;gap:12px;padding:5px 0;border-bottom:1px solid var(--line);flex-wrap:wrap' },
        h('strong', { style: 'min-width:80px', text: k.label || k.code }),
        h('span', { style: 'color:var(--muted)', text: `${t('keys.current')}: ${entryLabel(store.keymapEntry(i), t)}` }),
        h('span', { style: 'color:var(--dim)', text: `${t('keys.factory')}: ${hidName(k.hid)}` }));
    }));
  }

  // ------------------------------------------------------------- selettore
  const searchEl = h('input', { type: 'text', placeholder: t('keys.search'), style: 'width:100%' });
  const pressBtn = h('button', { class: 'ghost', text: t('keys.pressKey') });
  const resetBtn = h('button', { class: 'ghost', text: t('keys.resetFactory') });
  const groupsEl = h('div');
  const chipEls = [];

  for (const g of KEY_GROUPS) {
    groupsEl.append(h('div', {
      style: 'color:var(--muted);font-size:12px;font-weight:600;margin:12px 0 6px',
      text: t(`keys.group.${g.id}`),
    }));
    const box = h('div', { class: 'chips', style: 'margin-bottom:4px' });
    for (const k of g.keys) {
      const b = h('button', { class: 'chip', text: k.name });
      b.dataset.name = k.name.toLowerCase();
      b.onclick = () => assign(k.hid);
      chipEls.push(b);
      box.append(b);
    }
    groupsEl.append(box);
  }

  // Il filtro agisce solo sui chip (nessun innerHTML totale: l'input ha focus).
  searchEl.addEventListener('input', () => {
    const q = searchEl.value.trim().toLowerCase();
    const children = [...groupsEl.children];
    for (let i = 0; i < children.length; i += 2) {
      const title = children[i];
      const box = children[i + 1];
      let visible = 0;
      for (const b of box.children) {
        const show = !q || b.dataset.name.includes(q);
        b.style.display = show ? '' : 'none';
        if (show) visible++;
      }
      title.style.display = visible ? '' : 'none';
      box.style.display = visible ? '' : 'none';
    }
  });

  bodyEl.append(section('keys.assign',
    h('div', { class: 'card', style: 'display:grid;gap:10px' },
      searchEl,
      h('div', { class: 'chips' }, pressBtn),
      groupsEl,
      h('div', {}, resetBtn))));

  // ------------------------------------------------------------ in arrivo
  bodyEl.append(h('div', { class: 'section' },
    h('h3', { class: 'section-title' },
      h('span', { text: t('keys.comingSoon') }), ' ',
      h('span', { class: 'badge warn', text: t('common.phase2') })),
    h('div', { class: 'chips' },
      ...['keys.soonMedia', 'keys.soonMouse', 'keys.soonMacro', 'keys.soonFnLayer', 'keys.soonCombos']
        .map((k) => h('button', { class: 'chip', text: t(k), disabled: '' })))));

  // ------------------------------------------------------- assegnazione
  // Fn (e in generale i tasti senza hid di fabbrica) non sono rimappabili.
  function targets() {
    return [...store.selection].filter((i) => {
      const k = layout.KEY_BY_INDEX.get(i);
      return k && k.code !== 'Fn' && k.hid != null;
    });
  }
  function assign(hid) {
    const tgs = targets();
    if (!tgs.length) return;
    store.setKeymap(tgs, hid);
  }
  resetBtn.onclick = () => {
    // Un solo passo di annulla per tutto il ripristino.
    store.transaction(() => {
      for (const i of targets()) {
        const k = layout.KEY_BY_INDEX.get(i);
        if (k.hid != null) store.setKeymap([i], k.hid);
      }
    });
  };

  // --------------------------------------------------- "premi un tasto"
  let listening = false;
  function onKeyCapture(e) {
    if (!listening) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      stopListening();
      return;
    }
    const hid = HID_BY_CODE[e.code];
    e.preventDefault();
    e.stopPropagation();
    if (hid == null) { toast(t('keys.unsupported', { code: e.code })); return; }
    stopListening();
    assign(hid);
  }
  function startListening() {
    if (listening) return;
    listening = true;
    pressBtn.textContent = t('keys.listening');
    // Fase di cattura: mentre si ascolta, i tasti non raggiungono la pagina
    // (né le scorciatoie globali di main.js).
    window.addEventListener('keydown', onKeyCapture, true);
  }
  function stopListening() {
    if (!listening) return;
    listening = false;
    window.removeEventListener('keydown', onKeyCapture, true);
    pressBtn.textContent = t('keys.pressKey');
  }
  pressBtn.onclick = startListening;

  // ---------------------------------------------------------------- update
  function update() {
    noticeEl.style.display = store.keymapRead ? 'none' : '';
    const sel = [...store.selection];
    emptyEl.style.display = sel.length ? 'none' : '';
    bodyEl.style.display = sel.length ? '' : 'none';
    if (!sel.length) return;

    renderList();

    const hasFn = sel.some((i) => {
      const k = layout.KEY_BY_INDEX.get(i);
      return k && (k.code === 'Fn' || k.hid == null);
    });
    fnWarn.style.display = hasFn ? '' : 'none';

    const noTargets = targets().length === 0;
    pressBtn.disabled = noTargets;
    resetBtn.disabled = noTargets;
    for (const b of chipEls) b.disabled = noTargets;
  }

  update();
  return { update, destroy() { stopListening(); } };
}
