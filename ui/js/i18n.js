// Traduzioni italiano / inglese. Chiavi a punti ("panel.keys.title").
// t(key, vars) sostituisce {nome} con vars.nome; chiave mancante → la chiave stessa.
// I moduli dei pannelli aggiungono le loro stringhe con addStrings().

const DICT = {
  it: {
    app: { title: 'M1 V5 TMR', subtitle: 'Configuratore' },
    status: {
      driverOffline: 'Driver non raggiungibile',
      searching: 'In attesa della tastiera…',
      loading: 'Lettura impostazioni…',
      connected: 'Connessa',
      applying: 'Scrittura in corso…',
    },
    tab: { keys: 'Tasti', macros: 'Macro', performance: 'Prestazioni', controller: 'Controller', lights: 'Luci', keycaps: 'Keycap', profiles: 'Profili', settings: 'Impostazioni', calibration: 'Calibrazione' },
    draft: {
      none: 'Nessuna modifica',
      count: '{n} modifiche in bozza',
      one: '1 modifica in bozza',
      apply: 'Applica',
      discard: 'Annulla bozza',
      undo: 'Annulla (Ctrl+Z)',
      redo: 'Ripeti (Ctrl+Shift+Z)',
      review: 'Rivedi le modifiche',
      applied: 'Applicato e verificato: {n} scritture',
      appliedKeymap: 'Applicato, ma il keymap non si è potuto rileggere: verificalo premendo i tasti.',
      mismatch: 'Scritto, ma {n} valori riletti non coincidono (rimasti in bozza)',
      failed: 'Scrittura interrotta: {err}',
      blocked: 'Il driver ha bloccato un comando non verificato: {err}',
    },
    view: {
      label: 'Vista', led: 'LED', travel: 'Attivazione', mode: 'Modalità', rt: 'Rapid Trigger', pad: 'Controller',
      modelError: 'Modello 3D non caricato: {err}',
      reset: 'Ripristina vista', ledPreview: 'Anteprima LED simulata',
      hint: 'Clic per selezionare · Ctrl+clic aggiunge/toglie · trascina per selezionare un\'area · doppio clic: stessa modalità · tasto destro: ruota',
    },
    sel: {
      none: 'Nessun tasto selezionato',
      count: '{n} tasti selezionati',
      one: '1 tasto selezionato',
      all: 'Seleziona tutti',
      clear: 'Deseleziona',
      mixed: 'Valori diversi',
    },
    inspector: {
      title: 'Tasto',
      depth: 'Profondità',
      actuation: 'Attivazione',
      release: 'Rilascio',
      mode: 'Modalità',
      mapping: 'Funzione',
      led: 'LED',
      index: 'Indice matrice',
      graph: 'Corsa negli ultimi 4 s',
      peak: 'Picco',
      pressHint: 'Premi un tasto sulla tastiera per vederlo qui',
      rtOn: 'Rapid Trigger attivo',
      rtOff: 'Rapid Trigger spento',
      follow: 'Segui il tasto premuto',
      deadzones: 'Zone morte (sup./inf.)',
    },
    lightMode: {
      alwaysOn: 'Sempre acceso', meteor: 'Meteora', breathe: 'Respiro', ripple: 'Onda d\'urto', keyReaction: 'Reazione al tasto',
      snake: 'Serpente', rain: 'Pioggia', neon: 'Neon', wave: 'Onda', fireworks: 'Fuochi d\'artificio',
      kaleidoscope: 'Caleidoscopio', circularWave: 'Onda circolare', linearWave: 'Onda lineare', train: 'Treno',
      sinusoid: 'Sinusoide', rainFromTop: 'Pioggia dall\'alto', dazzle: 'Abbagliante', reverseReaction: 'Reazione inversa',
      convergence: 'Convergenza', laser: 'Laser', userPicture: 'Immagine utente', musicSync: 'Segue la musica',
      screenColor: 'Colore dello schermo', off: 'Spento', unknown: 'Sconosciuto',
    },
    mode: {
      normal: 'Normale', dks: 'DKS', mt: 'Mod-Tap', tgl_hold: 'Toggle (tieni)', tgl_dots: 'Toggle (tocco)',
      snap: 'Snap Tap', unknown: 'Sconosciuta',
      short: { normal: '', dks: 'DKS', mt: 'MT', tgl_hold: 'TGL', tgl_dots: 'TGL', snap: 'SNAP', unknown: '?' },
    },
    unit: { mm: 'mm', ms: 'ms', hz: 'Hz', s: 's' },
    common: { on: 'Attivo', off: 'Spento', phase2: 'In arrivo', readOnly: 'Sola lettura', unknown: '—' },
    keymap: {
      disabled: 'Disattivato', mouse: 'Funzione mouse', macro: 'Macro {n}', snap: 'Snap Tap ({key})',
      modtap: 'Mod-Tap: {key} / {key2}', special: 'Funzione speciale',
      macroMode: { repeat: 'ripeti', toggle: 'avvia/ferma', hold: 'finché premuto' },
    },
    action: {
      playPause: 'Play/Pausa', prevTrack: 'Brano precedente', nextTrack: 'Brano successivo', stop: 'Stop',
      mute: 'Muto', volumeDown: 'Volume −', volumeUp: 'Volume +', player: 'Lettore multimediale',
      calculator: 'Calcolatrice', mail: 'Posta', myComputer: 'Risorse del computer', search: 'Cerca',
      browserHome: 'Browser: home', browserBack: 'Browser: indietro', browserRefresh: 'Browser: aggiorna',
      brightnessDown: 'Luminosità schermo −', brightnessUp: 'Luminosità schermo +',
      mouseLeft: 'Clic sinistro', mouseRight: 'Clic destro', mouseMiddle: 'Clic centrale',
      mouseBack: 'Mouse: indietro', mouseForward: 'Mouse: avanti', wheelUp: 'Rotella su', wheelDown: 'Rotella giù',
      moveLeft: 'Sposta puntatore ←', moveRight: 'Sposta puntatore →', moveUp: 'Sposta puntatore ↑', moveDown: 'Sposta puntatore ↓',
      fn: 'Fn', profileNext: 'Profilo successivo', profilePrev: 'Profilo precedente', profileLoop: 'Profili a rotazione',
      profile1: 'Profilo 1', profile2: 'Profilo 2', profile3: 'Profilo 3', profile4: 'Profilo 4',
      sysPower: 'Spegnimento', sysSleep: 'Sospensione', sysWake: 'Riattiva',
      lockScreen: 'Blocca schermo (Win+L)', showDesktop: 'Mostra desktop (Win+D)', fileExplorer: 'Esplora file (Win+E)',
      taskManager: 'Gestione attività', copy: 'Copia', paste: 'Incolla', cut: 'Taglia',
    },
    lang: { it: 'Italiano', en: 'English' },
  },
  en: {
    app: { title: 'M1 V5 TMR', subtitle: 'Configurator' },
    status: {
      driverOffline: 'Driver unreachable',
      searching: 'Waiting for the keyboard…',
      loading: 'Reading settings…',
      connected: 'Connected',
      applying: 'Writing…',
    },
    tab: { keys: 'Keys', macros: 'Macros', performance: 'Performance', controller: 'Controller', lights: 'Lighting', keycaps: 'Keycaps', profiles: 'Profiles', settings: 'Settings', calibration: 'Calibration' },
    draft: {
      none: 'No changes',
      count: '{n} pending changes',
      one: '1 pending change',
      apply: 'Apply',
      discard: 'Discard draft',
      undo: 'Undo (Ctrl+Z)',
      redo: 'Redo (Ctrl+Shift+Z)',
      review: 'Review changes',
      applied: 'Applied and verified: {n} writes',
      appliedKeymap: 'Applied, but the keymap could not be read back: check it by pressing the keys.',
      mismatch: 'Written, but {n} read-back values differ (kept in draft)',
      failed: 'Write interrupted: {err}',
      blocked: 'The driver blocked an unverified command: {err}',
    },
    view: {
      label: 'View', led: 'LED', travel: 'Actuation', mode: 'Mode', rt: 'Rapid Trigger', pad: 'Controller',
      modelError: '3D model not loaded: {err}',
      reset: 'Reset view', ledPreview: 'Simulated LED preview',
      hint: 'Click to select · Ctrl+click toggles · drag to box-select · double click: same mode · right drag: rotate',
    },
    sel: {
      none: 'No key selected',
      count: '{n} keys selected',
      one: '1 key selected',
      all: 'Select all',
      clear: 'Clear',
      mixed: 'Mixed values',
    },
    inspector: {
      title: 'Key',
      depth: 'Depth',
      actuation: 'Actuation',
      release: 'Release',
      mode: 'Mode',
      mapping: 'Function',
      led: 'LED',
      index: 'Matrix index',
      graph: 'Travel over the last 4 s',
      peak: 'Peak',
      pressHint: 'Press a key on the keyboard to see it here',
      rtOn: 'Rapid Trigger on',
      rtOff: 'Rapid Trigger off',
      follow: 'Follow the pressed key',
      deadzones: 'Dead zones (top/bottom)',
    },
    lightMode: {
      alwaysOn: 'Always on', meteor: 'Meteor', breathe: 'Breathing', ripple: 'Ripple', keyReaction: 'Key reaction',
      snake: 'Snake', rain: 'Rain', neon: 'Neon', wave: 'Wave', fireworks: 'Fireworks',
      kaleidoscope: 'Kaleidoscope', circularWave: 'Circular wave', linearWave: 'Linear wave', train: 'Train',
      sinusoid: 'Sine wave', rainFromTop: 'Rain from above', dazzle: 'Dazzle', reverseReaction: 'Reverse reaction',
      convergence: 'Convergence', laser: 'Laser', userPicture: 'User picture', musicSync: 'Music sync',
      screenColor: 'Screen color', off: 'Off', unknown: 'Unknown',
    },
    mode: {
      normal: 'Normal', dks: 'DKS', mt: 'Mod-Tap', tgl_hold: 'Toggle (hold)', tgl_dots: 'Toggle (tap)',
      snap: 'Snap Tap', unknown: 'Unknown',
      short: { normal: '', dks: 'DKS', mt: 'MT', tgl_hold: 'TGL', tgl_dots: 'TGL', snap: 'SNAP', unknown: '?' },
    },
    unit: { mm: 'mm', ms: 'ms', hz: 'Hz', s: 's' },
    common: { on: 'On', off: 'Off', phase2: 'Coming soon', readOnly: 'Read-only', unknown: '—' },
    keymap: {
      disabled: 'Disabled', mouse: 'Mouse function', macro: 'Macro {n}', snap: 'Snap Tap ({key})',
      modtap: 'Mod-Tap: {key} / {key2}', special: 'Special function',
      macroMode: { repeat: 'repeat', toggle: 'start/stop', hold: 'while held' },
    },
    action: {
      playPause: 'Play/Pause', prevTrack: 'Previous track', nextTrack: 'Next track', stop: 'Stop',
      mute: 'Mute', volumeDown: 'Volume −', volumeUp: 'Volume +', player: 'Media player',
      calculator: 'Calculator', mail: 'Mail', myComputer: 'My computer', search: 'Search',
      browserHome: 'Browser: home', browserBack: 'Browser: back', browserRefresh: 'Browser: refresh',
      brightnessDown: 'Screen brightness −', brightnessUp: 'Screen brightness +',
      mouseLeft: 'Left click', mouseRight: 'Right click', mouseMiddle: 'Middle click',
      mouseBack: 'Mouse: back', mouseForward: 'Mouse: forward', wheelUp: 'Wheel up', wheelDown: 'Wheel down',
      moveLeft: 'Move pointer ←', moveRight: 'Move pointer →', moveUp: 'Move pointer ↑', moveDown: 'Move pointer ↓',
      fn: 'Fn', profileNext: 'Next profile', profilePrev: 'Previous profile', profileLoop: 'Cycle profiles',
      profile1: 'Profile 1', profile2: 'Profile 2', profile3: 'Profile 3', profile4: 'Profile 4',
      sysPower: 'Power off', sysSleep: 'Sleep', sysWake: 'Wake up',
      lockScreen: 'Lock screen (Win+L)', showDesktop: 'Show desktop (Win+D)', fileExplorer: 'File explorer (Win+E)',
      taskManager: 'Task manager', copy: 'Copy', paste: 'Paste', cut: 'Cut',
    },
    lang: { it: 'Italiano', en: 'English' },
  },
};

const STORAGE_KEY = 'm1ui.lang';
let lang = localStorage.getItem(STORAGE_KEY) || (navigator.language?.startsWith('it') ? 'it' : 'en');
if (!DICT[lang]) lang = 'it';
const listeners = new Set();

function lookup(dict, key) {
  return key.split('.').reduce((o, p) => (o && typeof o === 'object' ? o[p] : undefined), dict);
}

export function t(key, vars) {
  let s = lookup(DICT[lang], key);
  if (typeof s !== 'string') s = lookup(DICT.it, key);
  if (typeof s !== 'string') return key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? `{${k}}`));
  return s;
}

/** Plurale semplice: usa `${key}.one` per n === 1, altrimenti `${key}.count`. */
export function tn(base, n) {
  return n === 1 ? t(`${base}.one`, { n }) : t(`${base}.count`, { n });
}

export function getLang() { return lang; }

export function setLang(l) {
  if (!DICT[l] || l === lang) return;
  lang = l;
  localStorage.setItem(STORAGE_KEY, l);
  document.documentElement.lang = l;
  for (const fn of listeners) fn(l);
}

export function onLangChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** Aggiunge (fondendo in profondità) stringhe per una lingua. */
export function addStrings(l, obj) {
  const merge = (dst, src) => {
    for (const [k, v] of Object.entries(src)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) merge((dst[k] ??= {}), v);
      else dst[k] = v;
    }
  };
  merge((DICT[l] ??= {}), obj);
}

/** Applica le traduzioni agli elementi con data-i18n / data-i18n-title. */
export function translateDom(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
}
