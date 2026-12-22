// Materiale dei keycap: MeshStandardMaterial con colore di base (sfumatura
// originale o tinta), immagine personalizzata e luce dei LED che risale i lati.
//
// Le UV del modello sono in millimetri dal centro del tasto (vedi
// tools/model/build_keyboard.py): `capA` è il tasto "aperto" come la dima di
// stampa (faccia in mezzo, lati ribaltati fuori), `capB` è uguale ma con i lati
// schiacciati nello spazio visibile fra un tasto e l'altro, così un'immagine
// stesa su tutta la tastiera continua da un tasto al successivo.

import * as THREE from 'three';

export const SIDE_K = 0.39; // come SIDE_K nello script Blender

// Set originale: dal grigio chiaro della fila F al nero dell'ultima fila.
// Posizione = mm dal bordo alto della fila F al centro di ogni fila.
export const STOCK_ROWS = [
  [9.5, '#c9c8cb'], [33.3, '#a3a2a5'], [52.4, '#7e7d80'], [71.4, '#636265'], [90.5, '#454446'], [109.5, '#232325'],
];
const FIELD_CENTER = 59.5; // mm: centro della scocca nello stesso riferimento

/** Colore originale di un tasto con centro a `z` mm (positivo verso il fronte). */
export function stockColorAt(z) {
  const y = z + FIELD_CENTER;
  let i = 0;
  while (i < STOCK_ROWS.length - 2 && y > STOCK_ROWS[i + 1][0]) i++;
  const [y0, c0] = STOCK_ROWS[i];
  const [y1, c1] = STOCK_ROWS[i + 1];
  return new THREE.Color(c0).lerp(new THREE.Color(c1), Math.max(0, Math.min(1, (y - y0) / (y1 - y0))));
}

const VERTEX_HEAD = `
attribute vec2 capA; attribute vec2 capB;
varying vec2 vCapA; varying vec2 vCapB;
`;

const FRAGMENT_HEAD = `
varying vec2 vCapA; varying vec2 vCapB;
uniform vec2 uKey;            // centro del tasto (mm, y verso il retro)
uniform vec4 uBase;           // colore di base; a = 0: sfumatura originale
uniform vec3 uRow[6];
uniform float uRowY[6];
uniform sampler2D uArt;
uniform mat3 uArtUv;          // mm -> coordinate dell'immagine
uniform vec3 uArtMode;        // x: immagine presente, y: 1 = riferimento tastiera, z: anche sui lati
uniform vec3 uLed;
uniform vec3 uTint;
float capSide() { return distance(vCapA, vCapB) / (1.0 - ${SIDE_K.toFixed(2)}); }
`;

const FRAGMENT_COLOR = `
float side = capSide();
vec3 capColor = uBase.rgb;
if (uBase.a < 0.5) {
  float y = ${FIELD_CENTER.toFixed(1)} - (uKey.y + vCapB.y);
  capColor = uRow[0];
  for (int i = 0; i < 5; i++) capColor = mix(capColor, uRow[i + 1], clamp((y - uRowY[i]) / (uRowY[i + 1] - uRowY[i]), 0.0, 1.0));
}
if (uArtMode.x > 0.5) {
  vec2 p = uArtMode.y > 0.5 ? uKey + vCapB : vCapA;
  vec2 st = (uArtUv * vec3(p, 1.0)).xy;
  vec4 art = texture2D(uArt, st);
  vec2 inside = step(vec2(0.0), st) * step(st, vec2(1.0));
  float cover = art.a * inside.x * inside.y * mix(1.0 - smoothstep(0.0, 0.35, side), 1.0, uArtMode.z);
  capColor = mix(capColor, art.rgb, cover);
}
// ombra fra un tasto e l'altro: i lati scuriscono verso il basso
diffuseColor.rgb = capColor * mix(1.0, 0.42, smoothstep(0.5, 12.5, side));
`;

const FRAGMENT_EMISSIVE = `
totalEmissiveRadiance += uTint + uLed * smoothstep(5.5, 13.0, side) * 0.55;
`;

let blank = null;

/** Un materiale per tasto; il programma GPU è condiviso fra tutti. */
export function makeCapMaterial(keyPos) {
  blank ??= new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  blank.needsUpdate = true;
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.58, metalness: 0 });
  mat.uniforms = {
    uKey: { value: keyPos },
    uBase: { value: new THREE.Vector4(0, 0, 0, 0) },
    uRow: { value: STOCK_ROWS.map(([, c]) => new THREE.Color(c)) },
    uRowY: { value: STOCK_ROWS.map(([y]) => y) },
    uArt: { value: blank },
    uArtUv: { value: new THREE.Matrix3() },
    uArtMode: { value: new THREE.Vector3(0, 0, 0) },
    uLed: { value: new THREE.Color(0) },
    uTint: { value: new THREE.Color(0) },
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, mat.uniforms);
    shader.vertexShader = VERTEX_HEAD + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvCapA = capA; vCapB = capB;');
    shader.fragmentShader = FRAGMENT_HEAD + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAGMENT_COLOR}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${FRAGMENT_EMISSIVE}`);
  };
  mat.customProgramCacheKey = () => 'm1-keycap';
  return mat;
}

export const NO_ART = () => blank;
