// Pannello "Impostazioni".
// Sezione "Tastiera": impostazioni modificabili IN BOZZA (reportRate, debounce,
// kbOption, sleep -> scritture 0x03/0x06/0x09/0x11, PROTOCOLLO.md); tutto passa
// dallo store e viene scritto con "Applica" (main.js). "Dispositivo" e "Auto OS"
// restano in sola lettura: il firmware V501 non gestisce il comando Auto OS.
// Le preferenze dell'interfaccia (localStorage) hanno effetto immediato.

import { addStrings, setLang, getLang } from '../i18n.js';
import { EDITABLE_SETTINGS } from '../store.js';

addStrings('it', {
  settings: {
    title: 'Impostazioni',
    device: 'Dispositivo',
    model: 'Modello',
    deviceId: 'ID dispositivo',
    fw: 'Firmware',
    precision: 'Precisione',
    gamepad: 'Supporto gamepad',
    keyboard: 'Tastiera',
    pollRate: 'Polling rate',
    pollRateNote: 'Valori bassi aumentano la latenza. Il valore di fabbrica è 8000 Hz.',
    debounce: 'Debounce',
    debounceNote: "L'unità è quella usata dalla webapp ufficiale.",
    os: 'Sistema operativo',
    osName: { 0: 'Windows', 1: 'macOS', 2: 'iOS', 3: 'Android' },
    fnIndex: 'Indice Fn',
    antiMistouch: 'Anti-pressione accidentale',
    wasdSwap: 'Scambio WASD/frecce',
    rtStab: 'RT stab',
    sleep: 'Spegnimento BT / 2.4G (minuti)',
    sleepBt: 'BT',
    sleep24g: 'Wireless 2.4G',
    sleepDeepBt: 'BT profondo',
    sleepDeep24g: 'Wireless 2.4G profondo',
    sleepNote: 'Riguarda le modalità wireless: la tastiera è usata via cavo.',
    minute: 'min',
    autoOs: 'Auto OS',
    autoOsNote: 'Non supportato dal firmware V501.',
    resetRead: 'Ripristina valori letti',
    interface: 'Interfaccia',
    lang: 'Lingua',
    followNote: "Vale dal prossimo avvio se l'ispettore non si aggiorna.",
    diagnostics: 'Diagnostica',
    diagHint: 'Premi ogni tasto una volta per verificare la mappa dei tasti.',
    seen: 'Tasti visti',
    seenKeys: '{n}/{total} tasti visti',
    notInLayout: 'Indici non nel layout',
    reset: 'Azzera',
    info: 'Info',
    logFile: 'File di log',
  },
});
addStrings('en', {
  settings: {
    title: 'Settings',
    device: 'Device',
    model: 'Model',
    deviceId: 'Device ID',
    fw: 'Firmware',
    precision: 'Precision',
    gamepad: 'Gamepad support',
    keyboard: 'Keyboard',
    pollRate: 'Polling rate',
    pollRateNote: 'Low values increase latency. The factory value is 8000 Hz.',
    debounce: 'Debounce',
    debounceNote: 'The unit is the one used by the official webapp.',
    os: 'Operating system',
    osName: { 0: 'Windows', 1: 'macOS', 2: 'iOS', 3: 'Android' },
    fnIndex: 'Fn index',
    antiMistouch: 'Anti-mistouch',
    wasdSwap: 'WASD/arrows swap',
    rtStab: 'RT stab',
    sleep: 'Sleep BT / 2.4G (minutes)',
    sleepBt: 'Bluetooth',
    sleep24g: 'Wireless 2.4G',
    sleepDeepBt: 'Deep Bluetooth',
    sleepDeep24g: 'Deep wireless 2.4G',
    sleepNote: 'Applies to the wireless modes: this keyboard is used wired.',
    minute: 'min',
    autoOs: 'Auto OS',
    autoOsNote: 'Not supported by firmware V501.',
    resetRead: 'Restore read values',
    interface: 'Interface',
    lang: 'Language',
    followNote: 'Applies from the next start if the inspector does not update.',
    diagnostics: 'Diagnostics',
    diagHint: 'Press each key once to verify the key map.',
    seen: 'Keys seen',
    seenKeys: '{n}/{total} keys seen',
    notInLayout: 'Indices not in layout',
    reset: 'Reset',
    info: 'Info',
    logFile: 'Log file',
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

// Firmware 0x0501 -> "V501" (stesso formato della status bar di main.js).
function formatFw(fw) {
  if (fw === null || fw === undefined) return null;
  return `V${(fw >> 8).toString(16)}${(fw & 0xff).toString(16).padStart(2, '0')}`;
}

export function mount(el, ctx) {
  const { store, t, kb, layout, P } = ctx;
  const unknown = () => t('common.unknown');
  const val = (v) => (v === null || v === undefined ? unknown() : String(v));
  const bool = (v) => (v === null || v === undefined ? unknown() : t(v ? 'common.on' : 'common.off'));

  // Campo in bozza -> pallino giallo (.field.dirty).
  const isDirty = (name) => name in store.draft.settings;
  const note = (key) => h('div', { style: 'color:var(--muted);font-size:12px', text: t(key) });

  function setRange(range, min, max, v) {
    range.value = String(v);
    const pct = ((v - min) / (max - min)) * 100;
    range.style.setProperty('--p', `${Math.max(0, Math.min(100, pct))}%`);
  }

  const dragging = new Set(); // slider in trascinamento: update() non tocca il suo valore
  const refreshers = []; // aggiornamento dei controlli della sezione "Tastiera"

  el.append(h('h2', { text: t('settings.title') }));

  // Sezione "etichetta + card con dl.kv" i cui valori si aggiornano in update().
  function kvSection(titleKey, defs, badgeKey) {
    const dds = [];
    const dl = h('dl', { class: 'kv' });
    for (const d of defs) {
      const dd = h('dd');
      dds.push(dd);
      dl.append(h('dt', { text: d.label }), dd);
    }
    const title = h('h3', { class: 'section-title' }, h('span', { text: t(titleKey) }));
    if (badgeKey) title.append(' ', h('span', { class: 'badge warn', text: t(badgeKey) }));
    const sec = h('div', { class: 'section' }, title, h('div', { class: 'card' }, dl));
    return { sec, refresh: () => defs.forEach((d, i) => { dds[i].textContent = d.get(); }) };
  }

  // --------------------------------------------------------- dispositivo
  const dev = kvSection('settings.device', [
    { label: t('settings.model'), get: () => 'MonsGeek M1 V5 TMR ISO' },
    { label: t('settings.deviceId'), get: () => val(store.info?.deviceId) },
    { label: t('settings.fw'), get: () => val(formatFw(store.info?.fw)) },
    {
      label: t('settings.precision'),
      get: () => (store.info?.multiplier ? `${1 / store.info.multiplier} ${t('unit.mm')}` : unknown()),
    },
    { label: t('settings.gamepad'), get: () => (store.info ? bool(store.info.gamepad) : unknown()) },
  ], 'common.readOnly');
  el.append(dev.sec);

  // ----------------------------------------------------------- tastiera
  // Campo con gruppo di chip: una scelta tra `options` ({ value, label }).
  function chipField({ setting, labelKey, unitKey, options, get, format = String, onPick }) {
    const valueEl = h('span', { class: 'field-value' });
    const chips = options.map((o) => {
      const chip = h('button', { class: 'chip', text: o.label });
      chip.onclick = () => onPick(o.value);
      return { value: o.value, chip };
    });
    const fieldEl = h('div', { class: 'field' },
      h('div', { class: 'field-head' },
        h('span', { class: 'field-label' }, t(labelKey), unitKey ? h('small', { text: t(unitKey) }) : null),
        valueEl),
      h('div', { class: 'chips' }, ...chips.map((c) => c.chip)));
    refreshers.push(() => {
      fieldEl.classList.toggle('dirty', isDirty(setting));
      const v = get();
      const ok = v !== null && v !== undefined;
      valueEl.textContent = ok ? format(v) : unknown();
      for (const c of chips) {
        c.chip.classList.toggle('active', ok && c.value === v);
        c.chip.disabled = !ok;
      }
    });
    return fieldEl;
  }

  // Slider con etichetta: durante il trascinamento aggiorna SOLO etichetta e
  // riempimento; la bozza si scrive all'evento 'change' (rilascio).
  function sliderField({ id, setting, labelKey, unitKey, min, max, get, toStore, format = String }) {
    const range = h('input', { type: 'range', min, max, step: 1 });
    const valueEl = h('span', { class: 'field-value' });
    const fieldEl = h('div', { class: 'field' },
      h('div', { class: 'field-head' },
        h('span', { class: 'field-label' }, t(labelKey), unitKey ? h('small', { text: t(unitKey) }) : null),
        valueEl),
      range);
    const paint = () => {
      const v = parseInt(range.value, 10);
      setRange(range, min, max, v);
      valueEl.textContent = format(v);
    };
    range.addEventListener('input', paint);
    range.addEventListener('pointerdown', () => dragging.add(id));
    range.addEventListener('pointerup', () => dragging.delete(id));
    range.addEventListener('pointercancel', () => dragging.delete(id));
    range.addEventListener('change', () => {
      dragging.delete(id);
      toStore(parseInt(range.value, 10));
    });
    refreshers.push(() => {
      fieldEl.classList.toggle('dirty', isDirty(setting));
      const v = get();
      const ok = v !== null && v !== undefined;
      range.disabled = !ok;
      valueEl.textContent = ok ? format(v) : unknown();
      if (ok && !dragging.has(id)) setRange(range, min, max, v);
    });
    return fieldEl;
  }

  const kbCard = h('div', { class: 'card', style: 'display:grid;gap:16px' });

  // Polling rate: chips con i valori di P.REPORT_RATES.
  const rateField = chipField({
    setting: 'reportRate',
    labelKey: 'settings.pollRate',
    unitKey: 'unit.hz',
    options: P.REPORT_RATES.map((hz) => ({ value: hz, label: String(hz) })),
    get: () => store.setting('reportRate'),
    onPick: (hz) => store.setSetting('reportRate', hz),
  });
  rateField.append(note('settings.pollRateNote'));

  // Debounce: slider 0..DEBOUNCE_MAX.
  const debField = sliderField({
    id: 'debounce',
    setting: 'debounce',
    labelKey: 'settings.debounce',
    unitKey: 'unit.ms',
    min: 0,
    max: P.DEBOUNCE_MAX,
    get: () => store.setting('debounce'),
    toStore: (v) => store.setSetting('debounce', v),
  });
  debField.append(note('settings.debounceNote'));

  // kbOption: ogni controllo modifica l'oggetto intero (copia di quello efficace).
  const kbOption = () => store.setting('kbOption');
  const patchKb = (patch) => {
    const cur = kbOption();
    if (cur) store.setSetting('kbOption', { ...cur, ...patch });
  };

  const osField = chipField({
    setting: 'kbOption',
    labelKey: 'settings.os',
    options: [0, 1, 2, 3].map((os) => ({ value: os, label: t(`settings.osName.${os}`) })),
    get: () => kbOption()?.os ?? null,
    format: (os) => t(`settings.osName.${os}`),
    onPick: (os) => patchKb({ os }),
  });

  const fnField = chipField({
    setting: 'kbOption',
    labelKey: 'settings.fnIndex',
    options: [0, 1].map((i) => ({ value: i, label: String(i) })),
    get: () => kbOption()?.fnIndex ?? null,
    onPick: (fnIndex) => patchKb({ fnIndex }),
  });

  const rtStabField = chipField({
    setting: 'kbOption',
    labelKey: 'settings.rtStab',
    unitKey: 'unit.ms',
    options: [0, 25, 50, 75, 100, 125].map((v) => ({ value: v, label: String(v) })),
    get: () => kbOption()?.rtStab ?? null,
    onPick: (rtStab) => patchKb({ rtStab }),
  });

  // Toggle di kbOption: etichetta in testata, interruttore sotto.
  function kbToggle(labelKey, prop) {
    const cb = h('input', { type: 'checkbox' });
    cb.addEventListener('change', () => patchKb({ [prop]: cb.checked }));
    const valueEl = h('span', { class: 'field-value' });
    const fieldEl = h('div', { class: 'field' },
      h('div', { class: 'field-head' },
        h('span', { class: 'field-label', text: t(labelKey) }),
        valueEl),
      h('label', { class: 'toggle' }, cb, h('span')));
    refreshers.push(() => {
      fieldEl.classList.toggle('dirty', isDirty('kbOption'));
      const cur = kbOption();
      const ok = cur !== null && cur !== undefined;
      cb.disabled = !ok;
      cb.checked = ok ? !!cur[prop] : false;
      valueEl.textContent = ok ? bool(cur[prop]) : unknown();
    });
    return fieldEl;
  }
  const antiField = kbToggle('settings.antiMistouch', 'antiMistouch');
  const wasdField = kbToggle('settings.wasdSwap', 'wasdSwap');

  kbCard.append(h('div', { class: 'grid-2' },
    rateField, debField, osField, fnField, rtStabField, antiField, wasdField));

  // Spegnimento: 4 slider in minuti (convertiti in secondi interi); l'oggetto
  // sleep intero viene copiato, b1/b2 compresi.
  const SLEEP_MAX_MIN = P.SLEEP_MAX_S / 60;
  const sleepSlider = (prop, labelKey) => sliderField({
    id: `sleep.${prop}`,
    setting: 'sleep',
    labelKey,
    unitKey: 'settings.minute',
    min: 0,
    max: SLEEP_MAX_MIN,
    get: () => {
      const s = store.setting('sleep');
      return s ? Math.round(s[prop] / 60) : null;
    },
    toStore: (min) => {
      const cur = store.setting('sleep');
      if (cur) store.setSetting('sleep', { ...cur, [prop]: min * 60 });
    },
  });
  kbCard.append(h('div', { style: 'display:grid;gap:10px' },
    h('div', { class: 'section-title', text: t('settings.sleep') }),
    h('div', { class: 'grid-2' },
      sleepSlider('bt', 'settings.sleepBt'),
      sleepSlider('wireless24g', 'settings.sleep24g'),
      sleepSlider('deepBt', 'settings.sleepDeepBt'),
      sleepSlider('deepWireless24g', 'settings.sleepDeep24g')),
    note('settings.sleepNote')));

  // Auto OS: sola lettura, il firmware V501 non gestisce il comando.
  const autoOsValue = h('span', { class: 'field-value' });
  kbCard.append(h('div', { class: 'field' },
    h('div', { class: 'field-head' },
      h('span', { class: 'field-label', text: t('settings.autoOs') }),
      autoOsValue),
    note('settings.autoOsNote')));
  refreshers.push(() => { autoOsValue.textContent = bool(store.device.settings.autoOs); });

  // Ripristina i valori letti (un solo passo di annulla; salta letture fallite).
  const resetReadBtn = h('button', { class: 'ghost', text: t('settings.resetRead') });
  resetReadBtn.onclick = () => {
    store.transaction(() => {
      for (const n of EDITABLE_SETTINGS) {
        const v = store.device.settings[n];
        if (v !== null && v !== undefined) store.setSetting(n, v);
      }
    });
  };
  refreshers.push(() => {
    resetReadBtn.disabled = !EDITABLE_SETTINGS.some((n) => isDirty(n));
  });
  kbCard.append(resetReadBtn);

  el.append(h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t('settings.keyboard') }),
    kbCard));

  // --------------------------------------------------------- interfaccia
  const langChips = [];
  const langBox = h('div', { class: 'chips' });
  for (const l of ['it', 'en']) {
    const chip = h('button', { class: 'chip', text: l.toUpperCase() });
    chip.onclick = () => setLang(l);
    langChips.push([l, chip]);
    langBox.append(chip);
  }

  const ledCb = h('input', { type: 'checkbox' });
  ledCb.checked = !!kb.ledPreview;
  ledCb.addEventListener('change', () => {
    kb.setLedPreview(ledCb.checked);
    // Sincronizza la checkbox omonima nella toolbar della pagina.
    const pageCb = document.getElementById('ledPreview');
    if (pageCb) pageCb.checked = ledCb.checked;
  });

  const followCb = h('input', { type: 'checkbox' });
  followCb.checked = localStorage.getItem('m1ui.followPress') === '1';
  followCb.addEventListener('change', () => {
    localStorage.setItem('m1ui.followPress', followCb.checked ? '1' : '0');
  });

  el.append(h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t('settings.interface') }),
    h('div', { class: 'card', style: 'display:grid;gap:12px' },
      h('div', { class: 'field' },
        h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t('settings.lang') })),
        langBox),
      h('label', { class: 'toggle' }, ledCb, h('span'), h('em', { text: t('view.ledPreview') })),
      h('div', {},
        h('label', { class: 'toggle' }, followCb, h('span'), h('em', { text: t('inspector.follow') })),
        h('div', { style: 'color:var(--muted);font-size:12px;margin-top:4px', text: t('settings.followNote') })))));

  // --------------------------------------------------------- diagnostica
  const diagSeen = h('span');
  const diagUnknown = h('span');
  const resetBtn = h('button', { class: 'ghost', text: t('settings.reset') });
  resetBtn.onclick = () => { store.seenIndices.clear(); updateDiag(); };
  el.append(h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t('settings.diagnostics') }),
    h('div', { class: 'card' },
      h('p', { style: 'color:var(--muted);font-size:12.5px;margin:0 0 10px', text: t('settings.diagHint') }),
      h('dl', { class: 'kv' },
        h('dt', { text: t('settings.seen') }), h('dd', {}, diagSeen),
        h('dt', { text: t('settings.notInLayout') }), h('dd', {}, diagUnknown)),
      resetBtn)));

  function updateDiag() {
    const total = layout.MAGNETIC_KEYS.length;
    diagSeen.textContent = t('settings.seenKeys', { n: store.seenIndices.size, total });
    const outside = [...store.seenIndices].filter((i) => !layout.KEY_BY_INDEX.has(i));
    diagUnknown.textContent = outside.length ? outside.join(', ') : unknown();
  }
  // Gli eventi di profondità non scatterano update(): si aggiorna qui.
  const offDepth = store.on('depth', updateDiag);

  // ---------------------------------------------------------------- info
  el.append(h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t('settings.info') }),
    h('div', { class: 'card' },
      h('dl', { class: 'kv' },
        h('dt', { text: t('settings.logFile') }),
        h('dd', {}, h('code', { text: '~/.cache/only-dich/web-traffic.jsonl' }))))));

  // ------------------------------------------------------------- update
  function update() {
    dev.refresh();
    for (const fn of refreshers) fn();
    for (const [l, chip] of langChips) chip.classList.toggle('active', getLang() === l);
    ledCb.checked = !!kb.ledPreview;
    followCb.checked = localStorage.getItem('m1ui.followPress') === '1';
    updateDiag();
  }

  update();
  return { update, destroy() { offDepth(); } };
}
