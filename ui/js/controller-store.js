// ControllerStore: stato del controller Xbox virtuale (la tastiera diventa un
// gamepad; il motore è nel driver, qui si leggono/scrivono solo la config e lo
// stato via WebSocket). Indipendente dal Store della tastiera: non tocca la
// bozza né Applica.
//
// - config: { version, active, profiles } letta con controller_get e scritta
//   con controller_set (il driver restituisce la config normalizzata).
// - state: quello live degli eventi 'controller' (stick, trigger, pulsanti).
// - Le modifiche locali passano da update(): clona la config, emette 'change'
//   subito e invia con controller_set dopo 120 ms di quiete (le modifiche
//   successive si fondono in un'unica scrittura).
//
// Modulo importabile in Node: nessun accesso a window/document a livello di
// modulo; si testa con un'api finta.

const SAVE_DELAY_MS = 120; // quiete dopo l'ultima modifica locale
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// Controlli assegnabili -> dove vivono nella config di un profilo.
// "stick_up" -> profile.stick.up, "dpad_left" -> profile.dpad.left,
// "LT"/"RT" -> profile.triggers, "A".."P4" -> profile.buttons,
// "mouse_toggle" -> profile.mouse.toggle_key.
const STICK_DIRS = { stick_up: 'up', stick_down: 'down', stick_left: 'left', stick_right: 'right' };
const DPAD_DIRS = { dpad_up: 'up', dpad_down: 'down', dpad_left: 'left', dpad_right: 'right' };
export const BUTTON_CONTROLS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'Back', 'Start', 'Guide', 'LS', 'RS', 'P1', 'P2', 'P3', 'P4'];
export const ALL_CONTROLS = [
  ...Object.keys(STICK_DIRS), ...Object.keys(DPAD_DIRS), 'LT', 'RT',
  ...BUTTON_CONTROLS, 'mouse_toggle',
];

/** Applica (o rimuove con index null) un controllo sul profilo. Pura. */
export function applyControl(profile, control, index) {
  if (control in STICK_DIRS) {
    profile.stick ??= {};
    if (index == null) delete profile.stick[STICK_DIRS[control]];
    else profile.stick[STICK_DIRS[control]] = index;
  } else if (control in DPAD_DIRS) {
    profile.dpad ??= {};
    if (index == null) delete profile.dpad[DPAD_DIRS[control]];
    else profile.dpad[DPAD_DIRS[control]] = index;
  } else if (control === 'LT' || control === 'RT') {
    profile.triggers ??= {};
    if (index == null) delete profile.triggers[control];
    else profile.triggers[control] = index;
  } else if (BUTTON_CONTROLS.includes(control)) {
    profile.buttons ??= {};
    if (index == null) delete profile.buttons[control];
    else profile.buttons[control] = index;
  } else if (control === 'mouse_toggle') {
    profile.mouse ??= {};
    profile.mouse.toggle_key = index == null ? null : index;
  } else {
    throw new Error(`controllo sconosciuto: ${control}`);
  }
}

/** Id "pN" non ancora usato nella config. */
export function nextProfileId(config) {
  const used = new Set(config.profiles.map((p) => p.id));
  for (let n = 1; ; n++) if (!used.has(`p${n}`)) return `p${n}`;
}

/** Errore "il driver non conosce queste op" (driver troppo vecchio). */
function isUnknownOp(e) {
  return /op sconosciuta/i.test(e?.message ?? '');
}

export class ControllerStore {
  constructor(api) {
    this.api = api;
    this.listeners = new Map();

    this.config = null; // null finché non caricata
    this.rev = 0;
    this.state = null;
    this.available = true; // false se il driver non conosce le op

    this._editSeq = 0; // modifiche locali applicate alla config locale
    this._sentSeq = 0; // ultime inviate al driver
    this._saveTimer = null;
    this._flushPromise = null;
    this._loading = null;

    api.on('open', () => {
      this.load().catch(() => {});
      // Il flag nel Api riattiva lo stream a ogni riconnessione; qui lo
      // attiviamo la prima volta (idempotente).
      Promise.resolve(api.setControllerStream?.(true)).catch(() => {});
    });
    api.on('controller', (m) => this.onControllerEvent(m));
    // Se l'api è già aperta prima della costruzione dello store.
    if (api.open) {
      this.load().catch(() => {});
      Promise.resolve(api.setControllerStream?.(true)).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- eventi
  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return () => this.listeners.get(event)?.delete(fn);
  }
  emit(event, data) {
    for (const fn of this.listeners.get(event) ?? []) {
      try { fn(data); } catch (e) { console.error(`controller-store ${event}`, e); }
    }
  }

  get profile() {
    return this.config?.profiles.find((p) => p.id === this.config.active) ?? null;
  }

  /** Modifiche locali non ancora accettate dal driver? */
  get hasLocalEdits() {
    return this._saveTimer !== null || this._flushPromise !== null || this._sentSeq !== this._editSeq;
  }

  // --------------------------------------------------------------- lettura
  async load() {
    if (this._loading) return this._loading;
    this._loading = (async () => {
      try {
        const r = await this.api.controllerGet();
        this.available = true;
        this.config = r.config;
        this.rev = r.rev ?? this.rev;
        if (r.state) { this.state = r.state; this.emit('state'); }
        this.emit('change');
      } catch (e) {
        if (isUnknownOp(e)) {
          this.available = false; // driver vecchio: niente controller
          this.emit('change');
        } else {
          this.emit('error', e.message || String(e));
        }
      } finally {
        this._loading = null;
      }
    })();
    return this._loading;
  }

  // ------------------------------------------------------------- modifica
  /**
   * Clona la config, applica il mutator(profiloAttivo, config), emette
   * 'change' subito e programa l'invio con controller_set dopo SAVE_DELAY_MS.
   */
  update(mutator) {
    if (!this.config) return;
    const next = clone(this.config);
    const active = next.profiles.find((p) => p.id === next.active);
    mutator(active, next);
    this.config = next;
    this._editSeq++;
    this.emit('change');
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flush();
    }, SAVE_DELAY_MS);
  }

  /** Invia subito le modifiche in sospeso e attende la risposta del driver. */
  async flush() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    if (this._flushPromise) return this._flushPromise;
    if (this._sentSeq === this._editSeq || !this.config) return;
    this._flushPromise = (async () => {
      try {
        while (this._sentSeq !== this._editSeq && this.config) {
          const seq = this._editSeq;
          this._sentSeq = seq;
          try {
            const r = await this.api.controllerSet(clone(this.config));
            this.rev = r.rev ?? this.rev;
            if (this._editSeq === seq) {
              // Nessuna modifica locale in volo: adotta la config normalizzata.
              this.config = r.config;
              this.emit('change');
            }
            // Altrimenti il ciclo riparte e invia le modifiche successive.
          } catch (e) {
            this._sentSeq = this._editSeq; // evita un loop di scritture fallite
            this.emit('error', e.message || String(e));
            await this.load();
            break;
          }
        }
      } finally {
        this._flushPromise = null;
      }
    })();
    return this._flushPromise;
  }

  // ------------------------------------------------------------ potenza/mouse
  async setPower(on) {
    await this.flush(); // prima le modifiche in sospeso
    const state = await this.api.controllerPower(on);
    if (state) { this.state = state; this.emit('state'); }
    return state;
  }

  async setMouse(on) {
    await this.flush();
    const state = await this.api.controllerMouse(on);
    if (state) { this.state = state; this.emit('state'); }
    return state;
  }

  // ------------------------------------------------------------ assegnazioni
  /** Assegna un tasto (indice firmware) a un controllo; null = togli. */
  assign(control, index) {
    this.update((profile) => applyControl(profile, control, index));
  }

  // ---------------------------------------------------------------- profili
  selectProfile(id) {
    if (!this.config?.profiles.some((p) => p.id === id)) return;
    this.update((profile, config) => { config.active = id; });
  }

  addProfile(name = 'Profilo') {
    this.update((profile, config) => {
      // Solo id e nome: il resto (WASD, curve…) lo riempie il driver con i suoi
      // valori predefiniti, e torna con la config normalizzata.
      const id = nextProfileId(config);
      config.profiles.push({ id, name: `${name} ${config.profiles.length + 1}` });
      config.active = id;
    });
  }

  duplicateProfile(suffix = 'copia') {
    this.update((profile, config) => {
      if (!profile) return;
      const copy = clone(profile);
      copy.id = nextProfileId(config);
      copy.name = `${profile.name} (${suffix})`;
      const at = config.profiles.findIndex((p) => p.id === profile.id);
      config.profiles.splice(at + 1, 0, copy);
      config.active = copy.id;
    });
  }

  renameProfile(name) {
    const clean = String(name ?? '').trim();
    if (!clean) return;
    this.update((profile) => { profile.name = clean; });
  }

  removeProfile() {
    if (!this.config || this.config.profiles.length <= 1) return; // mai l'ultimo
    this.update((profile, config) => {
      const at = config.profiles.findIndex((p) => p.id === config.active);
      if (at < 0 || config.profiles.length <= 1) return;
      config.profiles.splice(at, 1);
      config.active = config.profiles[Math.min(at, config.profiles.length - 1)].id;
    });
  }

  // ------------------------------------------------------------- eventi driver
  onControllerEvent(m) {
    const { ev, ...state } = m;
    this.state = state;
    this.emit('state');
    // Config cambiata altrove (un'altra scheda aperta): ricarica, ma non
    // mentre ci sono modifiche locali in volo (le sovrascriverebbe).
    if (typeof m.rev === 'number' && m.rev > this.rev && !this.hasLocalEdits) {
      this.load().catch(() => {});
    }
  }
}
