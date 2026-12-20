// Pannello "Tasti": funzione (keymap) dei tasti selezionati.
// Il keymap del profilo attivo è letto dalla tastiera (0x8A, 4 layer) e
// riletto dopo "Applica". Si può assegnare:
//   - sul livello normale (layer 0), sul livello Fn (0x10, globale, Windows o
//     Mac) o sugli step di DKS (layer 1–3) / Mod-Tap (layer 1);
//   - un tasto, una funzione multimediale/mouse/sistema, una combinazione di
//     fino a 3 tasti, una macro (modo: ripeti, avvia/ferma, finché premuto) o
//     "disattivato".
// Il tasto Fn non è rimappabile (nessun codice HID di fabbrica).

import { addStrings } from '../i18n.js';
import { KEY_GROUPS, HID_BY_CODE, hidName as baseHidName, entryLabel } from '../keycodes.js';

addStrings('it', {
  keys: {
    title: 'Tasti',
    notice: 'Impossibile leggere il keymap dalla tastiera: qui vedi quello di fabbrica più le modifiche fatte in questa scheda. Dopo “Applica” verifica premendo i tasti.',
    current: 'Funzione',
    factory: 'Di fabbrica',
    target: 'Dove assegnare',
    targetBase: 'Funzione normale',
    targetFn: 'Con Fn',
    targetStep: 'Step {n}',
    targetMt: 'Mod-Tap: azione {n}',
    stepHint: 'DKS: ogni step ha il suo tasto (lo step 1 è la funzione normale). Mod-Tap: un’azione al tocco e una tenendo premuto.',
    fnHint: 'Il livello Fn vale per tutti i profili. Si modifica quello del sistema scelto in Impostazioni (Windows o Mac).',
    fnSys: { 0: 'Windows', 1: 'Mac' },
    lineFn: 'con Fn',
    lineStep: 'step {n}',
    assign: 'Assegna funzione',
    cat: { keyboard: 'Tastiera', media: 'Multimedia', mouse: 'Mouse', system: 'Sistema', combo: 'Combinazione', macro: 'Macro' },
    search: 'Cerca per nome…',
    pressKey: 'Premi un tasto',
    listening: 'In attesa di un tasto… Esc annulla',
    unsupported: 'Codice “{code}” non supportato.',
    resetFactory: 'Ripristina funzione di fabbrica',
    disable: 'Disattiva tasto',
    fnWarn: 'Il tasto Fn non è rimappabile: è escluso dall’assegnazione.',
    combo: {
      hint: 'Fino a tre tasti premuti insieme (es. Ctrl + Shift + Esc).',
      key: 'Tasto {n}',
      none: '—',
      record: 'Registra combinazione',
      recording: 'Premi la combinazione e rilascia… Esc annulla',
      apply: 'Assegna combinazione',
    },
    macro: {
      pick: 'Macro',
      mode: 'Modo',
      apply: 'Assegna macro',
      empty: 'vuota',
      events: '{n} eventi',
      hint: 'Le macro si creano e modificano nella scheda Macro.',
    },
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
    target: 'Where to assign',
    targetBase: 'Normal function',
    targetFn: 'With Fn',
    targetStep: 'Step {n}',
    targetMt: 'Mod-Tap: action {n}',
    stepHint: 'DKS: each step has its own key (step 1 is the normal function). Mod-Tap: one action on tap and one while held.',
    fnHint: 'The Fn layer applies to all profiles. The one of the system chosen in Settings (Windows or Mac) is edited.',
    fnSys: { 0: 'Windows', 1: 'Mac' },
    lineFn: 'with Fn',
    lineStep: 'step {n}',
    assign: 'Assign function',
    cat: { keyboard: 'Keyboard', media: 'Media', mouse: 'Mouse', system: 'System', combo: 'Combo', macro: 'Macro' },
    search: 'Search by name…',
    pressKey: 'Press a key',
    listening: 'Waiting for a key… Esc cancels',
    unsupported: 'Code “{code}” not supported.',
    resetFactory: 'Reset to factory function',
    disable: 'Disable key',
    fnWarn: 'The Fn key cannot be remapped: it is excluded from the assignment.',
    combo: {
      hint: 'Up to three keys pressed together (e.g. Ctrl + Shift + Esc).',
      key: 'Key {n}',
      none: '—',
      record: 'Record combo',
      recording: 'Press the combo and release… Esc cancels',
      apply: 'Assign combo',
    },
    macro: {
      pick: 'Macro',
      mode: 'Mode',
      apply: 'Assign macro',
      empty: 'empty',
      events: '{n} events',
      hint: 'Macros are created and edited in the Macro tab.',
    },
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
    else if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Numero di azioni per modalità (layer del keymap usati): come la webapp ufficiale. */
const SLOTS = { dks: 4, mt: 2, tgl_hold: 1, tgl_dots: 1 };

export function mount(el, ctx) {
  const { store, t, toast, layout, P } = ctx;

  const section = (titleKey, ...children) => h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t(titleKey) }), ...children);
  const label = (text) => h('div', { style: 'color:var(--muted);font-size:12px;font-weight:600;margin:12px 0 6px', text });

  el.append(h('h2', { text: t('keys.title') }));
  const noticeEl = h('div', { class: 'notice', text: t('keys.notice') });
  el.append(noticeEl);

  const emptyEl = h('div', { class: 'empty', text: t('sel.none') });
  el.append(emptyEl);

  const bodyEl = h('div', { style: 'display:none' });
  el.append(bodyEl);

  // Dove assegnare: { kind: 'layer', layer } | { kind: 'fn' }
  let target = { kind: 'layer', layer: 0 };
  let category = 'keyboard';
  const fnSys = () => P.fnSysForOs(store.setting?.('kbOption')?.os ?? store.device.settings?.kbOption?.os ?? 0);

  // ------------------------------------------- funzione attuale / di fabbrica
  const listEl = h('div', { style: 'max-height:240px;overflow:auto' });
  const fnWarn = h('div', { class: 'notice', style: 'display:none;margin-top:10px', text: t('keys.fnWarn') });
  bodyEl.append(section('keys.current', h('div', { class: 'card' }, listEl), fnWarn));

  const hidName = (hid) => (hid == null ? t('common.unknown') : baseHidName(hid));
  function modeOf(i) { return store.keyValue(i, 'mode')?.mode; }
  function renderList() {
    const sys = fnSys();
    listEl.replaceChildren(...[...store.selection].map((i) => {
      const k = layout.KEY_BY_INDEX.get(i);
      const parts = [h('strong', { style: 'min-width:80px', text: k.label || k.code }),
        h('span', { style: 'color:var(--muted)', text: `${t('keys.current')}: ${entryLabel(store.keymapEntry(i, 0), t)}` })];
      const slots = SLOTS[modeOf(i)] ?? 1;
      for (let l = 1; l < slots; l++) {
        parts.push(h('span', { style: 'color:var(--muted)', text: `${t('keys.lineStep', { n: l + 1 })}: ${entryLabel(store.keymapEntry(i, l), t)}` }));
      }
      if (store.fnRead) {
        const fe = store.fnEntry(sys, i);
        if (fe && fe.some((b) => b)) parts.push(h('span', { style: 'color:var(--muted)', text: `${t('keys.lineFn')}: ${entryLabel(fe, t)}` }));
      }
      parts.push(h('span', { style: 'color:var(--dim)', text: `${t('keys.factory')}: ${hidName(k.hid)}` }));
      return h('div', { style: 'display:flex;gap:12px;padding:5px 0;border-bottom:1px solid var(--line);flex-wrap:wrap' }, ...parts);
    }));
  }

  // ------------------------------------------------------- dove assegnare
  const targetChips = h('div', { class: 'chips' });
  const targetHint = h('div', { style: 'color:var(--dim);font-size:12px;margin-top:8px' });
  bodyEl.append(section('keys.target', h('div', { class: 'card' }, targetChips, targetHint)));

  function availableTargets() {
    const sel = [...store.selection];
    const out = [{ kind: 'layer', layer: 0, text: t('keys.targetBase') }];
    // step: solo se tutti i tasti selezionati sono nella stessa modalità a più azioni
    const modes = new Set(sel.map(modeOf));
    if (modes.size === 1) {
      const m = [...modes][0];
      const n = SLOTS[m] ?? 1;
      for (let l = 1; l < n; l++) {
        out.push({ kind: 'layer', layer: l, text: m === 'mt' ? t('keys.targetMt', { n: l + 1 }) : t('keys.targetStep', { n: l + 1 }) });
      }
    }
    if (store.fnRead) out.push({ kind: 'fn', text: `${t('keys.targetFn')} (${t(`keys.fnSys.${fnSys()}`)})` });
    return out;
  }
  const sameTarget = (a, b) => a.kind === b.kind && (a.kind === 'fn' || a.layer === b.layer);
  function renderTargets() {
    const list = availableTargets();
    if (!list.some((x) => sameTarget(x, target))) target = { kind: 'layer', layer: 0 };
    targetChips.replaceChildren(...list.map((x) => {
      const b = h('button', { class: `chip${sameTarget(x, target) ? ' active' : ''}`, text: x.text });
      b.onclick = () => { target = { kind: x.kind, layer: x.layer }; update(); };
      return b;
    }));
    targetHint.textContent = target.kind === 'fn' ? t('keys.fnHint') : (list.length > 2 || target.layer > 0 ? t('keys.stepHint') : '');
  }

  // ------------------------------------------------------------- selettore
  const catChips = h('div', { class: 'chips' });
  const catBody = h('div', { style: 'margin-top:6px' });
  const resetBtn = h('button', { class: 'ghost', text: t('keys.resetFactory') });
  const disableBtn = h('button', { class: 'ghost', text: t('keys.disable') });
  bodyEl.append(section('keys.assign',
    h('div', { class: 'card', style: 'display:grid;gap:10px' },
      catChips, catBody,
      h('div', { class: 'chips' }, resetBtn, disableBtn))));

  const CATS = ['keyboard', 'media', 'mouse', 'system', 'combo', 'macro'];
  function renderCats() {
    catChips.replaceChildren(...CATS.map((c) => {
      const b = h('button', { class: `chip${c === category ? ' active' : ''}`, text: t(`keys.cat.${c}`) });
      b.onclick = () => { category = c; stopListening(); renderCats(); renderCatBody(); update(); };
      return b;
    }));
  }

  // Tastiera: ricerca, "premi un tasto", gruppi di chip.
  const searchEl = h('input', { type: 'text', placeholder: t('keys.search'), style: 'width:100%' });
  const pressBtn = h('button', { class: 'ghost', text: t('keys.pressKey') });
  const groupsEl = h('div');
  for (const g of KEY_GROUPS) {
    groupsEl.append(label(t(`keys.group.${g.id}`)));
    const box = h('div', { class: 'chips', style: 'margin-bottom:4px' });
    for (const k of g.keys) {
      const b = h('button', { class: 'chip', text: k.name });
      b.dataset.name = k.name.toLowerCase();
      b.onclick = () => assign(P.keymapEntryForHid(k.hid));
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
  const keyboardBody = h('div', { style: 'display:grid;gap:10px' }, searchEl, h('div', { class: 'chips' }, pressBtn), groupsEl);

  // Multimedia / mouse / sistema: chip dalle tabelle di protocol.js.
  function actionBody(group) {
    const box = h('div', { class: 'chips' });
    for (const [id, entry] of Object.entries(P.ACTIONS[group])) {
      const b = h('button', { class: 'chip', text: t(`action.${id}`) });
      b.onclick = () => assign([...entry]);
      box.append(b);
    }
    return box;
  }

  // Combinazione: tre selettori + registrazione.
  const comboSelects = [0, 1, 2].map(() => {
    const sel = h('select', { style: 'min-width:120px' }, h('option', { value: '', text: t('keys.combo.none') }));
    for (const g of KEY_GROUPS) {
      const og = h('optgroup', { label: t(`keys.group.${g.id}`) });
      for (const k of g.keys) og.append(h('option', { value: String(k.hid), text: k.name }));
      sel.append(og);
    }
    return sel;
  });
  const comboRecBtn = h('button', { class: 'ghost', text: t('keys.combo.record') });
  const comboApplyBtn = h('button', { class: 'primary', text: t('keys.combo.apply') });
  const comboBody = h('div', { style: 'display:grid;gap:10px' },
    h('div', { style: 'color:var(--dim);font-size:12px', text: t('keys.combo.hint') }),
    h('div', { class: 'chips' }, ...comboSelects.map((s, n) => h('label', { style: 'display:grid;gap:4px;font-size:12px;color:var(--muted)' },
      h('span', { text: t('keys.combo.key', { n: n + 1 }) }), s))),
    h('div', { class: 'chips' }, comboRecBtn, comboApplyBtn));
  comboApplyBtn.onclick = () => {
    const keys = comboSelects.map((s) => Number(s.value)).filter((v) => v);
    if (!keys.length) return;
    assign(P.comboEntry(keys));
  };

  // Macro: scelta macro + modo.
  const macroSel = h('select', { style: 'min-width:180px' });
  const macroModeSel = h('select', {},
    ...P.MACRO_MODES.map((m) => h('option', { value: m, text: t(`keymap.macroMode.${m}`) })));
  const macroApplyBtn = h('button', { class: 'primary', text: t('keys.macro.apply') });
  const macroBody = h('div', { style: 'display:grid;gap:10px' },
    h('div', { class: 'chips' },
      h('label', { style: 'display:grid;gap:4px;font-size:12px;color:var(--muted)' }, h('span', { text: t('keys.macro.pick') }), macroSel),
      h('label', { style: 'display:grid;gap:4px;font-size:12px;color:var(--muted)' }, h('span', { text: t('keys.macro.mode') }), macroModeSel)),
    h('div', { class: 'chips' }, macroApplyBtn),
    h('div', { style: 'color:var(--dim);font-size:12px', text: t('keys.macro.hint') }));
  function renderMacroOptions() {
    const keep = macroSel.value;
    let names = {};
    try { names = JSON.parse(localStorage.getItem('m1ui.macroNames') || '{}'); } catch { names = {}; }
    macroSel.replaceChildren(...Array.from({ length: P.MACRO_COUNT }, (_, i) => {
      const m = store.macro(i);
      const info = m ? (m.events.length ? t('keys.macro.events', { n: m.events.length }) : t('keys.macro.empty')) : '';
      const name = names[i] ? ` · ${names[i]}` : '';
      return h('option', { value: String(i), text: `${t('keymap.macro', { n: i + 1 })}${name}${info ? ` (${info})` : ''}` });
    }));
    if (keep) macroSel.value = keep;
  }
  macroApplyBtn.onclick = () => assign(P.macroEntry(Number(macroSel.value), macroModeSel.value));

  const bodies = {
    keyboard: keyboardBody, media: actionBody('media'), mouse: actionBody('mouse'),
    system: actionBody('system'), combo: comboBody, macro: macroBody,
  };
  function renderCatBody() {
    if (category === 'macro') {
      renderMacroOptions();
      if (!store.macrosLoaded && !store.busy) store.loadMacros().catch(() => {});
    }
    catBody.replaceChildren(bodies[category]);
  }

  // ------------------------------------------------------- assegnazione
  // Fn (e in generale i tasti senza hid di fabbrica) non sono rimappabili;
  // il firmware accetta indici 0..125.
  function targets() {
    return [...store.selection].filter((i) => {
      const k = layout.KEY_BY_INDEX.get(i);
      return k && k.code !== 'Fn' && k.hid != null && i <= 125;
    });
  }
  function assign(entry) {
    const tgs = targets();
    if (!tgs.length) return;
    if (target.kind === 'fn') store.setFnEntry(fnSys(), tgs, entry);
    else store.setKeymapEntry(tgs, entry, target.layer);
  }
  resetBtn.onclick = () => {
    // Un solo passo di annulla per tutto il ripristino.
    store.transaction(() => {
      for (const i of targets()) {
        const k = layout.KEY_BY_INDEX.get(i);
        if (target.kind === 'layer' && target.layer === 0) store.setKeymap([i], k.hid);
        else if (target.kind === 'layer') store.setKeymapEntry([i], [0, 0, 0, 0], target.layer);
      }
    });
  };
  disableBtn.onclick = () => assign([0, 0, 0, 0]);

  // --------------------------------------------- "premi un tasto" / combo
  let listening = null; // 'key' | 'combo'
  let comboHeld = [];
  let comboSeen = [];
  function onKeyCapture(e) {
    if (!listening) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'keydown' && e.key === 'Escape') { stopListening(); return; }
    const hid = HID_BY_CODE[e.code];
    if (listening === 'key') {
      if (e.type !== 'keydown') return;
      if (hid == null) { toast(t('keys.unsupported', { code: e.code })); return; }
      stopListening();
      assign(P.keymapEntryForHid(hid));
      return;
    }
    // combo: si raccolgono i tasti premuti; al rilascio di tutti si chiude
    if (e.type === 'keydown') {
      if (e.repeat) return;
      if (hid == null) { toast(t('keys.unsupported', { code: e.code })); return; }
      if (!comboHeld.includes(hid)) comboHeld.push(hid);
      if (!comboSeen.includes(hid) && comboSeen.length < 3) comboSeen.push(hid);
    } else {
      comboHeld = comboHeld.filter((x) => x !== hid);
      if (!comboHeld.length && comboSeen.length) {
        comboSelects.forEach((s, n) => { s.value = comboSeen[n] != null ? String(comboSeen[n]) : ''; });
        stopListening();
      }
    }
  }
  function startListening(kind) {
    if (listening) return;
    listening = kind;
    comboHeld = [];
    comboSeen = [];
    if (kind === 'key') pressBtn.textContent = t('keys.listening');
    else comboRecBtn.textContent = t('keys.combo.recording');
    // Fase di cattura: mentre si ascolta, i tasti non raggiungono la pagina
    // (né le scorciatoie globali di main.js).
    window.addEventListener('keydown', onKeyCapture, true);
    window.addEventListener('keyup', onKeyCapture, true);
  }
  function stopListening() {
    if (!listening) return;
    listening = null;
    window.removeEventListener('keydown', onKeyCapture, true);
    window.removeEventListener('keyup', onKeyCapture, true);
    pressBtn.textContent = t('keys.pressKey');
    comboRecBtn.textContent = t('keys.combo.record');
  }
  pressBtn.onclick = () => startListening('key');
  comboRecBtn.onclick = () => startListening('combo');

  // ---------------------------------------------------------------- update
  function update() {
    noticeEl.style.display = store.keymapRead ? 'none' : '';
    const sel = [...store.selection];
    emptyEl.style.display = sel.length ? 'none' : '';
    bodyEl.style.display = sel.length ? '' : 'none';
    if (!sel.length) { stopListening(); return; }

    renderTargets();
    renderList();
    if (category === 'macro') renderMacroOptions();

    const hasFn = sel.some((i) => {
      const k = layout.KEY_BY_INDEX.get(i);
      return k && (k.code === 'Fn' || k.hid == null);
    });
    fnWarn.style.display = hasFn ? '' : 'none';

    const noTargets = targets().length === 0;
    for (const b of bodyEl.querySelectorAll('.card button, .card select')) {
      if (targetChips.contains(b)) continue;
      b.disabled = noTargets;
    }
    resetBtn.style.display = target.kind === 'fn' ? 'none' : '';
  }

  renderCats();
  renderCatBody();
  update();
  return { update, destroy() { stopListening(); } };
}
