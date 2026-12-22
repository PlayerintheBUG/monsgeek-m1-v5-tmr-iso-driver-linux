// Test di js/keycaps.js: normalizzazione del design, pruneImages e KeycapStore
// in memoria. In Node non c'è IndexedDB: la classe deve funzionare lo stesso.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { defaultDesign, normalizeDesign, pruneImages, KeycapStore } = await import('../js/keycaps.js');
const { KEYS } = await import('../js/layout.js');

const KNOB = KEYS.find((k) => k.knob).code; // knob: escludi dai codici validi

test('defaultDesign: forma base', () => {
  assert.deepEqual(defaultDesign(), {
    version: 1, legends: 'front', base: { kind: 'stock' }, colors: {}, board: null, keys: {},
  });
});

test('normalizeDesign: input non oggetto → default', () => {
  for (const bad of [null, undefined, 42, 'x', true, [1, 2]]) {
    assert.deepEqual(normalizeDesign(bad), defaultDesign());
  }
});

test('normalizeDesign: non muta l\'input', () => {
  const input = {
    legends: 'top',
    base: { kind: 'solid', color: '#FF0000' },
    colors: { Escape: '#00FF00' },
    keys: { Escape: { image: 'img', scale: 99, span: ['Escape', 'Nope', 'Escape'] } },
  };
  const snapshot = structuredClone(input);
  const d = normalizeDesign(input);
  assert.deepEqual(input, snapshot, 'input intacto');
  assert.equal(d.legends, 'top');
  assert.deepEqual(d.base, { kind: 'solid', color: '#ff0000' }, 'colore in minuscolo');
  assert.equal(d.colors.Escape, '#00ff00');
  assert.equal(d.keys.Escape.scale, 5, 'scale limitata');
  assert.deepEqual(d.keys.Escape.span, ['Escape'], 'span filtrato e deduplicato');
});

test('normalizeDesign: limiti numerici e NaN/Infinity', () => {
  const art = (patch) => normalizeDesign({ keys: { Escape: { image: 'img', ...patch } } }).keys.Escape;
  assert.equal(art({ scale: 99 }).scale, 5);
  assert.equal(art({ scale: 0 }).scale, 0.2);
  assert.equal(art({ x: 5 }).x, 1);
  assert.equal(art({ y: -5 }).y, -1);
  assert.equal(art({ rot: 999 }).rot, 180);
  assert.equal(art({ rot: -999 }).rot, -180);
  assert.equal(art({ scale: NaN }).scale, 1, 'NaN → default');
  assert.equal(art({ x: Infinity }).x, 0, 'Infinity → default');
  assert.equal(art({ rot: '90' }).rot, 0, 'stringa → default');
  assert.equal(art({}).sides, true, 'sides default true');
  assert.equal(art({ sides: false }).sides, false);
  assert.equal(art({ span: 'Escape' }).span, null, 'span non array → null');
  assert.equal(art({ span: [] }).span, null, 'span vuoto → null');
  assert.equal(art({ span: [KNOB, 'Escape'] }).span.length, 1, 'knob escluso dallo span');
});

test('normalizeDesign: colori e codici', () => {
  const d = normalizeDesign({
    colors: { Escape: '#A1B2C3', KeyA: '#fff', KeyB: 'red', Nope: '#00ff00', [KNOB]: '#00ff00' },
    keys: { Escape: { image: 'img' }, Nope: { image: 'img' }, [KNOB]: { image: 'img' } },
  });
  assert.deepEqual(d.colors, { Escape: '#a1b2c3' }, 'solo #rrggbb e codici validi (no knob)');
  assert.deepEqual(Object.keys(d.keys), ['Escape'], 'solo codici validi');
});

test('normalizeDesign: base e legends', () => {
  assert.deepEqual(normalizeDesign({ base: { kind: 'solid', color: '#FF0000' } }).base, { kind: 'solid', color: '#ff0000' });
  assert.deepEqual(normalizeDesign({ base: { kind: 'solid', color: 'blue' } }).base, { kind: 'stock' }, 'colore invalido → stock');
  assert.deepEqual(normalizeDesign({ base: { kind: ' mystery' } }).base, { kind: 'stock' });
  assert.deepEqual(normalizeDesign({ base: 'x' }).base, { kind: 'stock' });
  assert.equal(normalizeDesign({ legends: 'both' }).legends, 'both');
  assert.equal(normalizeDesign({ legends: 'xyz' }).legends, 'front');
});

test('normalizeDesign: chiavi sconosciute scartate, version forzata', () => {
  const d = normalizeDesign({ version: 99, foo: 'bar', keys: { Escape: { image: 'img', unknown: 1 } } });
  assert.equal(d.version, 1);
  assert.deepEqual(Object.keys(d).sort(), ['base', 'board', 'colors', 'keys', 'legends', 'version']);
  assert.deepEqual(Object.keys(d.keys.Escape).sort(), ['image', 'rot', 'scale', 'sides', 'span', 'x', 'y']);
});

test('normalizeDesign: board e art non validi', () => {
  assert.equal(normalizeDesign({ board: { scale: 2 } }).board, null, 'board senza image → null');
  assert.equal(normalizeDesign({ board: null }).board, null);
  assert.equal(normalizeDesign({ keys: { Escape: { scale: 2 } } }).keys.Escape, undefined, 'art senza image scartato');
  assert.equal(normalizeDesign({ keys: { Escape: 'img' } }).keys.Escape, undefined);
});

test('normalizeDesign: __proto__ non inquina i prototipi', () => {
  const evil = JSON.parse('{"__proto__":{"polluted":true},"legends":"top","colors":{"__proto__":"#ff0000","Escape":"#00ff00"},"keys":{"__proto__":{"image":"x"},"Escape":{"image":"img"}}}');
  const d = normalizeDesign(evil);
  assert.equal({}.polluted, undefined, 'Object.prototype intatto');
  assert.equal(Object.getPrototypeOf(d), Object.prototype);
  assert.equal(d.legends, 'top');
  assert.deepEqual(d.colors, { Escape: '#00ff00' });
  assert.deepEqual(Object.keys(d.keys), ['Escape']);
});

test('pruneImages: id non più usati da board/keys', () => {
  const design = { board: { image: 'a' }, keys: { Escape: { image: 'b' }, KeyA: { image: 'b' } } };
  assert.deepEqual(pruneImages(design, ['a', 'b', 'c']), ['c']);
  assert.deepEqual(pruneImages(design, []), []);
  assert.deepEqual(pruneImages(null, ['a', 'b']), ['a', 'b']);
  assert.deepEqual(pruneImages({ keys: {} }, ['a']), ['a']);
});

test('KeycapStore in memoria: update, applyToKeys, patchKeys, colori, board, reset', () => {
  const store = new KeycapStore();
  assert.deepEqual(store.design, defaultDesign());
  assert.ok(store.images instanceof Map);
  assert.equal(store.images.size, 0);

  const events = [];
  const off = store.on('change', () => events.push('change'));
  store.on('error', () => events.push('error'));

  // update: clona, normalizza, emette change subito (in modo sincrono)
  const before = store.design;
  store.update((d) => { d.legends = 'top'; d.keys.Escape = { image: 'img1', scale: 99 }; });
  assert.equal(events.length, 1, 'change emesso subito');
  assert.equal(store.design.legends, 'top');
  assert.equal(store.design.keys.Escape.scale, 5, 'normalizzato');
  assert.equal(before.legends, 'front', 'il design precedente non è stato mutato');

  // applyToKeys: imposta e rimuove
  store.applyToKeys(['KeyA', 'KeyB'], { image: 'img2' });
  assert.equal(store.design.keys.KeyA.image, 'img2');
  assert.equal(store.design.keys.KeyB.image, 'img2');
  store.applyToKeys(['KeyA'], null);
  assert.ok(!('KeyA' in store.design.keys));

  // patchKeys: modifica solo i campi indicati
  store.patchKeys(['Escape'], { rot: 45 });
  assert.equal(store.design.keys.Escape.rot, 45);
  assert.equal(store.design.keys.Escape.image, 'img1', 'l\'immagine resta');
  store.patchKeys(['KeyC'], { x: 0.5 }); // senza immagine: ignorato
  assert.ok(!('KeyC' in store.design.keys));
  store.patchKeys(['KeyC'], { image: 'img3', y: -0.5 }); // con immagine: creato
  assert.equal(store.design.keys.KeyC.y, -0.5);

  // colori per tasto
  store.setKeyColor(['Escape'], '#FF0000');
  assert.equal(store.design.colors.Escape, '#ff0000');
  store.setKeyColor(['Escape'], 'non-colore'); // scartato dalla normalizzazione
  assert.ok(!('Escape' in store.design.colors));
  store.setKeyColor(['Escape'], '#00ff00');
  store.setKeyColor(['Escape'], null);
  assert.ok(!('Escape' in store.design.colors));

  // board
  store.setBoard({ image: 'board1' });
  assert.equal(store.design.board.image, 'board1');
  store.patchBoard({ scale: 2 });
  assert.equal(store.design.board.scale, 2);
  assert.equal(store.design.board.image, 'board1');
  store.setBoard(null);
  assert.equal(store.design.board, null);

  // reset
  store.reset();
  assert.deepEqual(store.design, defaultDesign());
  assert.ok(events.length >= 8, 'change emesso a ogni operazione');

  off();
  const n = events.length;
  store.update((d) => { d.legends = 'none'; });
  assert.equal(events.length, n, 'dopo disiscrizione niente eventi');
});

test('KeycapStore: load() senza IndexedDB funziona in memoria', async () => {
  assert.equal(typeof indexedDB, 'undefined', 'in Node non c\'è IndexedDB');
  const store = new KeycapStore();
  await store.load(); // non lancia
  assert.deepEqual(store.design, defaultDesign());
});

test('KeycapStore.addImage: tipo e dimensione validati prima della decodifica', async () => {
  const store = new KeycapStore();
  await assert.rejects(store.addImage({ type: 'image/svg+xml', size: 10 }), (e) => e.code === 'type');
  await assert.rejects(store.addImage({ type: 'text/plain', size: 10 }), (e) => e.code === 'type');
  await assert.rejects(store.addImage({ type: 'image/png', size: 26 * 1024 * 1024 }), (e) => e.code === 'size');
  await assert.rejects(store.addImage(null), (e) => e.code === 'type');
});

test('KeycapStore: un\'immagine appena caricata resta protetta finché non viene usata', () => {
  const ks = new KeycapStore();
  ks._fresh.add('nuova');
  ks.update((d) => { d.legends = 'top'; });
  assert.ok(ks._fresh.has('nuova'), 'una modifica qualsiasi non deve scartarla');
  ks.setBoard({ image: 'nuova' });
  assert.equal(ks._fresh.size, 0);
  assert.deepEqual(pruneImages(ks.design, ['nuova']), []);
});
