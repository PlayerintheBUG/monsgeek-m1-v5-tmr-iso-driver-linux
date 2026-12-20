// Pannello "Calibrazione": procedura guidata per la calibrazione della corsa.
// Il firmware misura per ogni tasto il valore magnetico a riposo e a tasto
// premuto fino in fondo e li salva in flash; da quel momento calcola la corsa
// da questi valori. La sequenza la esegue il DRIVER (op WebSocket
// calibration_start / calibration_finish / calibration_status, ui/API.md):
// start fa la fase a riposo (restMs ms, tasti da NON toccare) e ritorna quando
// la tastiera è nella fase "premuto"; finish chiude e salva. Non esiste un
// "annulla" senza salvataggio: i tasti non premuti abbastanza tengono il
// valore precedente. Le letture (0xE5, sola lettura) usano protocol.js:
// CAL_SUB.PROGRESS (corsa raggiunta, calibrato da CAL_DONE_THRESHOLD) e
// CAL_SUB.REST (valore a riposo corrente); il tipo switch è il sub 0xFC.
//
// Macchina a stati locale: intro → backup → rest → press → done | error.
// A mount riprende lo stato del driver: se la fase "premuto" è ancora aperta
// (es. pagina ricaricata) si entra direttamente in PRESS.

import { addStrings } from '../i18n.js';

addStrings('it', {
  calib: {
    title: 'Calibrazione',
    lead: 'Misura e salva in flash il valore magnetico di ogni tasto a riposo e a fondo corsa: da quel momento il firmware calcola la corsa da questi valori.',
    intro1: 'La calibrazione misura per ogni tasto il valore magnetico a riposo e a tasto premuto fino in fondo, e li salva nella tastiera.',
    intro2: 'La sequenza la esegue il driver, serve circa 2 minuti e cambia il comportamento di tutti i tasti. Puoi rifarla quando vuoi.',
    intro3: 'Durante la fase “premuto” i tasti premuti non devono finire in altre applicazioni: tieni il focus su questa pagina e premi un tasto alla volta.',
    notice: 'Non scollegare la tastiera durante la calibrazione.',
    restMapTitle: 'Valore magnetico attuale (a tasti rilasciati)',
    restMapLead: 'I tasti con un valore molto diverso dalla mediana (scarto maggiore di 250) sono evidenziati come sospetti.',
    suspectsTitle: 'Tasti sospetti',
    noSuspects: 'Nessun tasto sospetto: tutti i valori sono vicini alla mediana.',
    next: 'Avanti',
    notConnected: 'Connetti la tastiera per leggere il valore magnetico attuale.',
    backupTitle: 'Copia di sicurezza',
    backupLead: 'La tastiera non permette di rileggere la calibrazione salvata in flash; il ripristino completo si fa con il kit DFU. Prima di iniziare scarica una copia dei valori attuali.',
    backupBtn: 'Scarica copia dei valori attuali',
    backupDone: 'Copia scaricata: {name}',
    haveCopy: 'Ho già una copia',
    start: 'Inizia la calibrazione',
    countdown: 'Togli le mani dalla tastiera',
    restMeasuring: 'Misuro i tasti a riposo… non toccare la tastiera',
    pressWarning: 'Se esci da questa scheda la calibrazione resta aperta: torna qui per terminarla.',
    pressLead: 'Premi ogni tasto fino in fondo e tienilo giù per circa 1 secondo, uno alla volta. Diventa verde quando è fatto. Il tasto Win lascialo per ultimo: apre il menu del sistema e toglie lo stato attivo alla pagina (poi clicca di nuovo qui).',
    legendTodo: 'da fare',
    legendPartial: 'parziale',
    legendDone: 'fatto',
    pressProgress: '{done} di {total} tasti fatti',
    finishSave: 'Fine e salva',
    confirmFinish: 'Mancano {n} tasti: quelli non premuti abbastanza terranno il valore precedente. Salvare comunque?',
    doneTitle: 'Calibrazione salvata.',
    doneLead: 'Prova i tasti nella scheda Prestazioni (profondità live) per verificare la corsa.',
    restart: 'Ricomincia',
    waitRest: 'Calibrazione in corso (fase a riposo): attendere…',
    retry: 'Riprova',
    error: 'Calibrazione: {err}',
    readError: 'Lettura non riuscita: {err}',
    keyTitle: 'Indice {index} · {label}: {value}',
  },
});
addStrings('en', {
  calib: {
    title: 'Calibration',
    lead: 'Measures and saves to flash the magnetic value of each key at rest and at full travel: from then on the firmware computes travel from these values.',
    intro1: 'Calibration measures the magnetic value of each key at rest and with the key fully pressed, and saves them to the keyboard.',
    intro2: 'The driver runs the sequence, it takes about 2 minutes and changes the behavior of all keys. You can redo it anytime.',
    intro3: 'During the “press” phase pressed keys must not end up in other applications: keep focus on this page and press one key at a time.',
    notice: 'Do not unplug the keyboard during calibration.',
    restMapTitle: 'Current magnetic value (keys released)',
    restMapLead: 'Keys with a value very different from the median (deviation greater than 250) are highlighted as suspect.',
    suspectsTitle: 'Suspect keys',
    noSuspects: 'No suspect keys: all values are close to the median.',
    next: 'Next',
    notConnected: 'Connect the keyboard to read the current magnetic value.',
    backupTitle: 'Backup',
    backupLead: 'The keyboard does not allow reading back the calibration stored in flash; full restore is done with the DFU kit. Before starting, download a copy of the current values.',
    backupBtn: 'Download a copy of current values',
    backupDone: 'Copy downloaded: {name}',
    haveCopy: 'I already have a copy',
    start: 'Start calibration',
    countdown: 'Take your hands off the keyboard',
    restMeasuring: 'Measuring keys at rest… do not touch the keyboard',
    pressWarning: 'If you leave this tab the calibration stays open: come back here to finish it.',
    pressLead: 'Press each key fully and hold it down for about 1 second, one at a time. It turns green when done. Leave the Win key for last: it opens the system menu and takes focus away from this page (then click back here).',
    legendTodo: 'to do',
    legendPartial: 'partial',
    legendDone: 'done',
    pressProgress: '{done} of {total} keys done',
    finishSave: 'Finish and save',
    confirmFinish: '{n} keys are missing: keys not pressed enough will keep the previous value. Save anyway?',
    doneTitle: 'Calibration saved.',
    doneLead: 'Try the keys in the Performance tab (live depth) to check travel.',
    restart: 'Start over',
    waitRest: 'Calibration in progress (rest phase): please wait…',
    retry: 'Retry',
    error: 'Calibration: {err}',
    readError: 'Read failed: {err}',
    keyTitle: 'Index {index} · {label}: {value}',
  },
});

const REST_MS = 2500; // fase a riposo richiesta al driver
const POLL_MS = 300; // polling del progresso durante la fase "premuto"
const COUNTDOWN_S = 3; // conto alla rovescia prima di calibrationStart
const SUSPECT_DELTA = 250; // scarto dalla mediana per marcara un tasto sospetto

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

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// CSS locale del pannello (mini mappa e barra di avanzamento), come in lights.js.
function panelCss(board) {
  const maxW = Math.round((220 * board.width) / board.height);
  return `
.calib-map { position: relative; width: 100%; max-width: ${maxW}px; aspect-ratio: ${board.width} / ${board.height}; margin: 4px 0 10px; }
.calib-key { position: absolute; display: flex; align-items: center; justify-content: center; font-size: 9px; line-height: 1; overflow: hidden; white-space: nowrap; border: 1px solid var(--line); border-radius: 3px; background: var(--panel-2); color: var(--muted); }
.calib-key.suspect { border-color: var(--warn); color: var(--warn); background: rgba(251, 191, 36, .12); }
.calib-key.partial { border-color: var(--warn); color: var(--warn); background: rgba(251, 191, 36, .22); }
.calib-key.done { border-color: var(--good); color: var(--good); background: rgba(52, 211, 153, .22); }
.calib-bar { position: relative; height: 8px; width: 100%; max-width: ${maxW}px; border-radius: 4px; background: var(--panel-2); border: 1px solid var(--line); overflow: hidden; }
.calib-bar i { display: block; height: 100%; width: 0; background: var(--accent); transition: width 3.5s linear; }
.calib-count { font-size: 26px; font-weight: 700; color: var(--accent); }
`;
}

export function mount(el, ctx) {
  const { store, t, toast, P, layout } = ctx;

  const style = document.createElement('style');
  style.textContent = panelCss(layout.BOARD);
  el.append(style);

  const keys = layout.MAGNETIC_KEYS; // tutti i tasti magnetici (Fn incluso)
  const totalKeys = keys.length;

  // ------------------------------------------------------------- stato
  let phase = 'intro'; // intro | backup | rest | press | done | error | wait
  let destroyed = false;
  let backupDone = false;
  let errorStillPress = false;
  let errorText = '';
  let lastProgress = null; // 128 valori u16 della fase "premuto"
  let pollTimer = null;
  let pollBusy = false;
  let countdownTimer = null;
  let statusTimer = null;
  let captureOn = false;

  // Riferimenti agli elementi vivi della fase corrente.
  let nextBtn = null;
  let backupBtn = null;
  let startBtn = null;
  let haveCopyInput = null;
  let restCountEl = null;
  let restMsgEl = null;
  let restMeasureEl = null;
  let restBarEl = null;
  let pressEls = null;
  let pressCountEl = null;

  const body = h('div');
  el.append(h('h2', { text: t('calib.title') }));
  el.append(h('p', { class: 'lead', text: t('calib.lead') }));
  el.append(body);

  const section = (titleKey, ...children) => h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t(titleKey) }), ...children);

  // ------------------------------------------------------------- letture
  async function readRest() {
    return P.decCalibration(await ctx.api.queryAll(P.qCalibration(P.CAL_SUB.REST)));
  }
  async function readProgress() {
    return P.decCalibration(await ctx.api.queryAll(P.qCalibration(P.CAL_SUB.PROGRESS)));
  }
  async function readSwitchType() {
    return P.decMagnetism(0xFC, await ctx.api.queryAll(P.qMagnetismPages(0xFC)), 1);
  }

  // ------------------------------------------------------------ mini mappa
  function buildMap(values, suspects = new Set()) {
    const bw = layout.BOARD.width;
    const bh = layout.BOARD.height;
    const map = h('div', { class: 'calib-map' });
    const els = new Map();
    for (const k of keys) {
      const v = values ? values[k.index] : null;
      const el = h('div', {
        class: `calib-key${suspects.has(k.index) ? ' suspect' : ''}`,
        style: `left:${(k.x / bw) * 100}%;top:${(k.y / bh) * 100}%;width:${(k.w / bw) * 100}%;height:${(k.h / bh) * 100}%`,
        title: v == null
          ? `#${k.index} · ${k.label || k.code}`
          : t('calib.keyTitle', { index: k.index, label: k.label || k.code, value: v }),
        text: k.label || k.code,
      });
      els.set(k.index, el);
      map.append(el);
    }
    return { map, els };
  }

  // Fase "premuto": grigio = non ancora, giallo = parziale, verde = fatto.
  function paintKey(el, k, v) {
    const val = v ?? 0;
    el.classList.toggle('done', val >= P.CAL_DONE_THRESHOLD);
    el.classList.toggle('partial', val > 0 && val < P.CAL_DONE_THRESHOLD);
    el.title = t('calib.keyTitle', { index: k.index, label: k.label || k.code, value: val });
  }

  function analyzeRest(rest) {
    const med = median(keys.map((k) => rest[k.index] ?? 0));
    const suspects = keys.filter((k) => Math.abs((rest[k.index] ?? 0) - med) > SUSPECT_DELTA);
    return { med, suspects };
  }

  function countDone() {
    if (!lastProgress) return 0;
    return keys.filter((k) => (lastProgress[k.index] ?? 0) >= P.CAL_DONE_THRESHOLD).length;
  }

  function paintPress() {
    if (!pressEls) return;
    for (const k of keys) {
      const el = pressEls.get(k.index);
      if (el) paintKey(el, k, lastProgress?.[k.index]);
    }
    if (pressCountEl) {
      pressCountEl.textContent = t('calib.pressProgress', { done: countDone(), total: totalKeys });
    }
  }

  // ---------------------------------------------- cattura tasti in fase PRESS
  // keydown/keyup in fase di cattura: i tasti non raggiungono la pagina né le
  // scorciatoie globali di main.js (su window in bubbling). Esc incluso: è uno
  // dei tasti da calibrare e non deve chiudere niente.
  function onCapturedKey(e) {
    e.preventDefault();
    e.stopPropagation();
  }
  function onBeforeUnload(e) {
    e.preventDefault();
    e.returnValue = '';
  }
  function addCapture() {
    if (captureOn) return;
    captureOn = true;
    window.addEventListener('keydown', onCapturedKey, true);
    window.addEventListener('keyup', onCapturedKey, true);
    window.addEventListener('beforeunload', onBeforeUnload);
  }
  function removeCapture() {
    if (!captureOn) return;
    captureOn = false;
    window.removeEventListener('keydown', onCapturedKey, true);
    window.removeEventListener('keyup', onCapturedKey, true);
    window.removeEventListener('beforeunload', onBeforeUnload);
  }

  // ------------------------------------------------------------- polling
  function startPolling() {
    stopPolling();
    pollTimer = setInterval(pollProgress, POLL_MS);
    pollProgress();
  }
  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }
  async function pollProgress() {
    if (pollBusy || destroyed || phase !== 'press') return;
    pollBusy = true;
    try {
      // 0xFE è la profondità del momento: si tiene il massimo visto per tasto,
      // così un tasto resta verde dopo averlo rilasciato.
      const now = await readProgress();
      lastProgress = lastProgress ? now.map((v, i) => Math.max(v, lastProgress[i] ?? 0)) : now;
      if (!destroyed && phase === 'press') paintPress();
    } catch { /* lettura fallita: si riprova al giro dopo */ }
    finally { pollBusy = false; }
  }

  // ------------------------------------------------------------ transizioni
  function enterPress() {
    phase = 'press';
    lastProgress = null; // il massimo per tasto riparte da zero
    store.calibrating = true;
    addCapture();
    startPolling();
    render();
  }

  async function setError(e) {
    stopPolling();
    removeCapture();
    errorText = t('calib.error', { err: e.message });
    try {
      const s = await ctx.api.calibrationStatus();
      errorStillPress = s.phase === 'press' || s.phase === 'rest';
    } catch {
      errorStillPress = false;
    }
    store.calibrating = errorStillPress;
    if (destroyed) return;
    phase = 'error';
    render();
  }

  async function finishCalibration() {
    const done = countDone();
    if (done < totalKeys && !confirm(t('calib.confirmFinish', { n: totalKeys - done }))) return;
    stopPolling();
    removeCapture();
    try {
      await ctx.api.calibrationFinish();
      store.calibrating = false;
      lastProgress = null;
      pressEls = null;
      phase = 'done';
      render();
    } catch (e) {
      await setError(e);
    }
  }

  function startRest() {
    if (phase !== 'backup') return;
    phase = 'rest';
    render();
    let n = COUNTDOWN_S;
    countdownTimer = setInterval(() => {
      n -= 1;
      if (n <= 0) {
        clearInterval(countdownTimer);
        countdownTimer = null;
        beginRestMeasurement();
      } else if (restCountEl) {
        restCountEl.textContent = String(n);
      }
    }, 1000);
  }

  function beginRestMeasurement() {
    if (destroyed || phase !== 'rest') return;
    if (restCountEl) restCountEl.style.display = 'none';
    if (restMsgEl) restMsgEl.style.display = 'none';
    if (restMeasureEl) restMeasureEl.style.display = '';
    if (restBarEl) {
      restBarEl.style.display = '';
      const i = restBarEl.firstElementChild;
      i.style.transition = 'none';
      i.style.width = '0';
      void i.offsetWidth; // reflow: la transizione riparte da 0
      i.style.transition = '';
      i.style.width = '100%';
    }
    store.calibrating = true; // PRIMA della chiamata
    ctx.api.calibrationStart(REST_MS).then(() => {
      if (!destroyed) enterPress();
    }).catch((e) => {
      if (!destroyed) setError(e);
      else store.calibrating = false; // scheda chiusa: non bloccare Applica
    });
  }

  async function downloadBackup() {
    if (backupBtn) backupBtn.disabled = true;
    try {
      const rest = await readRest();
      const progress = await readProgress();
      const switchType = await readSwitchType();
      const data = {
        format: 'monsgeek-m1-calibrazione',
        version: 1,
        deviceId: store.info?.deviceId ?? null,
        fw: store.info?.fw ?? null,
        takenAt: new Date().toISOString(),
        rest, progress, switchType,
      };
      const stamp = data.takenAt.slice(0, 16).replace(/[:T]/g, '-');
      const name = `m1-calibrazione-${stamp}.json`;
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
      const a = h('a', { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      backupDone = true;
      toast(t('calib.backupDone', { name }), 'good', 3500);
    } catch (e) {
      toast(t('calib.error', { err: e.message }), 'bad', 7000);
    } finally {
      updateBackupButtons();
    }
  }

  function updateBackupButtons() {
    if (backupBtn) backupBtn.disabled = !store.connected || store.busy;
    if (startBtn) startBtn.disabled = !(backupDone || haveCopyInput?.checked) || !store.connected || store.busy;
  }

  // Ripresa dello stato del driver al mount.
  async function checkStatus() {
    try {
      const s = await ctx.api.calibrationStatus();
      if (destroyed) return;
      if (s.phase === 'press') {
        lastProgress = null;
        enterPress();
      } else if (s.phase === 'rest') {
        phase = 'wait';
        render();
        statusTimer = setTimeout(checkStatus, 1000);
      } else {
        store.calibrating = false;
        if (phase !== 'intro') { phase = 'intro'; render(); }
      }
    } catch { /* driver offline: resta com'è */ }
  }

  // ------------------------------------------------------------- fasi (UI)
  function renderIntro() {
    nextBtn = h('button', { class: 'primary', text: t('calib.next') });
    nextBtn.disabled = !store.connected || store.busy;
    nextBtn.onclick = () => { phase = 'backup'; render(); };

    const mapBox = h('div');
    const suspectsBox = h('div', { style: 'color:var(--muted);font-size:12.5px' });
    (async () => {
      try {
        const rest = await readRest();
        if (destroyed || phase !== 'intro') return;
        const { suspects } = analyzeRest(rest);
        mapBox.replaceChildren(buildMap(rest, new Set(suspects.map((k) => k.index))).map);
        suspectsBox.textContent = suspects.length
          ? suspects.map((k) => `${k.label || k.code} (${rest[k.index]})`).join(' · ')
          : t('calib.noSuspects');
      } catch (e) {
        if (destroyed || phase !== 'intro') return;
        mapBox.textContent = store.connected ? t('calib.readError', { err: e.message }) : t('calib.notConnected');
      }
    })();

    return [
      h('div', { class: 'card', style: 'display:grid;gap:8px' },
        h('p', { style: 'margin:0', text: t('calib.intro1') }),
        h('p', { style: 'margin:0', text: t('calib.intro2') }),
        h('p', { style: 'margin:0', text: t('calib.intro3') })),
      h('div', { class: 'notice', text: t('calib.notice') }),
      section('calib.restMapTitle',
        h('div', { style: 'color:var(--muted);font-size:12.5px;margin-bottom:6px', text: t('calib.restMapLead') }),
        mapBox,
        h('div', { class: 'section-title', style: 'margin:8px 0 4px', text: t('calib.suspectsTitle') }),
        suspectsBox),
      h('div', { class: 'chips' }, nextBtn),
    ];
  }

  function renderBackup() {
    backupBtn = h('button', { class: 'ghost', text: t('calib.backupBtn') });
    backupBtn.onclick = downloadBackup;
    haveCopyInput = h('input', { type: 'checkbox' });
    haveCopyInput.addEventListener('change', updateBackupButtons);
    startBtn = h('button', { class: 'primary', text: t('calib.start') });
    startBtn.onclick = startRest;
    updateBackupButtons();
    return section('calib.backupTitle',
      h('div', { class: 'card', style: 'display:grid;gap:10px' },
        h('div', { style: 'color:var(--muted);font-size:12.5px', text: t('calib.backupLead') }),
        h('div', { class: 'chips' }, backupBtn),
        h('label', { class: 'toggle' }, haveCopyInput, h('span'), h('em', { text: t('calib.haveCopy') })),
        h('div', { class: 'chips' }, startBtn)));
  }

  function renderRest() {
    restCountEl = h('div', { class: 'calib-count', text: String(COUNTDOWN_S) });
    restMsgEl = h('div', { style: 'color:var(--muted);font-size:12.5px', text: t('calib.countdown') });
    restMeasureEl = h('div', { style: 'display:none;color:var(--muted);font-size:12.5px', text: t('calib.restMeasuring') });
    restBarEl = h('div', { class: 'calib-bar', style: 'display:none' }, h('i'));
    return h('div', { class: 'section' },
      h('div', { class: 'card', style: 'display:grid;gap:10px;justify-items:center;text-align:center;padding:24px 14px' },
        restCountEl, restMsgEl, restMeasureEl, restBarEl));
  }

  function legendEl() {
    const sw = (style) => h('i', { style: `display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px;${style}` });
    return h('div', { style: 'display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--muted)' },
      h('span', {}, sw('background:var(--panel-2);border:1px solid var(--line)'), t('calib.legendTodo')),
      h('span', {}, sw('background:rgba(251,191,36,.45)'), t('calib.legendPartial')),
      h('span', {}, sw('background:rgba(52,211,153,.45)'), t('calib.legendDone')));
  }

  function renderPress() {
    const { map, els } = buildMap(lastProgress);
    pressEls = els;
    pressCountEl = h('div', { style: 'font-weight:600;font-size:13px' });
    const finishBtn = h('button', { class: 'primary', text: t('calib.finishSave') });
    finishBtn.onclick = finishCalibration;
    paintPress();
    return [
      h('div', { class: 'notice', text: t('calib.pressWarning') }),
      h('div', { class: 'card', style: 'display:grid;gap:10px' },
        h('div', { style: 'color:var(--muted);font-size:12.5px', text: t('calib.pressLead') }),
        legendEl(),
        map,
        pressCountEl,
        h('div', { class: 'chips' }, finishBtn)),
    ];
  }

  function renderDone() {
    const restartBtn = h('button', { class: 'ghost', text: t('calib.restart') });
    restartBtn.onclick = () => { phase = 'intro'; render(); };
    const mapBox = h('div');
    (async () => {
      try {
        const rest = await readRest();
        if (destroyed || phase !== 'done') return;
        const { suspects } = analyzeRest(rest);
        mapBox.replaceChildren(buildMap(rest, new Set(suspects.map((k) => k.index))).map);
      } catch { /* mappa non disponibile */ }
    })();
    return [
      h('div', { class: 'notice', style: 'background:rgba(52,211,153,.07);border-color:rgba(52,211,153,.25);color:#bfe8d5', text: t('calib.doneTitle') }),
      section('calib.restMapTitle', mapBox),
      h('p', { class: 'lead', style: 'margin:0 0 10px', text: t('calib.doneLead') }),
      h('div', { class: 'chips' }, restartBtn),
    ];
  }

  function renderError() {
    const retryBtn = h('button', { class: 'ghost', text: t('calib.retry') });
    retryBtn.onclick = () => { phase = 'intro'; render(); };
    const finishBtn = errorStillPress
      ? h('button', { class: 'primary', text: t('calib.finishSave') })
      : null;
    if (finishBtn) finishBtn.onclick = finishCalibration;
    return [
      h('div', { class: 'notice', style: 'background:rgba(248,113,113,.07);border-color:rgba(248,113,113,.25);color:#f3c1c1', text: errorText }),
      h('div', { class: 'chips' }, retryBtn, finishBtn),
    ];
  }

  function renderWait() {
    return h('div', { class: 'notice', text: t('calib.waitRest') });
  }

  function render() {
    const build = {
      intro: renderIntro, backup: renderBackup, rest: renderRest,
      press: renderPress, done: renderDone, error: renderError, wait: renderWait,
    }[phase];
    const nodes = build();
    body.replaceChildren(...(Array.isArray(nodes) ? nodes : [nodes]));
  }

  // ------------------------------------------------------------- update
  function update() {
    if (phase === 'intro' && nextBtn) nextBtn.disabled = !store.connected || store.busy;
    if (phase === 'backup') updateBackupButtons();
  }

  render();
  checkStatus();

  return {
    update,
    destroy() {
      destroyed = true;
      stopPolling();
      if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
      if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
      removeCapture();
      // Non si chiama calibrationFinish(): il driver chiude da solo dopo
      // 10 minuti e tornando nella scheda si riprende (checkStatus).
    },
  };
}
