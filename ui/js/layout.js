// Layout della MonsGeek M1 V5 TMR ISO (dev id 4211), generato il 2026-12-19.
//
// - x, y, w, h: posizioni e dimensioni in pixel del disegno della webapp
//   ufficiale (chunk 9e805d92.js, 773 x 299 px; passo dei tasti 46 px = 19.05 mm).
// - index: posizione nella matrice del firmware (colonna x 6 + riga, 0..125),
//   ricavata dal keymap di fabbrica nel dump della flash V501
//   (0x08028800 + 2, 126 voci u32 LE). E' l'indice usato da 0x65/0xE5, dagli
//   eventi di profondita' e da 0x0A. Period (64) e ArrowRight (89) hanno una
//   codifica speciale nel keymap; Fn (65) non ha codice HID: confermato o
//   corretto con gli eventi di profondita'.
// - hid: codice HID di fabbrica (per il keymap); i knob non hanno index.
// - label: etichetta disegnata sul tasto (layout ISO UK della webapp).

export const BOARD = { width: 773, height: 299, pitch: 46 };

export const KEYS = [
  {code: "AudioVolumeDown", x: 721, y: 0, w: 17, h: 52, knob: true, label: ""},
  {code: "VolumeBrightnessToggle3", x: 738, y: 0, w: 18, h: 52, knob: true, label: ""},
  {code: "AudioVolumeUp", x: 756, y: 0, w: 17, h: 52, knob: true, label: ""},
  {code: "Escape", x: 1, y: 11, w: 40, h: 40, index: 0, label: "Esc", hid: 41},
  {code: "F1", x: 60, y: 11, w: 40, h: 40, index: 6, label: "F1", hid: 58},
  {code: "F2", x: 106, y: 11, w: 40, h: 40, index: 12, label: "F2", hid: 59},
  {code: "F3", x: 152, y: 11, w: 40, h: 40, index: 18, label: "F3", hid: 60},
  {code: "F4", x: 198, y: 11, w: 40, h: 40, index: 24, label: "F4", hid: 61},
  {code: "F5", x: 258, y: 11, w: 40, h: 40, index: 30, label: "F5", hid: 62},
  {code: "F6", x: 304, y: 11, w: 40, h: 40, index: 36, label: "F6", hid: 63},
  {code: "F7", x: 350, y: 11, w: 40, h: 40, index: 42, label: "F7", hid: 64},
  {code: "F8", x: 396, y: 11, w: 40, h: 40, index: 48, label: "F8", hid: 65},
  {code: "F9", x: 456, y: 11, w: 40, h: 40, index: 54, label: "F9", hid: 66},
  {code: "F10", x: 502, y: 11, w: 41, h: 40, index: 60, label: "F10", hid: 67},
  {code: "F11", x: 548, y: 11, w: 41, h: 40, index: 66, label: "F11", hid: 68},
  {code: "F12", x: 594, y: 11, w: 40, h: 40, index: 72, label: "F12", hid: 69},
  {code: "Delete", x: 653, y: 11, w: 40, h: 40, index: 78, label: "Del", hid: 76},
  {code: "Backquote", x: 1, y: 66, w: 40, h: 40, index: 1, label: "`~", hid: 53},
  {code: "Digit1", x: 47, y: 66, w: 40, h: 40, index: 7, label: "1!", hid: 30},
  {code: "Digit2", x: 93, y: 66, w: 40, h: 40, index: 13, label: "2@", hid: 31},
  {code: "Digit3", x: 139, y: 66, w: 40, h: 40, index: 19, label: "3#", hid: 32},
  {code: "Digit4", x: 185, y: 66, w: 40, h: 40, index: 25, label: "4$", hid: 33},
  {code: "Digit5", x: 231, y: 66, w: 40, h: 40, index: 31, label: "5%", hid: 34},
  {code: "Digit6", x: 277, y: 66, w: 40, h: 40, index: 37, label: "6^", hid: 35},
  {code: "Digit7", x: 323, y: 66, w: 40, h: 40, index: 43, label: "7&", hid: 36},
  {code: "Digit8", x: 369, y: 66, w: 42, h: 40, index: 49, label: "8*", hid: 37},
  {code: "Digit9", x: 415, y: 66, w: 40, h: 40, index: 55, label: "9(", hid: 38},
  {code: "Digit0", x: 461, y: 66, w: 42, h: 40, index: 61, label: "0)", hid: 39},
  {code: "Minus", x: 507, y: 66, w: 42, h: 40, index: 67, label: "-_", hid: 45},
  {code: "Equal", x: 553, y: 66, w: 41, h: 40, index: 73, label: "=+", hid: 46},
  {code: "Backspace", x: 599, y: 66, w: 94, h: 40, index: 79, label: "Backspace", hid: 42},
  {code: "Home", x: 727, y: 66, w: 40, h: 40, index: 85, label: "Home", hid: 74},
  {code: "Tab", x: 1, y: 112, w: 66, h: 40, index: 2, label: "Tab", hid: 43},
  {code: "KeyQ", x: 73, y: 112, w: 40, h: 40, index: 8, label: "Q", hid: 20},
  {code: "KeyW", x: 119, y: 112, w: 40, h: 40, index: 14, label: "W", hid: 26},
  {code: "KeyE", x: 165, y: 112, w: 40, h: 40, index: 20, label: "E", hid: 8},
  {code: "KeyR", x: 211, y: 112, w: 40, h: 40, index: 26, label: "R", hid: 21},
  {code: "KeyT", x: 257, y: 112, w: 40, h: 40, index: 32, label: "T", hid: 23},
  {code: "KeyY", x: 303, y: 112, w: 40, h: 40, index: 38, label: "Y", hid: 28},
  {code: "KeyU", x: 349, y: 112, w: 40, h: 40, index: 44, label: "U", hid: 24},
  {code: "KeyI", x: 395, y: 112, w: 40, h: 40, index: 50, label: "I", hid: 12},
  {code: "KeyO", x: 441, y: 112, w: 40, h: 40, index: 56, label: "O", hid: 18},
  {code: "KeyP", x: 487, y: 112, w: 40, h: 40, index: 62, label: "P", hid: 19},
  {code: "BracketLeft", x: 533, y: 112, w: 40, h: 40, index: 68, label: "[{", hid: 47},
  {code: "BracketRight", x: 579, y: 112, w: 40, h: 40, index: 74, label: "]}", hid: 48},
  {code: "Enter", x: 631, y: 112, w: 62, h: 86, index: 81, label: "Enter", hid: 40},
  {code: "PageUp", x: 727, y: 112, w: 40, h: 40, index: 86, label: "PgUp", hid: 75},
  {code: "CapsLock", x: 1, y: 158, w: 72, h: 40, index: 3, label: "Caps", hid: 57},
  {code: "KeyA", x: 79, y: 158, w: 40, h: 40, index: 9, label: "A", hid: 4},
  {code: "KeyS", x: 125, y: 158, w: 40, h: 40, index: 15, label: "S", hid: 22},
  {code: "KeyD", x: 171, y: 158, w: 40, h: 40, index: 21, label: "D", hid: 7},
  {code: "KeyF", x: 217, y: 158, w: 40, h: 40, index: 27, label: "F", hid: 9},
  {code: "KeyG", x: 263, y: 158, w: 40, h: 40, index: 33, label: "G", hid: 10},
  {code: "KeyH", x: 309, y: 158, w: 40, h: 40, index: 39, label: "H", hid: 11},
  {code: "KeyJ", x: 355, y: 158, w: 40, h: 40, index: 45, label: "J", hid: 13},
  {code: "KeyK", x: 401, y: 158, w: 40, h: 40, index: 51, label: "K", hid: 14},
  {code: "KeyL", x: 447, y: 158, w: 40, h: 40, index: 57, label: "L", hid: 15},
  {code: "Semicolon", x: 493, y: 158, w: 40, h: 40, index: 63, label: ";:", hid: 51},
  {code: "Quote", x: 539, y: 158, w: 40, h: 40, index: 69, label: "'\"", hid: 52},
  {code: "IntlRo", x: 585, y: 158, w: 40, h: 40, index: 75, label: "#~", hid: 50},
  {code: "PageDown", x: 727, y: 158, w: 40, h: 40, index: 87, label: "PgDn", hid: 78},
  {code: "ShiftLeft", x: 1, y: 204, w: 48, h: 40, index: 4, label: "Shift", hid: 225},
  {code: "IntlBackslash", x: 55, y: 204, w: 43, h: 40, index: 10, label: "\\|", hid: 100},
  {code: "KeyZ", x: 101, y: 204, w: 40, h: 40, index: 16, label: "Z", hid: 29},
  {code: "KeyX", x: 147, y: 204, w: 40, h: 40, index: 22, label: "X", hid: 27},
  {code: "KeyC", x: 193, y: 204, w: 40, h: 40, index: 28, label: "C", hid: 6},
  {code: "KeyV", x: 239, y: 204, w: 40, h: 40, index: 34, label: "V", hid: 25},
  {code: "KeyB", x: 285, y: 204, w: 40, h: 40, index: 40, label: "B", hid: 5},
  {code: "KeyN", x: 331, y: 204, w: 40, h: 40, index: 46, label: "N", hid: 17},
  {code: "KeyM", x: 377, y: 204, w: 40, h: 40, index: 52, label: "M", hid: 16},
  {code: "Comma", x: 423, y: 204, w: 40, h: 40, index: 58, label: ",<", hid: 54},
  {code: "Period", x: 469, y: 204, w: 40, h: 40, index: 64, label: ".>", hid: 55},
  {code: "Slash", x: 515, y: 204, w: 40, h: 40, index: 70, label: "/?", hid: 56},
  {code: "ShiftRight", x: 561, y: 204, w: 98, h: 40, index: 76, label: "Shift", hid: 229},
  {code: "End", x: 727, y: 204, w: 40, h: 40, index: 88, label: "End", hid: 77},
  {code: "ArrowUp", x: 673, y: 212, w: 40, h: 40, index: 82, label: "↑", hid: 82},
  {code: "ControlLeft", x: 1, y: 250, w: 48, h: 40, index: 5, label: "Ctrl", hid: 224},
  {code: "MetaLeft", x: 55, y: 250, w: 48, h: 40, index: 11, label: "Win", hid: 227},
  {code: "AltLeft", x: 109, y: 250, w: 48, h: 40, index: 17, label: "Alt", hid: 226},
  {code: "Space", x: 163, y: 250, w: 312, h: 40, index: 41, label: "Space", hid: 44},
  {code: "AltRight", x: 481, y: 250, w: 40, h: 40, index: 59, label: "Alt Gr", hid: 230},
  {code: "Fn", x: 527, y: 250, w: 40, h: 40, index: 65, label: "Fn"},
  {code: "ControlRight", x: 573, y: 250, w: 40, h: 40, index: 71, label: "Ctrl", hid: 228},
  {code: "ArrowLeft", x: 627, y: 258, w: 40, h: 40, index: 77, label: "←", hid: 80},
  {code: "ArrowDown", x: 673, y: 258, w: 40, h: 40, index: 83, label: "↓", hid: 81},
  {code: "ArrowRight", x: 719, y: 258, w: 40, h: 40, index: 89, label: "→", hid: 79},
];

/** Tasti magnetici (con indice firmware). */
export const MAGNETIC_KEYS = KEYS.filter((k) => Number.isInteger(k.index));

/** Mappa indice firmware -> tasto. */
export const KEY_BY_INDEX = new Map(MAGNETIC_KEYS.map((k) => [k.index, k]));

/** Mappa codice (KeyboardEvent.code) -> tasto. */
export const KEY_BY_CODE = new Map(KEYS.map((k) => [k.code, k]));
