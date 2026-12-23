// Client WebSocket verso m1c-web (contratto in ui/API.md).
//
// - request(msg): invia {op, ...} con un id e risolve con la risposta.
// - send(cmd): scorciatoia per gli oggetti {op, frame, checksum} di protocol.js.
// - on('device' | 'depth' | 'controller' | 'open' | 'close', fn): eventi.
// Riconnessione automatica con backoff; le richieste in volo alla caduta
// della connessione vengono rifiutate.
//
// Controller (tastiera = controller Xbox): controller_get/set/power/mouse e
// lo stream 'controller' con lo stato live (stick, trigger, pulsanti). Lo
// stream, come depth_stream, viene riattivato a ogni riconnessione.

const RECONNECT_MIN = 500;
const RECONNECT_MAX = 5000;
const REQUEST_TIMEOUT = 4000;

export class Api {
  constructor(url = `ws://${location.host}/ws`) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.backoff = RECONNECT_MIN;
    this.ws = null;
    this.open = false;
    this.wantDepth = false;
    this.wantControllerStream = false;
    this.connect();
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return () => this.listeners.get(event).delete(fn);
  }

  emit(event, data) {
    for (const fn of this.listeners.get(event) ?? []) {
      try { fn(data); } catch (e) { console.error(`listener ${event}`, e); }
    }
  }

  connect() {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.open = true;
      this.backoff = RECONNECT_MIN;
      this.emit('open');
      if (this.wantDepth) this.request({ op: 'depth_stream', on: true }).catch(() => {});
      if (this.wantControllerStream) this.request({ op: 'controller_stream', on: true }).catch(() => {});
    };
    ws.onclose = () => {
      const wasOpen = this.open;
      this.open = false;
      for (const [, p] of this.pending) p.reject(new Error('connessione al driver persa'));
      this.pending.clear();
      if (wasOpen) this.emit('close');
      setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, RECONNECT_MAX);
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.ev) { this.emit(m.ev, m); return; }
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m);
      else {
        const err = new Error(m.error || 'errore sconosciuto');
        err.blocked = !!m.blocked;
        p.reject(err);
      }
    };
  }

  request(msg, timeout = REQUEST_TIMEOUT) {
    if (!this.open) return Promise.reject(new Error('driver non raggiungibile'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('il driver non ha risposto in tempo'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ ...msg, id }));
    });
  }

  /** Esegue un comando di protocol.js; per le query ritorna i 64 byte. */
  async send(cmd) {
    const r = await this.request(cmd);
    return cmd.op === 'query' ? r.data : true;
  }

  /** Esegue in sequenza un elenco di query e concatena le risposte. */
  async queryAll(cmds) {
    const out = [];
    for (const c of cmds) out.push(...(await this.send(c)));
    return out;
  }

  /** Luci reattive nel driver: mode = 'music' | 'screen' | 'off'. */
  async reactive(mode) {
    // "screen" attende la scelta nella finestra di condivisione del sistema
    return this.request({ op: 'reactive', mode }, mode === 'screen' ? 120000 : 15000);
  }

  /** Stato delle luci reattive: { mode, hz }. */
  async reactiveStatus() {
    const r = await this.request({ op: 'reactive_status' });
    return { mode: r.mode, hz: r.hz };
  }

  /**
   * Calibrazione (eseguita dal driver). start: fase a riposo di restMs ms
   * (1500..5000), poi la tastiera passa alla fase "premuto". Ritorna
   * { phase: 'idle'|'rest'|'press', elapsed }.
   */
  async calibrationStart(restMs = 2000) {
    const r = await this.request({ op: 'calibration_start', rest_ms: restMs }, restMs + 10000);
    return { phase: r.phase, elapsed: r.elapsed };
  }

  async calibrationFinish() {
    const r = await this.request({ op: 'calibration_finish' }, 10000);
    return { phase: r.phase, elapsed: r.elapsed };
  }

  async calibrationStatus() {
    const r = await this.request({ op: 'calibration_status' });
    return { phase: r.phase, elapsed: r.elapsed };
  }

  async setDepthStream(on) {
    this.wantDepth = on;
    if (this.open) await this.request({ op: 'depth_stream', on });
  }

  /** Config + stato del controller Xbox virtuale (tastiera come gamepad). */
  async controllerGet() {
    const r = await this.request({ op: 'controller_get' });
    return { config: r.config, rev: r.rev, state: r.state };
  }

  /** Scrive la config del controller; il driver restituisce quella normalizzata. */
  async controllerSet(config) {
    const r = await this.request({ op: 'controller_set', config });
    return { config: r.config, rev: r.rev };
  }

  /** Accende/spegne il controller virtuale. Lo stato live arriva via stream. */
  async controllerPower(on) {
    const r = await this.request({ op: 'controller_power', on }, 15000);
    return r.state ?? r;
  }

  /** Cattura/libera il mouse (stick destro). */
  async controllerMouse(on) {
    const r = await this.request({ op: 'controller_mouse', on });
    return r.state ?? r;
  }

  /**
   * Tasti silenziati: false li rimette a posto e sblocca il keymap (per al
   * massimo 20 s), true li zittisce di nuovo. Serve attorno a ogni rimappatura:
   * salvando un tasto il firmware scrive in flash anche quelli silenziati.
   */
  async controllerSilence(on) {
    await this.request({ op: 'controller_silence', on }, 15000);
  }

  /**
   * Stream dello stato del controller (eventi 'controller'). Idempotente:
   * il flag viene ripetuto da onopen a ogni riconnessione, come wantDepth.
   */
  async setControllerStream(on) {
    if (this.wantControllerStream === on) return;
    this.wantControllerStream = on;
    if (this.open) await this.request({ op: 'controller_stream', on });
  }
}
