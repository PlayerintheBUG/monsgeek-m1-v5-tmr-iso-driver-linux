// Pannello "Impostazioni". Fase 1: Dispositivo e Tastiera sono in SOLA LETTURA
// (le scritture 0x03/0x06/0x09/0x11/0x17 non sono verificate, PROTOCOLLO.md).
// Solo le preferenze dell'interfaccia (localStorage) hanno effetto immediato.

import { addStrings, setLang, getLang } from '../i18n.js';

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
    debounce: 'Debounce',
    os: 'Sistema operativo',
    osName: { 0: 'Windows', 1: 'macOS', 2: 'iOS', 3: 'Android' },
    fnIndex: 'Indice Fn',
    antiMistouch: 'Anti-pressione accidentale',
    wasdSwap: 'Scambio WASD/frecce',
    rtStab: 'RT stab',
    sleep: 'Spegnimento BT / 2.4G (minuti)',
    autoOs: 'Auto OS',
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
    debounce: 'Debounce',
    os: 'Operating system',
    osName: { 0: 'Windows', 1: 'macOS', 2: 'iOS', 3: 'Android' },
    fnIndex: 'Fn index',
    antiMistouch: 'Anti-mistouch',
    wasdSwap: 'WASD/arrows swap',
    rtStab: 'RT stab',
    sleep: 'Sleep BT / 2.4G (minutes)',
    autoOs: 'Auto OS',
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
  const { store, t, kb, layout } = ctx;
  const unknown = () => t('common.unknown');
  const val = (v) => (v === null || v === undefined ? unknown() : String(v));
  const bool = (v) => (v === null || v === undefined ? unknown() : t(v ? 'common.on' : 'common.off'));

  el.append(h('div', { style: 'display:flex;align-items:center;gap:10px' },
    h('h2', { text: t('settings.title') }),
    h('span', { class: 'badge', text: t('common.readOnly') })));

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
  ]);
  el.append(dev.sec);

  // ----------------------------------------------------------- tastiera
  const settings = () => store.device.settings;
  const kbOption = () => settings().kbOption;
  const kbSection = kvSection('settings.keyboard', [
    {
      label: t('settings.pollRate'),
      get: () => { const v = settings().reportRate; return v == null ? unknown() : `${v} ${t('unit.hz')}`; },
    },
    { label: t('settings.debounce'), get: () => val(settings().debounce) },
    {
      label: t('settings.os'),
      get: () => { const o = kbOption(); return o?.os != null ? t(`settings.osName.${o.os}`) : unknown(); },
    },
    { label: t('settings.fnIndex'), get: () => (kbOption() ? val(kbOption().fnIndex) : unknown()) },
    { label: t('settings.antiMistouch'), get: () => bool(kbOption()?.antiMistouch) },
    { label: t('settings.wasdSwap'), get: () => bool(kbOption()?.wasdSwap) },
    { label: t('settings.rtStab'), get: () => (kbOption() ? val(kbOption().rtStab) : unknown()) },
    {
      label: t('settings.sleep'),
      get: () => {
        const s = settings().sleep;
        return s ? `${Math.round(s.bt / 60)} / ${Math.round(s.wireless24g / 60)}` : unknown();
      },
    },
    { label: t('settings.autoOs'), get: () => bool(settings().autoOs) },
  ], 'common.phase2');
  el.append(kbSection.sec);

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
    kbSection.refresh();
    for (const [l, chip] of langChips) chip.classList.toggle('active', getLang() === l);
    ledCb.checked = !!kb.ledPreview;
    followCb.checked = localStorage.getItem('m1ui.followPress') === '1';
    updateDiag();
  }

  update();
  return { update, destroy() { offDepth(); } };
}
