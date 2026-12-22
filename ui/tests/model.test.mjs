// Modello 3D (assets/m1v5.glb), lettore GLB e posizionamento delle immagini.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGlb } from '../js/glb.js';
import { artMatrix } from '../js/keycaps.js';
import { MAGNETIC_KEYS } from '../js/layout.js';

const file = readFileSync(new URL('../assets/m1v5.glb', import.meta.url));
const buffer = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);

test('il modello ha un nodo per ogni tasto, con le due facce per le scritte', () => {
  const { nodes, meshes } = parseGlb(buffer);
  const byName = new Map(nodes.map((n, i) => [n.name, i]));
  for (const k of MAGNETIC_KEYS) {
    const i = byName.get(`key_${k.code}`);
    assert.ok(i !== undefined, `manca key_${k.code}`);
    for (const side of ['front', 'top']) {
      const l = nodes[byName.get(`${side}_${k.code}`)];
      assert.ok(l, `manca ${side}_${k.code}`);
      assert.equal(l.parent, i);
    }
    const attrs = meshes[nodes[i].mesh].primitives[0].attributes;
    assert.ok(attrs.TEXCOORD_0 && attrs.TEXCOORD_1, `${k.code}: servono due UV`);
  }
  assert.equal(nodes.filter((n) => n.name.startsWith('key_')).length, MAGNETIC_KEYS.length);
  for (const name of ['Case', 'Knob', 'Foot0', 'UsbShell']) assert.ok(byName.has(name), name);
});

test('i tasti non si sovrappongono e stanno dentro la scocca', () => {
  const { nodes, meshes } = parseGlb(buffer);
  const boxes = nodes.filter((n) => n.name.startsWith('key_') && n.name !== 'key_Enter').map((n) => {
    const p = meshes[n.mesh].primitives[0].attributes.POSITION.array;
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      b[0] = Math.min(b[0], p[i]); b[1] = Math.min(b[1], p[i + 2]);
      b[2] = Math.max(b[2], p[i]); b[3] = Math.max(b[3], p[i + 2]);
    }
    const [x, , z] = n.translation;
    return { name: n.name, x0: x + b[0], z0: z + b[1], x1: x + b[2], z1: z + b[3] };
  });
  for (const a of boxes) {
    assert.ok(a.x0 > -166.5 && a.x1 < 166.5 && a.z0 > -70.5 && a.z1 < 70.5, a.name);
    for (const b of boxes) {
      if (a === b) continue;
      assert.ok(a.x1 <= b.x0 || b.x1 <= a.x0 || a.z1 <= b.z0 || b.z1 <= a.z0, `${a.name} / ${b.name}`);
    }
  }
});

test('parseGlb rifiuta file non validi', () => {
  assert.throws(() => parseGlb(new ArrayBuffer(0)));
  assert.throws(() => parseGlb(new ArrayBuffer(64)));
  assert.throws(() => parseGlb(buffer.slice(0, 5000)));
});

const at = (m, x, y) => [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]].map((v) => Math.round(v * 1e6) / 1e6 + 0);
const art = (o) => ({ scale: 1, x: 0, y: 0, rot: 0, ...o });

test('artMatrix: copre l\'area senza deformare, v = 0 in alto', () => {
  const m = artMatrix(art(), 2, [-10, -5, 10, 5]);
  assert.deepEqual(at(m, 0, 0), [0.5, 0.5]);
  assert.deepEqual(at(m, -10, 5), [0, 0]); // angolo in alto a sinistra
  assert.deepEqual(at(m, 10, -5), [1, 1]);
  // immagine quadrata su area 2:1 → l'altezza sborda, la larghezza combacia
  const q = artMatrix(art(), 1, [-10, -5, 10, 5]);
  assert.deepEqual(at(q, -10, 5), [0, 0.25]);
});

test('artMatrix: scala, spostamento e rotazione oraria', () => {
  assert.deepEqual(at(artMatrix(art({ scale: 2 }), 1, [-5, -5, 5, 5]), 5, 5), [0.75, 0.25]);
  // x = 0.5: l'immagine va a destra di mezza area
  assert.deepEqual(at(artMatrix(art({ x: 0.5 }), 1, [-5, -5, 5, 5]), 5, 0), [0.5, 0.5]);
  assert.deepEqual(at(artMatrix(art({ y: 0.5 }), 1, [-5, -5, 5, 5]), 0, -5), [0.5, 0.5]); // y > 0 = verso il basso
  // rot 90° in senso orario: il lato alto dell'immagine finisce a destra
  assert.deepEqual(at(artMatrix(art({ rot: 90 }), 1, [-5, -5, 5, 5]), 5, 0), [0.5, 0]);
});
