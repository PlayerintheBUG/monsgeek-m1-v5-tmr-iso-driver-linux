// Lettore minimo di file GLB (glTF 2.0 binario): nodi con traslazione /
// rotazione / scala, mesh con indici e attributi non compressi. È tutto ciò che
// serve per assets/m1v5.glb e per qualsiasi GLB esportato da Blender senza
// compressione: evita di portarsi dietro il GLTFLoader completo.
// Funzione pura (nessun accesso a Three.js o al DOM), testata in Node.

const MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function accessor(json, bin, index) {
  const a = json.accessors[index];
  const Type = ARRAYS[a.componentType];
  const size = SIZES[a.type];
  if (!Type || !size || a.sparse || a.bufferView === undefined) throw new Error('GLB: accessor non supportato');
  const view = json.bufferViews[a.bufferView];
  const stride = view.byteStride ?? size * Type.BYTES_PER_ELEMENT;
  const start = bin.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const out = new Type(a.count * size);
  if (stride === size * Type.BYTES_PER_ELEMENT) {
    out.set(new Type(bin.buffer.slice(start, start + out.byteLength)));
  } else {
    for (let i = 0; i < a.count; i++) {
      const from = start + i * stride;
      out.set(new Type(bin.buffer.slice(from, from + size * Type.BYTES_PER_ELEMENT)), i * size);
    }
  }
  return { array: out, size, normalized: !!a.normalized };
}

/**
 * @param {ArrayBuffer} buffer
 * @returns {{nodes: {name: string, mesh: number|null, parent: number|null, translation: number[], rotation: number[], scale: number[]}[],
 *            meshes: {name: string, primitives: {attributes: Object, index: Object|null, material: string|null}[]}[]}}
 */
export function parseGlb(buffer) {
  const dv = new DataView(buffer);
  if (buffer.byteLength < 20 || dv.getUint32(0, true) !== MAGIC || dv.getUint32(4, true) !== 2) throw new Error('GLB: intestazione non valida');
  let json = null;
  let bin = null;
  for (let at = 12; at + 8 <= buffer.byteLength;) {
    const len = dv.getUint32(at, true);
    const type = dv.getUint32(at + 4, true);
    if (at + 8 + len > buffer.byteLength) throw new Error('GLB: file troncato');
    const chunk = new Uint8Array(buffer, at + 8, len);
    if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (type === CHUNK_BIN) bin = chunk;
    at += 8 + len;
  }
  if (!json || !bin) throw new Error('GLB: dati mancanti');
  const cache = new Map();
  const read = (i) => {
    if (!cache.has(i)) cache.set(i, accessor(json, bin, i));
    return cache.get(i);
  };
  const meshes = (json.meshes ?? []).map((m) => ({
    name: m.name ?? '',
    primitives: m.primitives.map((p) => ({
      attributes: Object.fromEntries(Object.entries(p.attributes).map(([k, i]) => [k, read(i)])),
      index: p.indices === undefined ? null : read(p.indices),
      material: p.material === undefined ? null : json.materials[p.material].name ?? null,
    })),
  }));
  const nodes = (json.nodes ?? []).map((n) => ({
    name: n.name ?? '', mesh: n.mesh ?? null, parent: null,
    translation: n.translation ?? [0, 0, 0], rotation: n.rotation ?? [0, 0, 0, 1], scale: n.scale ?? [1, 1, 1],
  }));
  (json.nodes ?? []).forEach((n, i) => { for (const c of n.children ?? []) nodes[c].parent = i; });
  return { nodes, meshes };
}
