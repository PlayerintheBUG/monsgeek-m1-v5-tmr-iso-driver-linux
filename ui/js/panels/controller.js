// Pannello "Controller": la tastiera diventa un controller Xbox virtuale (WASD
// = stick analogico). L'interfaccia parla SOLO con ControllerStore
// (js/controller-store.js), che a sua volta parla col driver via WebSocket:
// nessun comando diretto, niente bozza né Applica. All'apertura passa alla
// vista 3D 'pad' (i tasti colorati per controllo assegnato), alla chiusura
// riparte dalla vista precedente.
//
// Regole: update() e gli eventi 'state' (fino a 30/s) aggiornano i nodi
// esistenti SENZA ricostruire il DOM e senza togliere il focus agli slider;
// destroy() toglie ogni listener e timer; niente innerHTML con dati variabili.

import { addStrings } from '../i18n.js';
import { createPad, controlOf, PAD_COLORS } from '../pad.js';
import { createCurve, createScope, createTravel, inverse, mouseCurve, responseCurve, travelOf } from '../scope.js';

addStrings('it', {
  controller: {
    title: 'Controller',
    profile: 'Profilo',
    reachHelp: 'Cerchio tratteggiato = punto più lontano dell\'ultimo movimento.',
    scopeHelp: 'Trascina i cerchi: giallo = zona morta, verde = corsa massima.',
    defaults: 'Valori predefiniti',
    axisStick: 'stick',
    axisSpeed: 'velocità del mouse',
    axisTravel: 'corsa del tasto',
    pageKeys: 'Tasti',
    lead: 'WASD diventa uno stick analogico: i giochi vedono un controller Xbox.',
    escHold: 'Tieni premuto Esc 2 secondi per spegnerlo da qualunque schermata.',
    status: { off: 'Spento', starting: 'Avvio…', active: 'Attivo', waiting: 'In attesa della tastiera', error: 'Errore' },
    updateDriver: 'Aggiorna il driver: questa versione non supporta il controller.',
    assignHelp: 'Clicca un controllo, poi premi un tasto.',
    pickPrompt: 'Premi il tasto per {control}, o cliccalo sul modello 3D',
    names: {
      stick: 'stick sinistro', stick_up: 'stick su', stick_down: 'stick giù', stick_left: 'stick a sinistra', stick_right: 'stick a destra',
      dpad_up: 'croce su', dpad_down: 'croce giù', dpad_left: 'croce a sinistra', dpad_right: 'croce a destra',
      Guide: 'Home', LS: 'L3', RS: 'R3', mouse_toggle: 'catturare il mouse',
    },
    remove: 'Togli',
    cancel: 'Annulla',
    fnNotAssignable: 'Il tasto Fn non è assegnabile.',
    silence: 'Zittisci i tasti assegnati',
    silenceHelp: 'Non scrivono finché il controller è acceso.',
    silencedNow: 'Zitti adesso: {n}.',
    silenceStuck: 'Se un tasto resta muto, cambia la luminosità con Fn+↑ o Fn+↓.',
    stickOnly: 'Solo stick',
    stickOnlyHelp: 'Ignora pulsanti, trigger e croce.',
    stickTitle: 'Stick sinistro',
    deadzone: 'Zona morta',
    maxTravel: 'Corsa massima',
    curve: 'Curva',
    curveLinear: 'Lineare',
    curveEaseIn: 'Morbida',
    curveEaseOut: 'Reattiva',
    curveGamma: 'Gamma',
    smoothing: 'Smoothing',
    fullDiagonals: 'Diagonali piene',
    pressPoint: 'Punto di pressione dei pulsanti',
    mouseTitle: 'Mouse → stick destro',
    capture: 'Cattura il mouse',
    release: 'Libera il mouse',
    escReleases: 'Esc lo libera sempre.',
    mouseError: 'Mouse non disponibile: forse lo usa un altro programma.',
    toggleKey: 'Tasto per catturare/liberare',
    mouseLeft: 'Sinistro',
    mouseRight: 'Destro',
    mouseMiddle: 'Centrale',
    none: '—',
    sensitivity: 'Sensibilità',
    sensitivityHelp: 'più alto = meno sensibile',
    invertY: 'Inverti Y',
    reactivity: 'Reattività',
    hold: 'Tenuta',
    returnCenter: 'Ritorno al centro',
    filter: 'Filtro',
    stabilizer: 'Stabilizzatore',
    new: 'Nuovo',
    newName: 'Profilo',
    copySuffix: 'copia',
    duplicate: 'Duplica',
    rename: 'Rinomina',
    removeProfile: 'Elimina',
    renamePrompt: 'Nuovo nome del profilo:',
    removeConfirm: 'Eliminare il profilo "{name}"?',
    gamesTitle: 'Cosa vedono i giochi',
    noGamepad: 'Accendi il controller e premi un pulsante per vederlo qui.',
    axes: 'assi',
  },
});
addStrings('en', {
  controller: {
    title: 'Controller',
    profile: 'Profile',
    reachHelp: 'Dashed circle = farthest point of the last movement.',
    scopeHelp: 'Drag the circles: yellow = dead zone, green = max travel.',
    defaults: 'Defaults',
    axisStick: 'stick',
    axisSpeed: 'mouse speed',
    axisTravel: 'key travel',
    pageKeys: 'Keys',
    lead: 'WASD becomes an analog stick: games see an Xbox controller.',
    escHold: 'Hold Esc for 2 seconds to turn it off from any screen.',
    status: { off: 'Off', starting: 'Starting…', active: 'Active', waiting: 'Waiting for the keyboard', error: 'Error' },
    updateDriver: 'Update the driver: this version does not support the controller.',
    assignHelp: 'Click a control, then press a key.',
    pickPrompt: 'Press the key for {control}, or click it on the 3D model',
    names: {
      stick: 'left stick', stick_up: 'stick up', stick_down: 'stick down', stick_left: 'stick left', stick_right: 'stick right',
      dpad_up: 'd-pad up', dpad_down: 'd-pad down', dpad_left: 'd-pad left', dpad_right: 'd-pad right',
      Guide: 'Home', LS: 'L3', RS: 'R3', mouse_toggle: 'capturing the mouse',
    },
    remove: 'Remove',
    cancel: 'Cancel',
    fnNotAssignable: 'The Fn key cannot be assigned.',
    silence: 'Mute assigned keys',
    silenceHelp: 'They do not type while the controller is on.',
    silencedNow: 'Muted now: {n}.',
    silenceStuck: 'If a key stays mute, change the brightness with Fn+↑ or Fn+↓.',
    stickOnly: 'Stick only',
    stickOnlyHelp: 'Ignore buttons, triggers and d-pad.',
    stickTitle: 'Left stick',
    deadzone: 'Dead zone',
    maxTravel: 'Max travel',
    curve: 'Curve',
    curveLinear: 'Linear',
    curveEaseIn: 'Soft',
    curveEaseOut: 'Reactive',
    curveGamma: 'Gamma',
    smoothing: 'Smoothing',
    fullDiagonals: 'Full diagonals',
    pressPoint: 'Button press point',
    mouseTitle: 'Mouse → right stick',
    capture: 'Capture the mouse',
    release: 'Release the mouse',
    escReleases: 'Esc always releases it.',
    mouseError: 'Mouse not available: another program may be using it.',
    toggleKey: 'Key to capture/release',
    mouseLeft: 'Left',
    mouseRight: 'Right',
    mouseMiddle: 'Middle',
    none: '—',
    sensitivity: 'Sensitivity',
    sensitivityHelp: 'higher = less sensitive',
    invertY: 'Invert Y',
    reactivity: 'Reactivity',
    hold: 'Hold',
    returnCenter: 'Return to center',
    filter: 'Filter',
    stabilizer: 'Stabilizer',
    new: 'New',
    newName: 'Profile',
    copySuffix: 'copy',
    duplicate: 'Duplicate',
    rename: 'Rename',
    removeProfile: 'Delete',
    renamePrompt: 'New profile name:',
    removeConfirm: 'Delete profile "{name}"?',
    gamesTitle: 'What the games see',
    noGamepad: 'Turn on the controller and press a button to see it here.',
    axes: 'axes',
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

// Nomi dei pulsanti nel mapping "standard" di navigator.getGamepads().
const STD_BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'Guide', 'LS', 'RS', '↑', '↓', '←', '→'];
// Opzioni dei pulsanti del mouse: nessuno, LT/RT, tutti i pulsanti.
const MOUSE_BUTTON_OPTS = ['', 'LT', 'RT', 'A', 'B', 'X', 'Y', 'LB', 'RB', 'Back', 'Start', 'Guide', 'LS', 'RS', 'P1', 'P2', 'P3', 'P4'];


export function mount(el, ctx) {
  const { store, controller, t, toast, layout, setView, getView } = ctx;

  // Vista 3D 'pad' all'apertura; alla chiusura si riparte da quella di prima.
  const prevView = getView();
  if (prevView !== 'pad') setView('pad', { persist: false });

  const cleanups = [];
  function on(target, ev, fn, opts) {
    target.addEventListener(ev, fn, opts);
    cleanups.push(() => target.removeEventListener(ev, fn, opts));
  }
  const offs = [];
  const off = (fn) => offs.push(fn);

  const keyLabel = (i) => (i == null ? '—' : layout.KEY_BY_INDEX.get(i)?.label ?? `#${i}`);

  // ------------------------------------------------------------- testata
  const powerInput = h('input', { type: 'checkbox' });
  const powerState = h('em');
  let switching = false; // accensione o spegnimento in corso
  on(powerInput, 'change', async () => {
    switching = true;
    updateLive();
    try {
      await controller.setPower(powerInput.checked);
    } catch (e) {
      toast(e.message, 'bad', 6000);
    }
    switching = false;
    updateLive(); // se è fallita l'interruttore torna com'era
  });
  const powerToggle = h('label', { class: 'toggle controller-power' },
    powerInput, h('span'), powerState);
  const lead = h('span', { class: 'controller-help controller-lead' });

  // Tre pagine in poco spazio, invece di una lunga da scorrere. A tutta
  // larghezza: l'ispettore del singolo tasto qui non serve.
  const lower = el.parentElement;
  lower?.classList.add('wide');
  const pages = {};
  let page = null;
  const pageTabs = h('div', { class: 'segmented controller-pages', role: 'tablist' });
  for (const [id, key] of [['keys', 'pageKeys'], ['stick', 'stickTitle'], ['mouse', 'mouseTitle']]) {
    const tab = h('button', { role: 'tab', text: t(`controller.${key}`) });
    tab.onclick = () => showPage(id);
    pageTabs.append(tab);
    pages[id] = { tab, body: h('div', { class: `controller-page page-${id}` }) };
  }
  function showPage(id) {
    page = id;
    try { localStorage.setItem('m1ui.controllerPage', id); } catch { /* archivio non disponibile */ }
    for (const [k, p] of Object.entries(pages)) {
      p.tab.classList.toggle('active', k === id);
      p.tab.setAttribute('aria-selected', String(k === id));
      p.body.hidden = k !== id;
    }
    updateLive();
  }
  const profileBox = h('div', { class: 'controller-profile' });
  el.append(h('div', { class: 'controller-head' }, pageTabs, profileBox, lead, powerToggle));
  const unavailableNotice = h('div', { class: 'notice', text: t('controller.updateDriver') });
  el.append(unavailableNotice);

  // -------------------------------------------------------- assegnazioni
  const pickText = h('span');
  const pickStep = h('span', { class: 'badge' });
  const removeBtn = h('button', { class: 'ghost', text: t('controller.remove') });
  const cancelBtn = h('button', { class: 'ghost', text: t('controller.cancel') });
  const pickBox = h('div', { class: 'notice controller-pick', style: 'display:none' },
    pickText, pickStep, h('div', { class: 'chips' }, removeBtn, cancelBtn));

  // Macchina a stati dell'assegnazione: pick = { queue, step }.
  // 'stick' sul pad avvia 4 passi, nell'ordine di W A S D.
  let pick = null;
  let waitRelease = null; // indice del tasto appena assegnato: aspettiamo < 0.3 mm
  let pressedAtStart = new Set(); // tasti premuti all'inizio dell'ascolto
  let pickCapture = false;

  function currentControl() { return pick ? pick.queue[pick.step] : null; }
  function nameOf(id) {
    const key = `controller.names.${id}`;
    const name = t(key);
    return name === key ? id : name;
  }

  function renderPick() {
    if (!pick) { pickBox.style.display = 'none'; return; }
    pickText.textContent = t('controller.pickPrompt', { control: nameOf(currentControl()) });
    pickStep.textContent = pick.queue.length > 1 ? `${pick.step + 1}/${pick.queue.length}` : '';
    pickBox.style.display = '';
  }

  // Blocca i keydown della pagina durante l'ascolto: Spazio/Tab/Invio non
  // azionano altro. Esc (tastiera del PC) annulla.
  function onPickKeydown(e) {
    if (!pick) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') endPick();
  }
  function addCapture() {
    if (pickCapture) return;
    pickCapture = true;
    window.addEventListener('keydown', onPickKeydown, true);
  }
  function removeCapture() {
    if (!pickCapture) return;
    pickCapture = false;
    window.removeEventListener('keydown', onPickKeydown, true);
  }

  function startPick(id) {
    if (!controller.available || !controller.profile) return;
    pick = { queue: id === 'stick' ? ['stick_up', 'stick_left', 'stick_down', 'stick_right'] : [id], step: 0 };
    pressedAtStart = new Set();
    for (let i = 0; i < 128; i++) if (store.depth[i] >= 0.3) pressedAtStart.add(i);
    waitRelease = null;
    addCapture();
    updateLive();
  }

  function endPick() {
    pick = null;
    waitRelease = null;
    removeCapture();
    updateLive();
  }

  /** Assegna (o toglie, con null) il controllo corrente e passa al prossimo. */
  function assignPicked(index) {
    controller.assign(currentControl(), index);
    // Scelto dal modello 3D il tasto è già a riposo: nessun rilascio da aspettare.
    waitRelease = index != null && store.depth[index] >= 0.3 ? index : null;
    pick.step++;
    if (pick.step >= pick.queue.length) endPick();
    else updateLive();
  }

  function onKeyPicked(index) {
    if (!pick) return;
    if (index === 0) { endPick(); return; } // Esc annulla
    if (index === 65) { toast(t('controller.fnNotAssignable'), 'warn', 2500); return; } // Fn non assegnabile
    assignPicked(index);
  }

  removeBtn.onclick = () => { if (pick) assignPicked(null); };
  cancelBtn.onclick = () => endPick();

  // Lo stick destro porta alla pagina del mouse: lì si regola tutto.
  const pad = createPad({ onPick: (id) => (id === 'mouse_toggle' ? showPage('mouse') : startPick(id)), nameOf });
  // La richiesta resta in vista anche scorrendo (il tasto del mouse è più giù).
  el.append(pickBox, ...Object.values(pages).map((p) => p.body));

  // Riconoscimento del tasto: (a) profondità live, (b) clic sul modello 3D.
  off(store.on('depth', (keys) => {
    if (!pick) return;
    if (waitRelease != null) {
      if (store.depth[waitRelease] < 0.3) waitRelease = null;
      return; // fra un passo e l'altro aspetta che il tasto si rilassi
    }
    for (const [k] of keys) {
      if (k > 127 || pressedAtStart.has(k)) continue;
      if (store.depth[k] > 1.0) { onKeyPicked(k); break; } // il primo che supera 1.0 mm
    }
  }));
  off(store.on('selection', () => {
    if (!pick || waitRelease != null || store.selection.size !== 1) return;
    onKeyPicked([...store.selection][0]);
  }));

  // Due interruttori
  const silenceHelp = h('div', { class: 'controller-help', title: t('controller.silenceStuck') });
  const silenceInput = h('input', { type: 'checkbox' });
  on(silenceInput, 'change', () => controller.update((p) => { p.silence = silenceInput.checked; }));
  const stickOnlyInput = h('input', { type: 'checkbox' });
  on(stickOnlyInput, 'change', () => controller.update((p) => { p.stick_only = stickOnlyInput.checked; }));
  const miniLeft = createScope({ color: PAD_COLORS.stick, label: t('controller.stickTitle') });
  const miniRight = createScope({ color: PAD_COLORS.mouse, label: t('controller.mouseTitle') });
  const mini = (scope, id, key) => {
    const b = h('button', { class: 'controller-mini', title: t(`controller.${key}`) }, scope.el);
    b.onclick = () => showPage(id);
    return b;
  };
  const liveBox = h('div', { class: 'card controller-col' },
    h('div', { class: 'controller-minis' }, mini(miniLeft, 'stick', 'stickTitle'), mini(miniRight, 'mouse', 'mouseTitle')));
  pages.keys.body.append(
    h('div', { class: 'card' }, pad.el),
    h('div', { class: 'card controller-col' },
      h('div', { class: 'controller-help', text: t('controller.assignHelp') }),
      h('div', {},
        h('label', { class: 'toggle' }, silenceInput, h('span'), h('em', { text: t('controller.silence') })),
        silenceHelp),
      h('div', {},
        h('label', { class: 'toggle' }, stickOnlyInput, h('span'), h('em', { text: t('controller.stickOnly') })),
        h('div', { class: 'controller-help', text: t('controller.stickOnlyHelp') }))),
    liveBox);

  // --------------------------------------------------------- slider generici
  const sliders = [];
  function makeSlider(labelKey, get, set, min, max, step, format, helpKey) {
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
    // Si può anche scrivere il numero, non solo trascinare.
    const value = h('input', { class: 'field-value field-edit', type: 'text', inputmode: 'decimal', 'aria-label': t(labelKey) });
    const fill = () => input.style.setProperty('--p', `${((Number(input.value) - min) / (max - min)) * 100}%`);
    on(input, 'input', () => {
      const v = Number(input.value);
      value.value = format(v);
      fill();
      set(v);
    });
    on(value, 'focus', () => value.select());
    on(value, 'keydown', (e) => { if (e.key === 'Enter') value.blur(); });
    on(value, 'change', () => {
      const v = parseFloat(value.value.replace(',', '.'));
      if (Number.isFinite(v)) {
        input.value = String(v); // l'input la riporta nei limiti
        set(Number(input.value));
      }
      value.value = format(Number(input.value));
      fill();
    });
    fill();
    const sl = { input, value, fill, get, format };
    sliders.push(sl);
    return h('div', { class: 'field' },
      h('div', { class: 'field-head' },
        h('span', { class: 'field-label', text: t(labelKey) }, helpKey ? h('small', { text: t(helpKey) }) : null), value),
      input);
  }
  function refreshSliders(profile) {
    for (const sl of sliders) {
      sl.input.disabled = !profile;
      if (!profile || document.activeElement === sl.input || document.activeElement === sl.value) continue;
      sl.input.value = String(sl.get(profile));
      sl.value.value = sl.format(Number(sl.input.value));
      sl.fill();
    }
  }

  const pct = (v) => `${Math.round(v)} %`;
  const mm = (v) => `${Number(v).toFixed(2)} mm`;
  const ms = (v) => `${Math.round(v)} ms`;

  // ------------------------------------------------------- stick sinistro
  const scopeL = createScope({
    color: PAD_COLORS.stick,
    label: t('controller.stickTitle'),
    onChange: ({ deadzone, saturation }) => controller.update((p) => {
      const r = (p.response ??= {});
      r.deadzone = deadzone;
      r.saturation = saturation;
    }),
  });
  const curveChips = [
    ['linear', 'curveLinear'], ['ease_in', 'curveEaseIn'], ['ease_out', 'curveEaseOut'], ['gamma', 'curveGamma'],
  ].map(([v, key]) => {
    const c = h('button', { class: 'chip', text: t(`controller.${key}`) });
    c.onclick = () => controller.update((p) => { (p.response ??= {}).curve = v; });
    return { v, c };
  });
  const gammaSlider = makeSlider('controller.curveGamma',
    (p) => Math.round((p.response?.gamma ?? 1) * 100) / 100,
    (v) => controller.update((p) => { (p.response ??= {}).gamma = v; }),
    0.2, 4, 0.05, (v) => String(v));
  const squareInput = h('input', { type: 'checkbox' });
  on(squareInput, 'change', () => controller.update((p) => { (p.response ??= {}).square = squareInput.checked; }));

  const curveL = createCurve({ color: PAD_COLORS.stick, xLabel: t('controller.axisTravel'), yLabel: t('controller.axisStick') });
  const travel = createTravel({ color: PAD_COLORS.stick });
  const chipsField = (key, chips) => h('div', { class: 'controller-wide controller-chips' },
    h('span', { class: 'field-label', text: t(`controller.${key}`) }),
    h('div', { class: 'chips' }, ...chips.map((x) => x.c)));
  // Campi assenti = valori predefiniti: li completa il driver.
  const defaultsBtn = (reset) => {
    const b = h('button', { class: 'ghost controller-defaults', text: t('controller.defaults') });
    b.onclick = () => controller.update(reset);
    return b;
  };
  pages.stick.body.append(
    h('div', { class: 'card controller-scope', title: t('controller.scopeHelp') }, scopeL.el),
    h('div', { class: 'card controller-col' }, travel.el, curveL.el),
    h('div', { class: 'card controller-tune' },
      makeSlider('controller.deadzone',
        (p) => Math.round((p.response?.deadzone ?? 0) * 100),
        (v) => controller.update((p) => { (p.response ??= {}).deadzone = v / 100; }),
        0, 40, 1, pct),
      makeSlider('controller.maxTravel',
        (p) => Math.round((p.response?.saturation ?? 1) * 100),
        (v) => controller.update((p) => { (p.response ??= {}).saturation = v / 100; }),
        50, 100, 1, pct),
      makeSlider('controller.smoothing',
        (p) => p.response?.smoothing_ms ?? 0,
        (v) => controller.update((p) => { (p.response ??= {}).smoothing_ms = v; }),
        0, 60, 1, ms),
      makeSlider('controller.pressPoint',
        (p) => Math.round((p.press_mm ?? 2) * 100) / 100,
        (v) => controller.update((p) => { p.press_mm = v; p.release_mm = Math.round(v * 0.75 * 100) / 100; }),
        0.1, 3, 0.05, mm),
      chipsField('curve', curveChips),
      gammaSlider,
      h('label', { class: 'toggle' }, squareInput, h('span'), h('em', { text: t('controller.fullDiagonals') })),
      defaultsBtn((p) => { p.response = {}; }),
      h('div', { class: 'controller-help controller-wide', text: `${t('controller.scopeHelp')} ${t('controller.reachHelp')}` })));

  // ---------------------------------------------------- mouse → stick destro
  const mouseHelp = h('span', { class: 'controller-help' });
  const mouseBtn = h('button', { class: 'ghost' });
  mouseBtn.onclick = () => {
    controller.setMouse(!(controller.state?.mouse === 'captured'))
      .catch((e) => toast(e.message, 'bad', 6000));
  };
  const toggleKeyChip = h('button', { class: 'chip', style: 'justify-self:start;min-width:90px' });
  toggleKeyChip.onclick = () => startPick('mouse_toggle');

  const mouseSelects = [];
  function mouseButtonSelect(field, labelKey) {
    const sel = h('select');
    for (const v of MOUSE_BUTTON_OPTS) {
      sel.append(h('option', { value: v, text: v === '' ? t('controller.none') : v }));
    }
    on(sel, 'change', () => controller.update((p) => {
      const m = (p.mouse ??= {});
      const b = (m.buttons ??= {});
      b[field] = sel.value || null;
    }));
    mouseSelects.push({ sel, field });
    return h('div', { class: 'field' },
      h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t(labelKey) })),
      sel);
  }

  const invertYInput = h('input', { type: 'checkbox' });
  on(invertYInput, 'change', () => controller.update((p) => { (p.mouse ??= {}).invert_y = invertYInput.checked; }));
  const mouseCurveChips = [
    ['linear', 'curveLinear'], ['ease_in', 'curveEaseIn'], ['ease_out', 'curveEaseOut'], ['gamma', 'curveGamma'],
  ].map(([v, key]) => {
    const c = h('button', { class: 'chip', text: t(`controller.${key}`) });
    c.onclick = () => controller.update((p) => { (p.mouse ??= {}).curve = v; });
    return { v, c };
  });

  const setMouseParam = (field) => (v) => controller.update((p) => { (p.mouse ??= {})[field] = v; });
  const whole = (v) => String(Math.round(v));
  const mouseGamma = makeSlider('controller.curveGamma', (p) => Math.round((p.mouse?.gamma ?? 1) * 100) / 100,
    setMouseParam('gamma'), 0.2, 4, 0.05, String);
  const scopeR = createScope({ color: PAD_COLORS.mouse, label: t('controller.mouseTitle') });
  const curveR = createCurve({ color: PAD_COLORS.mouse, xLabel: t('controller.axisSpeed'), yLabel: t('controller.axisStick') });
  pages.mouse.body.append(
    h('div', { class: 'card controller-scope', title: t('controller.reachHelp') }, scopeR.el),
    h('div', { class: 'card controller-col' },
      h('div', { class: 'chips', style: 'align-items:center' }, mouseBtn, mouseHelp),
      h('div', { class: 'field-head', style: 'align-items:center' },
        h('span', { class: 'field-label', text: t('controller.toggleKey') }), toggleKeyChip),
      h('div', { class: 'controller-mbtns' },
        mouseButtonSelect('left', 'controller.mouseLeft'),
        mouseButtonSelect('middle', 'controller.mouseMiddle'),
        mouseButtonSelect('right', 'controller.mouseRight')),
      curveR.el),
    h('div', { class: 'card controller-tune' },
      makeSlider('controller.sensitivity', (p) => p.mouse?.vmax ?? 3500, setMouseParam('vmax'), 200, 20000, 100, whole, 'controller.sensitivityHelp'),
      makeSlider('controller.deadzone', (p) => p.mouse?.deadzone ?? 30, setMouseParam('deadzone'), 0, 500, 1, whole),
      makeSlider('controller.reactivity', (p) => p.mouse?.smoothing_ms ?? 40, setMouseParam('smoothing_ms'), 5, 300, 1, ms),
      makeSlider('controller.hold', (p) => p.mouse?.hold_ms ?? 50, setMouseParam('hold_ms'), 0, 300, 1, ms),
      makeSlider('controller.returnCenter', (p) => p.mouse?.decay_ms ?? 120, setMouseParam('decay_ms'), 20, 1000, 10, ms),
      makeSlider('controller.filter', (p) => Math.round((p.mouse?.denoise ?? 0) * 100) / 100, setMouseParam('denoise'), 0, 0.95, 0.05, String),
      makeSlider('controller.stabilizer', (p) => Math.round((p.mouse?.stabilize ?? 0) * 100) / 100, setMouseParam('stabilize'), 0, 0.95, 0.05, String),
      chipsField('curve', mouseCurveChips),
      mouseGamma,
      h('label', { class: 'toggle' }, invertYInput, h('span'), h('em', { text: t('controller.invertY') })),
      defaultsBtn((p) => { p.mouse = { buttons: p.mouse?.buttons, toggle_key: p.mouse?.toggle_key }; })));

  // ---------------------------------------------------------------- profili
  const profileSelect = h('select', { 'aria-label': t('controller.profile') });
  on(profileSelect, 'change', () => controller.selectProfile(profileSelect.value));
  const newBtn = h('button', { class: 'ghost icon', text: '+', title: t('controller.new'), 'aria-label': t('controller.new') });
  newBtn.onclick = () => controller.addProfile(t('controller.newName'));
  const dupBtn = h('button', { class: 'ghost icon', text: '⧉', title: t('controller.duplicate'), 'aria-label': t('controller.duplicate') });
  dupBtn.onclick = () => controller.duplicateProfile(t('controller.copySuffix'));
  const renameBtn = h('button', { class: 'ghost icon', text: '✎', title: t('controller.rename'), 'aria-label': t('controller.rename') });
  renameBtn.onclick = () => {
    const name = prompt(t('controller.renamePrompt'), controller.profile?.name ?? '');
    if (name) controller.renameProfile(name);
  };
  const removeProfileBtn = h('button', { class: 'ghost icon', text: '✕', title: t('controller.removeProfile'), 'aria-label': t('controller.removeProfile') });
  removeProfileBtn.onclick = () => {
    const p = controller.profile;
    if (p && confirm(t('controller.removeConfirm', { name: p.name }))) controller.removeProfile();
  };
  profileBox.append(profileSelect, newBtn, dupBtn, renameBtn, removeProfileBtn);

  let profilesSig = null;
  function refreshProfileChips() {
    const config = controller.config;
    const sig = config ? `${config.active}|${config.profiles.map((p) => `${p.id}:${p.name}`).join('|')}` : '';
    if (sig === profilesSig) return;
    profilesSig = sig;
    profileSelect.replaceChildren(...(config?.profiles ?? []).map((p) => h('option', { value: p.id, text: p.name })));
    profileSelect.value = config?.active ?? '';
    removeProfileBtn.disabled = !config || config.profiles.length <= 1;
  }

  // ------------------------------------------------------- cosa vedono i giochi
  // Riletto dal browser, come farebbe un gioco: conferma che il pad esiste.
  const gpAxes = h('div', { class: 'controller-help' });
  const gpButtons = h('div', { class: 'controller-gp-btns' });
  const gpEmpty = h('div', { class: 'controller-help', text: t('controller.noGamepad') });
  const gpBody = h('div', { style: 'display:none' }, gpAxes, gpButtons);
  liveBox.append(h('h3', { class: 'section-title', text: t('controller.gamesTitle') }), gpEmpty, gpBody);

  let gpSig = null;
  function renderGamepad() {
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
    // Solo il nostro pad: il browser elenca anche altre periferiche.
    const gp = [...pads].find((p) => p?.connected && /xbox 360|045e.*028e/i.test(p.id));
    gpEmpty.style.display = gp ? 'none' : '';
    gpBody.style.display = gp ? '' : 'none';
    if (!gp) { gpSig = null; return; }
    const std = gp.mapping === 'standard';
    gpAxes.textContent = `${t('controller.axes')}: ${(gp.axes ?? []).slice(0, 4).map((a) => a.toFixed(2)).join('  ')}`;
    const pressed = [];
    if (std) STD_BUTTONS.forEach((name, i) => { if (gp.buttons[i]?.pressed) pressed.push(name); });
    else (gp.buttons ?? []).forEach((b, i) => { if (b.pressed) pressed.push(String(i)); });
    const sig = `${std}|${pressed.join(',')}`;
    if (sig !== gpSig) {
      gpSig = sig;
      gpButtons.textContent = '';
      if (std) {
        for (const name of STD_BUTTONS) {
          gpButtons.append(h('span', { class: `badge${pressed.includes(name) ? ' accent' : ''}`, text: name }));
        }
      } else {
        for (const p of pressed) gpButtons.append(h('span', { class: 'badge accent', text: p }));
      }
    }
  }
  const gpTimer = setInterval(renderGamepad, 100);

  // --------------------------------------------------------------- update
  function statusText() {
    const st = controller.state;
    if (switching) return t('controller.status.starting');
    if (!st) return '—';
    return t(`controller.status.${st.status}`);
  }

  /** Stick e corsa dei tasti. Si vede solo la pagina aperta, ma il percorso si segue sempre. */
  const stickKeys = ['stick_up', 'stick_left', 'stick_down', 'stick_right'];
  function updateScopes() {
    const { profile, state } = controller;
    const response = profile?.response;
    const keys = stickKeys.map((id) => {
      const i = controlOf(profile, id);
      const mm = i == null ? 0 : store.depth[i] ?? 0;
      return { label: keyLabel(i), mm, t: travelOf(mm) };
    });
    const input = [keys[3].t - keys[1].t, keys[2].t - keys[0].t];
    const left = { response, out: state?.stick ?? [0, 0], input };
    const right = { out: state?.right ?? [0, 0] };
    miniLeft.update(left);
    miniRight.update(right);
    scopeL.update(left);
    scopeR.update(right);
    if (page === 'stick') {
      travel.update(keys, response);
      curveL.update((v) => responseCurve(v, response),
        keys.filter((k) => k.t > 0).map((k) => ({ x: k.t, y: responseCurve(k.t, response), text: k.label })));
    } else if (page === 'mouse') {
      const fn = (v) => mouseCurve(v, profile?.mouse);
      const y = Math.min(1, Math.max(Math.abs(right.out[0]), Math.abs(right.out[1])));
      curveR.update(fn, y > 0.01 ? [{ x: inverse(fn, y), y, text: `${Math.round(y * 100)}%` }] : []);
    }
  }
  off(store.on('depth', updateScopes));

  /** Ciò che cambia dal vivo, fino a 30 volte al secondo. */
  function updateLive() {
    const { profile, state } = controller;
    const on = !!state?.on;
    if (!switching) powerInput.checked = on;
    powerInput.disabled = !controller.available || switching;
    powerState.textContent = statusText();
    const failed = state?.status === 'error';
    lead.classList.toggle('bad', failed);
    lead.textContent = failed ? state.error : t(on ? 'controller.escHold' : 'controller.lead');
    lead.title = lead.textContent;
    renderPick();
    if (page === 'keys') pad.update({ profile, state, picking: pick ? { control: currentControl() } : null });
    updateScopes();
    silenceHelp.textContent = on && state.silenced
      ? `${t('controller.silenceHelp')} ${t('controller.silencedNow', { n: state.silenced })}` : t('controller.silenceHelp');
    mouseBtn.textContent = t(state?.mouse === 'captured' ? 'controller.release' : 'controller.capture');
    mouseBtn.disabled = !on;
    mouseHelp.textContent = t(state?.mouse === 'error' ? 'controller.mouseError' : 'controller.escReleases');
  }

  /** Tutto, quando cambia la configurazione. */
  function update() {
    const profile = controller.profile;
    unavailableNotice.style.display = controller.available ? 'none' : '';
    silenceInput.checked = !!profile?.silence;
    stickOnlyInput.checked = !!profile?.stick_only;
    squareInput.checked = !!profile?.response?.square;
    invertYInput.checked = !!profile?.mouse?.invert_y;
    refreshSliders(profile);
    for (const { v, c } of curveChips) c.classList.toggle('active', profile?.response?.curve === v);
    for (const { v, c } of mouseCurveChips) c.classList.toggle('active', profile?.mouse?.curve === v);
    gammaSlider.style.display = profile?.response?.curve === 'gamma' ? '' : 'none';
    mouseGamma.style.display = profile?.mouse?.curve === 'gamma' ? '' : 'none';
    toggleKeyChip.textContent = keyLabel(controlOf(profile, 'mouse_toggle'));
    for (const { sel, field } of mouseSelects) sel.value = profile?.mouse?.buttons?.[field] ?? '';
    refreshProfileChips();
    updateLive();
  }

  off(controller.on('change', update));
  off(controller.on('state', updateLive));
  off(controller.on('error', (msg) => toast(msg, 'bad', 6000)));

  let saved = null;
  try { saved = localStorage.getItem('m1ui.controllerPage'); } catch { /* archivio non disponibile */ }
  showPage(saved in pages ? saved : 'keys');
  update();
  renderGamepad();

  return {
    update,
    destroy() {
      endPick();
      lower?.classList.remove('wide');
      clearInterval(gpTimer);
      for (const fn of offs) fn();
      for (const fn of cleanups) fn();
      if (getView() === 'pad') setView(prevView, { persist: false });
    },
  };
}
