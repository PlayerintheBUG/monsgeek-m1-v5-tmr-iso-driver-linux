// Test di pad.js (helper puri) e controller-store.js (ControllerStore con un'api
// finta). Nessun DOM: keyboard3d.js importa 'three' e non è importato qui —
// pad.js e controller-store.js non lo importano, altrimenti questi test non
// passerebbero in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { CONTROLS, controlOf, padMap, responseCurve, PAD_COLORS } = await import('../js/pad.js');
const { ControllerStore, ALL_CONTROLS, applyControl, nextProfileId } = await import('../js/controller-store.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sampleProfile() {
  return {
    id: 'p1', name: 'Profilo 1',
    stick: { up: 14, down: 15, left: 9, right: 21 },
    buttons: { A: 27 },
    triggers: { LT: 34 },
    dpad: { up: 82 },
    response: { deadzone: 0.12, saturation: 0.9, curve: 'linear', gamma: 1, smoothing_ms: 10, square: false },
    press_mm: 2, release_mm: 1.5, stick_only: false, silence: false,
    mouse: {
      vmax: 4000, deadzone: 60, curve: 'linear', gamma: 1, smoothing_ms: 30,
      hold_ms: 60, decay_ms: 200, denoise: 0.2, stabilize: 0.2, invert_y: false,
      toggle_key: null, buttons: { left: 'LT', right: 'RT', middle: null },
    },
  };
}

function sampleConfig() {
  return { version: 1, active: 'p1', profiles: [sampleProfile()] };
}

function sampleState() {
  return {
    rev: 1, on: true, status: 'active', error: null,
    stick: [0, 0], raw: [0, 0], right: [0, 0], lt: 0, rt: 0,
    buttons: [], dpad: [0, 0], mouse: 'off', silenced: 0, rate: 0,
  };
}

/** API finta: registra le chiamate, normalizza la config in controllerSet. */
function fakeApi({ config = sampleConfig(), state = sampleState(), getError = null, open = true } = {}) {
  const listeners = new Map();
  const calls = { get: 0, set: [], power: [], mouse: [], stream: [] };
  let rev = 1;
  const api = {
    open,
    wantControllerStream: false,
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
      return () => listeners.get(ev)?.delete(fn);
    },
    emit(ev, data) { for (const fn of listeners.get(ev) ?? []) fn(data); },
    _nextRev() { return ++rev; },
    async controllerGet() {
      calls.get++;
      if (getError) throw getError;
      return { config: structuredClone(config), rev, state: structuredClone(state) };
    },
    async controllerSet(c) {
      calls.set.push(structuredClone(c));
      const normalized = structuredClone(c);
      normalized.normalized = true; // marker di normalizzazione del driver
      return { config: normalized, rev: api._nextRev() };
    },
    async controllerPower(on) { calls.power.push(on); return { ...structuredClone(state), on }; },
    async controllerMouse(on) { calls.mouse.push(on); return { ...structuredClone(state), mouse: on ? 'captured' : 'off' }; },
    async setControllerStream(on) { calls.stream.push(on); api.wantControllerStream = on; },
  };
  return { api, calls };
}

// ------------------------------------------------------------------ pad.js
test('controlOf: ogni tipo di controllo, null se non assegnato', () => {
  const p = sampleProfile();
  assert.equal(controlOf(p, 'stick_up'), 14);
  assert.equal(controlOf(p, 'stick_right'), 21);
  assert.equal(controlOf(p, 'dpad_up'), 82);
  assert.equal(controlOf(p, 'dpad_left'), null);
  assert.equal(controlOf(p, 'LT'), 34);
  assert.equal(controlOf(p, 'RT'), null);
  assert.equal(controlOf(p, 'A'), 27);
  assert.equal(controlOf(p, 'B'), null);
  assert.equal(controlOf(p, 'mouse_toggle'), null);
  p.mouse.toggle_key = 41;
  assert.equal(controlOf(p, 'mouse_toggle'), 41);
  assert.equal(controlOf(null, 'A'), null);
  assert.equal(controlOf(p, 'qualcosa'), null);
});

test('padMap: stick, pulsante, doppio tasto e stick_only', () => {
  const p = sampleProfile();
  const map = padMap(p);
  assert.deepEqual(map.get(14), { text: 'L↑', kind: 'stick' });
  assert.deepEqual(map.get(27), { text: 'A', kind: 'button' });
  assert.deepEqual(map.get(34), { text: 'LT', kind: 'trigger' });
  assert.deepEqual(map.get(82), { text: '✚↑', kind: 'dpad' });
  assert.equal(map.has(41), false, 'mouse_toggle non assegnato');

  // due controlli sullo stesso tasto: testi uniti da " "
  p.buttons.B = 14;
  const doubled = padMap(p).get(14);
  assert.equal(doubled.text, 'B L↑'); // ordine di CONTROLS: B prima di stick_up
  assert.equal(doubled.kind, 'button');

  // stick_only: solo stick e mouse_toggle
  p.mouse.toggle_key = 41;
  p.stick_only = true;
  const only = padMap(p);
  assert.deepEqual(only.get(14), { text: 'L↑', kind: 'stick' });
  assert.deepEqual(only.get(41), { text: '🖱', kind: 'mouse' });
  assert.equal(only.has(27), false, 'pulsanti ignorati con stick_only');
  assert.equal(only.has(34), false, 'trigger ignorati con stick_only');

  assert.equal(padMap(null).size, 0);
});

test('responseCurve: estremi e curve', () => {
  const r = { deadzone: 0.1, saturation: 0.9, curve: 'linear', gamma: 1 };
  assert.equal(responseCurve(0, r), 0);
  assert.equal(responseCurve(0.1, r), 0, 'sotto la zona morta');
  assert.equal(responseCurve(0.9, r), 1, 'sopra la corsa massima');
  assert.equal(responseCurve(1, r), 1);
  assert.equal(responseCurve(0.5, r), 0.5, 'lineare a meta');
  assert.equal(responseCurve(0.5, { ...r, curve: 'ease_in' }), 0.25);
  assert.equal(responseCurve(0.5, { ...r, curve: 'ease_out' }), 0.75);
  assert.equal(responseCurve(0.5, { ...r, curve: 'gamma', gamma: 2 }), 0.25);
  assert.equal(responseCurve(0.5, {}), 0.5, 'default: deadzone 0, saturation 1');
  assert.ok(PAD_COLORS.stick && PAD_COLORS.button && PAD_COLORS.trigger && PAD_COLORS.dpad && PAD_COLORS.mouse);
});

test('CONTROLS: id univoci e etichette corte attese', () => {
  const ids = CONTROLS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ALL_CONTROLS) assert.ok(ids.includes(id), `CONTROLS contiene ${id}`);
  assert.equal(CONTROLS.find((c) => c.id === 'Guide').short, '⌂');
  assert.equal(CONTROLS.find((c) => c.id === 'mouse_toggle').short, '🖱');
  assert.equal(CONTROLS.find((c) => c.id === 'dpad_up').short, '✚↑');
  assert.equal(CONTROLS.find((c) => c.id === 'stick_up').short, 'L↑');
});

// --------------------------------------------------------- controller-store
test('caricamento: config, rev, stato ed evento change', async () => {
  const { api, calls } = fakeApi();
  const store = new ControllerStore(api);
  let changes = 0;
  store.on('change', () => changes++);
  await store.load();
  assert.equal(calls.get, 1);
  assert.equal(store.config.active, 'p1');
  assert.equal(store.rev, 1);
  assert.equal(store.profile.name, 'Profilo 1');
  assert.equal(store.state.status, 'active');
  assert.ok(changes >= 1);
  assert.equal(store.available, true);
});

test('caricamento all\'evento open dell\'api e stream riattivato', async () => {
  const { api, calls } = fakeApi({ open: false });
  const store = new ControllerStore(api);
  assert.equal(calls.get, 0, 'api chiusa: niente lettura');
  api.open = true;
  api.emit('open');
  await store.load(); // attende la load partita dal handler 'open'
  assert.equal(calls.get, 1);
  assert.deepEqual(calls.stream, [true]);
});

test("update: modifiche fonde in un'unica scrittura dopo il ritardo", async () => {
  const { api, calls } = fakeApi();
  const store = new ControllerStore(api);
  await store.load();
  store.update((p) => { p.response.deadzone = 0.2; });
  store.update((p) => { p.response.saturation = 0.8; });
  assert.equal(calls.set.length, 0, 'ancora nel ritardo di 120 ms');
  assert.equal(store.profile.response.deadzone, 0.2, 'change locale immediato');
  await sleep(220);
  assert.equal(calls.set.length, 1, 'una sola scrittura fusa');
  assert.equal(calls.set[0].profiles[0].response.deadzone, 0.2);
  assert.equal(calls.set[0].profiles[0].response.saturation, 0.8);
});

test('config normalizzata adottata solo senza modifiche in volo', async () => {
  const { api, calls } = fakeApi();
  const store = new ControllerStore(api);
  await store.load();

  // senza modifiche in volo: la risposta normalizzata viene adottata
  store.update((p) => { p.name = 'Nuovo'; });
  await store.flush();
  assert.equal(store.profile.name, 'Nuovo');
  assert.equal(store.config.normalized, true);

  // con una modifica in volo: la prima risposta NON viene adottata
  const deferred = [];
  api.controllerSet = (c) => {
    calls.set.push(structuredClone(c));
    const n = calls.set.length; // marker = numero della chiamata
    return new Promise((res) => deferred.push(() => res({
      config: { ...structuredClone(c), normalized: n }, rev: api._nextRev(),
    })));
  };
  store.update((p) => { p.name = 'Primo'; });
  await sleep(160); // il flush è partito, controllerSet in volo
  assert.equal(calls.set.length, 2); // 1 dal test precedente + questo
  store.update((p) => { p.response.deadzone = 0.3; });
  deferred[0](); // risposta del driver alla prima scrittura
  await sleep(10);
  assert.equal(calls.set.length, 3, 'la modifica successiva viene inviata');
  assert.notEqual(store.config.normalized, 2, 'prima risposta non adottata');
  deferred[1](); // risposta alla seconda scrittura
  await sleep(10);
  assert.equal(store.config.normalized, 3, 'ultima risposta adottata');
  assert.equal(store.profile.response.deadzone, 0.3);
});

test('assign/unassign di ogni tipo di controllo', async () => {
  const { api } = fakeApi();
  const store = new ControllerStore(api);
  await store.load();
  for (const control of ALL_CONTROLS) {
    store.assign(control, 27);
    await store.flush();
    assert.equal(controlOf(store.profile, control), 27, `assign ${control}`);
    store.assign(control, null);
    await store.flush();
    assert.equal(controlOf(store.profile, control), null, `unassign ${control}`);
  }
  // lo stesso tasto può stare su più controlli
  store.assign('A', 30);
  store.assign('B', 30);
  await store.flush();
  assert.equal(controlOf(store.profile, 'A'), 30);
  assert.equal(controlOf(store.profile, 'B'), 30);
});

test('applyControl lancia su controllo sconosciuto', () => {
  assert.throws(() => applyControl(sampleProfile(), 'nope', 1));
});

test('profili: nuovo id unico, mai rimuovere l\'ultimo', async () => {
  const { api } = fakeApi();
  const store = new ControllerStore(api);
  await store.load();

  // l'unico profilo non si può eliminare
  store.removeProfile();
  await store.flush();
  assert.equal(store.config.profiles.length, 1);

  store.addProfile('Profile');
  assert.deepEqual(Object.keys(store.profile), ['id', 'name'], 'i valori predefiniti li mette il driver');
  await store.flush();
  assert.equal(store.config.profiles.length, 2);
  const ids = store.config.profiles.map((p) => p.id);
  assert.equal(new Set(ids).size, 2, 'id nuovo unico');
  assert.equal(store.config.active, ids[1], 'il nuovo diventa attivo');

  store.addProfile();
  await store.flush();
  const ids2 = store.config.profiles.map((p) => p.id);
  assert.equal(new Set(ids2).size, 3);

  store.duplicateProfile();
  await store.flush();
  assert.equal(store.config.profiles.length, 4);
  const copy = store.profile;
  assert.notEqual(copy.id, store.config.profiles[0].id);
  assert.match(copy.name, /\(copia\)$/);

  store.renameProfile('  Mio setup  ');
  await store.flush();
  assert.equal(store.profile.name, 'Mio setup');
  store.renameProfile('   ');
  await store.flush();
  assert.equal(store.profile.name, 'Mio setup', 'nome vuoto ignorato');

  store.selectProfile('p1');
  await store.flush();
  assert.equal(store.config.active, 'p1');
  store.selectProfile('inesistente');
  await store.flush();
  assert.equal(store.config.active, 'p1', 'id sconosciuto ignorato');

  // eliminando l'attivo si attiva un altro; l'ultimo resta
  store.removeProfile();
  await store.flush();
  assert.equal(store.config.profiles.length, 3);
  assert.notEqual(store.config.active, 'p1');
  while (store.config.profiles.length > 1) {
    store.removeProfile();
    await store.flush();
  }
  assert.equal(store.config.profiles.length, 1, 'mai l\'ultimo');
});

test('nextProfileId trova il primo id libero', () => {
  const config = sampleConfig();
  assert.equal(nextProfileId(config), 'p2');
  config.profiles.push({ id: 'p2' }, { id: 'p3' });
  assert.equal(nextProfileId(config), 'p4');
});

test('setPower attende l\'invio delle modifiche in sospeso', async () => {
  const { api, calls } = fakeApi();
  const store = new ControllerStore(api);
  await store.load();
  store.update((p) => { p.name = 'In volo'; });
  await store.setPower(false);
  assert.equal(calls.set.length, 1, 'modifica inviata prima del power');
  assert.equal(calls.set[0].profiles[0].name, 'In volo');
  assert.deepEqual(calls.power, [false]);
  assert.equal(store.state.on, false);
});

test('evento controller con rev più nuovo -> ricarica la config', async () => {
  const { api, calls } = fakeApi();
  const store = new ControllerStore(api);
  await store.load();
  let states = 0;
  store.on('state', () => states++);
  const gets = calls.get;
  api.emit('controller', { ev: 'controller', ...sampleState(), rev: 99, stick: [0.5, -0.5] });
  assert.equal(states, 1, 'evento state emesso');
  assert.deepEqual(store.state.stick, [0.5, -0.5]);
  assert.equal(calls.get, gets + 1, 'config ricaricata');
});

test('evento controller con rev più nuovo durante modifiche in volo -> niente ricarica', async () => {
  const { api, calls } = fakeApi();
  const store = new ControllerStore(api);
  await store.load();
  store.update((p) => { p.name = 'Locale'; });
  const gets = calls.get;
  api.emit('controller', { ev: 'controller', ...sampleState(), rev: 99 });
  assert.equal(calls.get, gets, 'modifiche locali in volo: nessuna ricarica');
  await store.flush();
});

test('errore di scrittura -> evento error e ricarica', async () => {
  const { api, calls } = fakeApi();
  const store = new ControllerStore(api);
  await store.load();
  api.controllerSet = async () => { throw new Error('scrittura fallita'); };
  let errorMsg = null;
  store.on('error', (m) => { errorMsg = m; });
  const gets = calls.get;
  store.update((p) => { p.name = 'Da non salvare'; });
  await store.flush();
  assert.equal(errorMsg, 'scrittura fallita');
  assert.equal(calls.get, gets + 1, 'config ricaricata dal driver');
  assert.equal(store.profile.name, 'Profilo 1', 'la modifica fallita è sparita');
});

test('driver vecchio (op sconosciuta) -> available=false', async () => {
  const { api } = fakeApi({ getError: new Error('op sconosciuta: controller_get') });
  const store = new ControllerStore(api);
  let errors = 0;
  store.on('error', () => errors++);
  await store.load();
  assert.equal(store.available, false);
  assert.equal(store.config, null);
  assert.equal(errors, 0, 'nessun evento error per driver vecchio');
});

test('errore di lettura temporaneo -> evento error, available resta true', async () => {
  const { api } = fakeApi({ getError: new Error('il driver non ha risposto in tempo') });
  const store = new ControllerStore(api);
  let errorMsg = null;
  store.on('error', (m) => { errorMsg = m; });
  await store.load();
  assert.equal(errorMsg, 'il driver non ha risposto in tempo');
  assert.equal(store.available, true);
});

const { travelOf, mouseCurve, inverse, createReach } = await import('../js/scope.js');

test('scope: corsa, curva del mouse e inversa', () => {
  assert.equal(travelOf(0), 0);
  assert.equal(travelOf(3.6), 1);
  assert.ok(Math.abs(travelOf(1.775) - 0.5) < 1e-6);
  const m = { vmax: 1000, deadzone: 100, curve: 'ease_out' };
  assert.equal(mouseCurve(0.1, m), 0, 'zona morta in unità al secondo');
  assert.equal(mouseCurve(0.5, m), 0.75);
  assert.ok(Math.abs(inverse((v) => mouseCurve(v, m), 0.75) - 0.5) < 1e-3);
});

test('scope: il punto più lontano resta fino al movimento successivo', () => {
  const r = createReach();
  r.push(0.3, 0); r.push(0.8, 0); r.push(0.2, 0); r.push(0, 0); r.push(0, 0);
  assert.equal(r.max, 0.8);
  assert.deepEqual(r.path.at(-1), [0, 0]);
  r.push(0, -0.4);
  assert.equal(r.max, 0.4);
  assert.equal(r.path.length, 2);
});
