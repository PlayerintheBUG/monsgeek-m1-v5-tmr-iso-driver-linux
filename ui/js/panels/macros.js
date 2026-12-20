// Pannello "Macro": le 50 macro globali (0x0B scrittura / 0x8B lettura,
// PROTOCOLLO.md). Lette su richiesta con store.loadMacros() (~1-2 s per tutte),
// modificate in bozza con store.setMacro() e scritte con il pulsante globale
// "Applica". Una voce macro nel keymap è [9, modo, indice, 0] (P.macroEntry);
// il livello Fn usa gli stessi indici tasti.
//
// Spazio: 256 byte per macro = 2 (ripetizioni) + eventi (2 byte se ritardo
// 1..127 ms, altrimenti 4) + 4 di terminatore. Se una modifica non entra, non
// viene scritta in bozza e si mostra l'errore.

import { addStrings } from '../i18n.js';
import { KEY_GROUPS, HID_BY_CODE, hidName } from '../keycodes.js';

addStrings('it', {
  macros: {
    title: 'Macro',
    notice: 'Le macro sono salvate nella tastiera e valgono per tutti i profili. Le modifiche vanno in bozza: premi Applica per scriverle.',
    loading: 'Lettura delle macro…',
    notConnected: 'Connetti la tastiera per leggere le macro.',
    list: 'Elenco macro',
    editor: 'Editor',
    name: 'Nome',
    defaultName: 'Macro {n}',
    repeat: 'Ripetizioni',
    events: { one: '{n} evento', count: '{n} eventi' },
    eventsTitle: 'Eventi',
    noEvents: 'Nessun evento: la macro è vuota (cancellata).',
    notRead: 'non letta',
    draftTitle: 'Modificata in bozza',
    usedBy: 'usata da',
    notUsed: 'non usata',
    down: 'Premuto ↓',
    up: 'Rilasciato ↑',
    delay: 'Ritardo (ms)',
    moveUp: 'Sposta su',
    moveDown: 'Sposta giù',
    delete: 'Elimina',
    record: 'Registra',
    recording: 'Registrazione… (Esc per fermare)',
    unknownCode: 'Codice “{code}” sconosciuto: ignorato.',
    pickKey: 'Scegli un tasto…',
    add: 'Aggiungi',
    mouseGroup: 'Mouse',
    mouse: {
      left: 'Pulsante sinistro', right: 'Pulsante destro', middle: 'Pulsante centrale',
      back: 'Indietro', forward: 'Avanti',
    },
    sameDelay: 'Ritardo uguale per tutti (ms)',
    applyAll: 'Applica a tutti',
    space: '{used} / {max} byte',
    tooBig: 'Macro troppo lunga: {bytes} byte (massimo {max}). Modifica non applicata.',
    clear: 'Cancella macro',
    assignTitle: 'Assegna la macro',
    assign: 'Assegna ai tasti selezionati',
    selectKeysHint: 'Seleziona uno o più tasti sulla tastiera',
    assignedOne: 'Macro {n} assegnata a 1 tasto',
    assigned: 'Macro {n} assegnata a {count} tasti',
    mode: {
      repeat: 'Ripeti N volte', toggle: 'Avvia/ferma (toggle)', hold: 'Finché premuto',
    },
    group: {
      letters: 'Lettere', digits: 'Cifre', function: 'Funzione', modifiers: 'Modificatori',
      editing: 'Modifica', navigation: 'Navigazione', symbols: 'Simboli', system: 'Sistema',
      numpad: 'Tastierino numerico',
    },
  },
});
addStrings('en', {
  macros: {
    title: 'Macros',
    notice: 'Macros are stored in the keyboard and apply to all profiles. Changes go to the draft: press Apply to write them.',
    loading: 'Reading macros…',
    notConnected: 'Connect the keyboard to read the macros.',
    list: 'Macro list',
    editor: 'Editor',
    name: 'Name',
    defaultName: 'Macro {n}',
    repeat: 'Repeat',
    events: { one: '{n} event', count: '{n} events' },
    eventsTitle: 'Events',
    noEvents: 'No events: the macro is empty (deleted).',
    notRead: 'not read',
    draftTitle: 'Modified in draft',
    usedBy: 'used by',
    notUsed: 'not used',
    down: 'Pressed ↓',
    up: 'Released ↑',
    delay: 'Delay (ms)',
    moveUp: 'Move up',
    moveDown: 'Move down',
    delete: 'Delete',
    record: 'Record',
    recording: 'Recording… (Esc to stop)',
    unknownCode: 'Unknown code “{code}”: ignored.',
    pickKey: 'Pick a key…',
    add: 'Add',
    mouseGroup: 'Mouse',
    mouse: {
      left: 'Left button', right: 'Right button', middle: 'Middle button',
      back: 'Back', forward: 'Forward',
    },
    sameDelay: 'Same delay for all (ms)',
    applyAll: 'Apply to all',
    space: '{used} / {max} bytes',
    tooBig: 'Macro too long: {bytes} bytes (max {max}). Change not applied.',
    clear: 'Clear macro',
    assignTitle: 'Assign macro',
    assign: 'Assign to selected keys',
    selectKeysHint: 'Select one or more keys on the keyboard',
    assignedOne: 'Macro {n} assigned to 1 key',
    assigned: 'Macro {n} assigned to {count} keys',
    mode: {
      repeat: 'Repeat N times', toggle: 'Start/stop (toggle)', hold: 'While held',
    },
    group: {
      letters: 'Letters', digits: 'Digits', function: 'Function', modifiers: 'Modifiers',
      editing: 'Editing', navigation: 'Navigation', symbols: 'Symbols', system: 'System',
      numpad: 'Numpad',
    },
  },
});

const NAMES_KEY = 'm1ui.macroNames'; // { indice: nome }
const DEFAULT_DELAY = 20; // ms per la coppia premuto+rilasciato aggiunta a mano
const LAST_DELAY = 10; // ms per l'ultimo evento della registrazione
const MAX_DELAY = 65535;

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

// Nomi delle macro salvati in localStorage (modificabili, non vanno in bozza).
function loadNames() {
  try {
    const n = JSON.parse(localStorage.getItem(NAMES_KEY) || '{}');
    return n && typeof n === 'object' ? n : {};
  } catch { return {}; }
}
function saveNames(names) {
  try { localStorage.setItem(NAMES_KEY, JSON.stringify(names)); } catch { /* storage pieno */ }
}

// Byte usati da una macro: 2 (ripetizioni) + eventi + 4 (terminatore).
function macroBytes(macro) {
  let n = 2 + 4;
  for (const ev of macro?.events ?? []) n += (ev.delay >= 1 && ev.delay <= 127) ? 2 : 4;
  return n;
}

export function mount(el, ctx) {
  const { store, t, tn, toast, P, layout } = ctx;

  let selected = 0; // macro aperta nell'editor
  let names = loadNames();
  let assignMode = P.MACRO_MODES[0];
  let selfChange = false; // true durante store.setMacro: update() non riscrive l'editor
  let lastSig = null; // firma dell'ultima macro mostrata nell'editor
  let loadRequested = false;

  // ------------------------------------------------------------- testata
  el.append(h('h2', { text: t('macros.title') }));
  el.append(h('div', { class: 'notice', text: t('macros.notice') }));

  const loadingEl = h('div', { class: 'notice', text: t('macros.loading') });
  el.append(loadingEl);

  // ------------------------------------------- colonna elenco + colonna editor
  const listBox = h('div', { style: 'display:grid;gap:6px;max-height:560px;overflow:auto' });
  const editorBox = h('div', { style: 'display:grid;gap:12px' });
  const spaceEl = h('div', { class: 'field-value' });
  const errorEl = h('div', { style: 'color:var(--bad);font-size:12.5px' });

  el.append(h('div', { style: 'display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap' },
    h('div', { class: 'section', style: 'flex:0 1 320px;min-width:260px;margin-bottom:0' },
      h('h3', { class: 'section-title', text: t('macros.list') }), listBox),
    h('div', { class: 'section', style: 'flex:1 1 400px;min-width:320px;margin-bottom:0' },
      h('h3', { class: 'section-title', text: t('macros.editor') }), editorBox, spaceEl, errorEl)));

  // ------------------------------------------------------------ elenco
  // Macro i usata da quali tasti: voci [9, *, i, 0] nei 4 layer del keymap
  // e nel livello Fn (sistemi 0 e 1, stessi indici tasti).
  function usageMap() {
    const map = new Map();
    const add = (e, k) => {
      if (!Array.isArray(e) || e[0] !== 9) return;
      const key = layout.KEY_BY_INDEX.get(k);
      if (!key) return;
      if (!map.has(e[2])) map.set(e[2], new Set());
      map.get(e[2]).add(key.label || key.code);
    };
    for (let layer = 0; layer < 4; layer++)
      for (let k = 0; k < 128; k++) add(store.keymapEntry(k, layer), k);
    for (const sys of [0, 1])
      for (let k = 0; k < 128; k++) add(store.fnEntry(sys, k), k);
    return map;
  }

  function renderList() {
    const usage = usageMap();
    const rows = [];
    for (let i = 0; i < P.MACRO_COUNT; i++) {
      const m = store.macro(i);
      const draft = store.draft.macros[i];
      const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(store.device.macros[i] ?? null);
      const name = names[i] || t('macros.defaultName', { n: i + 1 });
      const used = usage.get(i);
      const sub = m
        ? `${tn('macros.events', m.events.length)} · ${used?.size ? `${t('macros.usedBy')}: ${[...used].join(', ')}` : t('macros.notUsed')}`
        : t('macros.notRead');
      const row = h('div', { class: `card selectable${i === selected ? ' selected' : ''}`, style: 'padding:8px 10px' },
        h('div', { style: 'display:flex;align-items:center;gap:8px' },
          h('span', { class: 'badge', text: String(i + 1) }),
          h('span', { style: 'font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', text: name }),
          dirty ? h('span', { class: 'badge warn', title: t('macros.draftTitle'), text: '●' }) : null),
        h('div', { style: 'color:var(--muted);font-size:12px;margin-top:3px', text: sub }));
      row.onclick = () => selectMacro(i);
      rows.push(row);
    }
    listBox.replaceChildren(...rows);
  }

  function selectMacro(i) {
    if (recording) stopRecording();
    selected = i;
    lastSig = null;
    renderList();
    renderEvents();
    syncInputs();
    refreshSpace();
  }

  // ----------------------------------------------------------- editor
  const macroOrEmpty = () => store.macro(selected) ?? { repeat: 1, events: [] };

  function eventName(ev) {
    if (ev.kind === 'mouse') {
      const entry = Object.entries(P.MOUSE_BUTTON_CODES).find(([, c]) => c === ev.code);
      return entry ? t(`macros.mouse.${entry[0]}`) : `Mouse ${ev.code}`;
    }
    return hidName(ev.code);
  }

  // Scrive in bozza. Se la macro non entra in 256 byte (o non è valida) non
  // chiama setMacro e mostra l'errore: l'editor va richiamato per ripristinare.
  function commit(macro) {
    const bytes = macroBytes(macro);
    if (bytes > P.MACRO_BYTES) {
      errorEl.textContent = t('macros.tooBig', { bytes, max: P.MACRO_BYTES });
      toast(errorEl.textContent, 'bad');
      refreshSpace();
      return false;
    }
    try { P.encMacro(macro); } catch (e) {
      errorEl.textContent = e.message;
      toast(e.message, 'bad');
      return false;
    }
    errorEl.textContent = '';
    selfChange = true;
    store.setMacro(selected, macro);
    selfChange = false;
    lastSig = JSON.stringify(store.macro(selected)); // il prossimo update() non riscrive l'editor
    refreshSpace();
    return true;
  }

  // Nome + ripetizioni (input persistenti, aggiornati in place).
  const nameInput = h('input', { type: 'text', style: 'width:100%' });
  nameInput.addEventListener('input', () => {
    if (nameInput.value.trim()) names[selected] = nameInput.value;
    else delete names[selected];
    saveNames(names);
    renderList();
  });

  const repInput = h('input', { type: 'number', min: '1', max: String(MAX_DELAY), step: '1', style: 'width:120px' });
  repInput.addEventListener('change', () => {
    const v = Math.min(MAX_DELAY, Math.max(1, Math.round(Number(repInput.value) || 1)));
    repInput.value = String(v);
    const m = macroOrEmpty();
    if (v !== m.repeat && !commit({ ...m, repeat: v })) syncInputs();
  });

  function syncInputs() {
    const m = macroOrEmpty();
    if (document.activeElement !== nameInput) {
      nameInput.value = names[selected] ?? '';
      nameInput.placeholder = t('macros.defaultName', { n: selected + 1 });
    }
    if (document.activeElement !== repInput) repInput.value = String(m.repeat);
  }

  // ------------------------------------------------------- lista eventi
  const eventsBox = h('div', { style: 'display:grid;gap:6px' });

  function renderEvents() {
    const m = macroOrEmpty();
    const rows = m.events.map((ev, idx) => {
      const delayInput = h('input', { type: 'number', min: '0', max: String(MAX_DELAY), step: '1', value: String(ev.delay), style: 'width:90px' });
      delayInput.addEventListener('change', () => {
        const v = Math.min(MAX_DELAY, Math.max(0, Math.round(Number(delayInput.value) || 0)));
        delayInput.value = String(v);
        if (v === ev.delay) return;
        const events = m.events.map((e, j) => (j === idx ? { ...e, delay: v } : e));
        if (!commit({ ...m, events })) renderEvents(); // errore: riporto i valori dallo store
      });

      const moveBtn = (dir, label, title, disabled) => {
        const b = h('button', { class: 'ghost', text: label, title, style: 'padding:4px 9px', disabled: disabled ? '' : null });
        b.onclick = () => {
          const events = [...m.events];
          const j = idx + dir;
          [events[idx], events[j]] = [events[j], events[idx]];
          commit({ ...m, events });
          renderEvents();
          syncInputs();
        };
        return b;
      };
      const delBtn = h('button', { class: 'ghost', text: t('macros.delete'), style: 'padding:4px 9px' });
      delBtn.onclick = () => {
        commit({ ...m, events: m.events.filter((_, j) => j !== idx) });
        renderEvents();
        syncInputs();
      };

      return h('div', { class: 'card', style: 'display:flex;align-items:center;gap:8px;padding:6px 10px;flex-wrap:wrap' },
        h('span', { style: 'min-width:110px;font-weight:600', text: eventName(ev) }),
        h('span', { class: `badge${ev.down ? ' accent' : ''}`, text: ev.down ? t('macros.down') : t('macros.up') }),
        h('span', { style: 'flex:1' }),
        h('span', { class: 'field-label', text: t('macros.delay') }),
        delayInput,
        h('div', { class: 'chips' },
          moveBtn(-1, '↑', t('macros.moveUp'), idx === 0),
          moveBtn(1, '↓', t('macros.moveDown'), idx === m.events.length - 1),
          delBtn));
    });
    if (!rows.length) rows.push(h('div', { class: 'empty', style: 'padding:10px 0', text: t('macros.noEvents') }));
    eventsBox.replaceChildren(...rows);
  }

  // ------------------------------------------------------- registrazione
  // Cattura keydown/keyup in fase di cattura: mentre si registra i tasti non
  // raggiungono la pagina (né le scorciatoie globali). Esc ferma SENZA essere
  // registrato; i codici sconosciuti sono ignorati con un toast. Il ritardo di
  // ogni evento è il tempo fino all'evento successivo (ultimo: 10 ms).
  let recording = false;
  let recEvents = [];

  const recStatusEl = h('div', { class: 'notice', style: 'display:none', text: t('macros.recording') });
  const recBtn = h('button', { class: 'chip', text: t('macros.record') });

  function onRecKey(e) {
    if (!recording) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      stopRecording();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return; // ripetizione automatica: ignorata
    const hid = HID_BY_CODE[e.code];
    if (hid == null) { toast(t('macros.unknownCode', { code: e.code })); return; }
    recEvents.push({ kind: 'key', code: hid, down: e.type === 'keydown', time: performance.now() });
    recStatusEl.textContent = `${t('macros.recording')} · ${tn('macros.events', recEvents.length)}`;
  }

  function startRecording() {
    if (recording) return;
    recording = true;
    recEvents = [];
    recStatusEl.style.display = '';
    recStatusEl.textContent = t('macros.recording');
    recBtn.classList.add('active');
    window.addEventListener('keydown', onRecKey, true);
    window.addEventListener('keyup', onRecKey, true);
  }

  function stopRecording() {
    if (!recording) return;
    recording = false;
    window.removeEventListener('keydown', onRecKey, true);
    window.removeEventListener('keyup', onRecKey, true);
    recBtn.classList.remove('active');
    recStatusEl.style.display = 'none';
    const raw = recEvents;
    recEvents = [];
    if (!raw.length) return;
    const events = raw.map((ev, i) => {
      const next = raw[i + 1];
      const delay = next ? Math.round(next.time - ev.time) : LAST_DELAY;
      return { kind: ev.kind, code: ev.code, down: ev.down, delay: Math.min(MAX_DELAY, Math.max(1, delay)) };
    });
    // Si aggiungono agli eventi esistenti della macro (puoi cancellarla con "Cancella macro").
    const m = macroOrEmpty();
    commit({ ...m, events: [...m.events, ...events] });
    renderEvents();
    syncInputs();
  }

  recBtn.onclick = () => { if (recording) stopRecording(); else startRecording(); };

  // ------------------------------------------------ aggiunta manuale
  const addSelect = h('select', { style: 'flex:1;min-width:180px' });
  addSelect.append(h('option', { value: '', text: t('macros.pickKey') }));
  for (const g of KEY_GROUPS) {
    const og = h('optgroup', { label: t(`macros.group.${g.id}`) });
    for (const k of g.keys) og.append(h('option', { value: String(k.hid), text: k.name }));
    addSelect.append(og);
  }
  const mouseGroup = h('optgroup', { label: t('macros.mouseGroup') });
  for (const [name, code] of Object.entries(P.MOUSE_BUTTON_CODES)) {
    mouseGroup.append(h('option', { value: String(code), text: t(`macros.mouse.${name}`) }));
  }
  addSelect.append(mouseGroup);

  const addBtn = h('button', { class: 'ghost', text: t('macros.add') });
  addBtn.onclick = () => {
    const code = Number(addSelect.value);
    if (!code) return;
    const kind = code >= 240 && code <= 244 ? 'mouse' : 'key';
    const m = macroOrEmpty();
    const pair = [
      { kind, code, down: true, delay: DEFAULT_DELAY },
      { kind, code, down: false, delay: DEFAULT_DELAY },
    ];
    commit({ ...m, events: [...m.events, ...pair] });
    addSelect.value = '';
    renderEvents();
    syncInputs();
  };

  // ------------------------------------------------- ritardo uniforme
  const sameDelayInput = h('input', { type: 'number', min: '0', max: String(MAX_DELAY), step: '1', value: String(DEFAULT_DELAY), style: 'width:100px' });
  const sameDelayBtn = h('button', { class: 'ghost', text: t('macros.applyAll') });
  sameDelayBtn.onclick = () => {
    const v = Math.min(MAX_DELAY, Math.max(0, Math.round(Number(sameDelayInput.value) || 0)));
    sameDelayInput.value = String(v);
    const m = macroOrEmpty();
    if (!m.events.length) return;
    commit({ ...m, events: m.events.map((e) => ({ ...e, delay: v })) });
    renderEvents();
    syncInputs();
  };

  // -------------------------------------------------------- cancella
  const clearBtn = h('button', { class: 'ghost', text: t('macros.clear') });
  clearBtn.onclick = () => {
    const m = macroOrEmpty();
    commit({ ...m, events: [] });
    renderEvents();
    syncInputs();
  };

  editorBox.append(
    h('div', { class: 'field' },
      h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t('macros.name') })),
      nameInput),
    h('div', { class: 'field' },
      h('div', { class: 'field-head' },
        h('span', { class: 'field-label' }, t('macros.repeat'), h('small', { text: `1–${MAX_DELAY}` }))),
      repInput),
    h('div', { class: 'section-title', style: 'margin:4px 0 0', text: t('macros.eventsTitle') }),
    eventsBox,
    recStatusEl,
    h('div', { class: 'chips', style: 'align-items:center' }, recBtn),
    h('div', { class: 'field' },
      h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t('macros.add') })),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, addSelect, addBtn)),
    h('div', { class: 'field' },
      h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t('macros.sameDelay') })),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, sameDelayInput, sameDelayBtn)),
    h('div', {}, clearBtn));

  // ------------------------------------------------- spazio disponibile
  function refreshSpace() {
    const bytes = macroBytes(macroOrEmpty());
    spaceEl.textContent = t('macros.space', { used: bytes, max: P.MACRO_BYTES });
    spaceEl.style.color = bytes > P.MACRO_BYTES ? 'var(--bad)' : '';
  }

  // -------------------------------------------- assegna ai tasti selezionati
  const modeChips = P.MACRO_MODES.map((mode) => {
    const chip = h('button', { class: 'chip', text: t(`macros.mode.${mode}`) });
    chip.onclick = () => { assignMode = mode; updateAssign(); };
    return { mode, chip };
  });
  const assignHintEl = h('div', { style: 'color:var(--muted);font-size:12.5px', text: t('macros.selectKeysHint') });
  const assignBtn = h('button', { class: 'primary', text: t('macros.assign') });

  // Destinazione valida: tasto nel layout, non Fn, con hid di fabbrica, indice <= 125.
  function validTargets() {
    return [...store.selection].filter((i) => {
      const k = layout.KEY_BY_INDEX.get(i);
      return k && k.code !== 'Fn' && k.hid != null && i <= 125;
    });
  }

  assignBtn.onclick = () => {
    const tg = validTargets();
    if (!tg.length) return;
    store.setKeymapEntry(tg, P.macroEntry(selected, assignMode), 0);
    toast(tg.length === 1
      ? t('macros.assignedOne', { n: selected + 1 })
      : t('macros.assigned', { n: selected + 1, count: tg.length }), 'good');
  };

  function updateAssign() {
    const tg = validTargets();
    assignBtn.disabled = !tg.length;
    assignHintEl.style.display = tg.length ? 'none' : '';
    for (const { mode, chip } of modeChips) chip.classList.toggle('active', mode === assignMode);
  }

  el.append(h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t('macros.assignTitle') }),
    h('div', { class: 'card', style: 'display:grid;gap:10px' },
      h('div', { class: 'chips' }, ...modeChips.map((c) => c.chip)),
      h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, assignBtn, assignHintEl))));

  // ------------------------------------------------------------- update
  function update() {
    // Lettura delle macro alla prima connessione (dopo il caricamento iniziale).
    if (!store.connected) loadRequested = false;
    else if (!store.macrosLoaded && !loadRequested && !store.loading && !store.busy) {
      loadRequested = true;
      store.loadMacros().catch((e) => console.warn('loadMacros', e));
    }
    loadingEl.style.display = store.macrosLoaded ? 'none' : '';
    if (!store.macrosLoaded) {
      loadingEl.textContent = store.connected ? t('macros.loading') : t('macros.notConnected');
    }

    renderList();
    refreshSpace();
    updateAssign();
    syncInputs();

    // Cambiamenti esterni (undo, Applica, rilettura): aggiorna l'editor.
    // Quelli della propria bozza (selfChange) lasciano gli input dov'è l'utente.
    const m = store.macro(selected);
    const sig = m ? JSON.stringify(m) : 'null';
    if (!selfChange && sig !== lastSig) {
      lastSig = sig;
      renderEvents();
    }
  }

  update();
  return {
    update,
    destroy() {
      if (recording) stopRecording();
      window.removeEventListener('keydown', onRecKey, true);
      window.removeEventListener('keyup', onRecKey, true);
    },
  };
}
