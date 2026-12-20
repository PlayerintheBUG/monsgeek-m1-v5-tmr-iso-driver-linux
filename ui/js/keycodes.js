// Codici HID (usage page 0x07, tastiera) usati dal keymap: nome breve e
// gruppi per il selettore della funzione. Si assegnano solo tasti "normali"
// (codifica [0, 0, hid, 0], verificata sul V501); le altre voci lette dalla
// tastiera (combinazioni, mouse, macro…) sono solo descritte (entryLabel).

import { parseKeymapEntry } from './protocol.js';

export const KEY_NAMES = {};
export const KEY_GROUPS = [];

function group(id, entries) {
  const keys = [];
  for (const [hid, name] of entries) { KEY_NAMES[hid] = name; keys.push({ hid, name }); }
  KEY_GROUPS.push({ id, keys });
}

group('letters', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((c, i) => [0x04 + i, c]));
group('digits', [[0x1e, '1'], [0x1f, '2'], [0x20, '3'], [0x21, '4'], [0x22, '5'], [0x23, '6'], [0x24, '7'], [0x25, '8'], [0x26, '9'], [0x27, '0']]);
group('function', Array.from({ length: 12 }, (_, i) => [0x3a + i, `F${i + 1}`]).concat(
  Array.from({ length: 12 }, (_, i) => [0x68 + i, `F${i + 13}`]),
));
group('modifiers', [[0xe0, 'L Ctrl'], [0xe1, 'L Shift'], [0xe2, 'L Alt'], [0xe3, 'L Win'], [0xe4, 'R Ctrl'], [0xe5, 'R Shift'], [0xe6, 'R Alt'], [0xe7, 'R Win']]);
group('editing', [[0x28, 'Enter'], [0x29, 'Esc'], [0x2a, 'Backspace'], [0x2b, 'Tab'], [0x2c, 'Space'], [0x39, 'Caps Lock'], [0x49, 'Insert'], [0x4c, 'Delete'], [0x65, 'Menu']]);
group('navigation', [[0x4a, 'Home'], [0x4d, 'End'], [0x4b, 'Page Up'], [0x4e, 'Page Down'], [0x52, '↑'], [0x51, '↓'], [0x50, '←'], [0x4f, '→']]);
group('symbols', [[0x2d, '-'], [0x2e, '='], [0x2f, '['], [0x30, ']'], [0x31, '\\'], [0x32, '#'], [0x33, ';'], [0x34, "'"], [0x35, '`'], [0x36, ','], [0x37, '.'], [0x38, '/'], [0x64, '\\ (ISO)']]);
group('system', [[0x46, 'Print Screen'], [0x47, 'Scroll Lock'], [0x48, 'Pause'], [0x53, 'Num Lock']]);
group('numpad', [[0x54, 'KP /'], [0x55, 'KP *'], [0x56, 'KP -'], [0x57, 'KP +'], [0x58, 'KP Enter'], [0x59, 'KP 1'], [0x5a, 'KP 2'], [0x5b, 'KP 3'], [0x5c, 'KP 4'], [0x5d, 'KP 5'], [0x5e, 'KP 6'], [0x5f, 'KP 7'], [0x60, 'KP 8'], [0x61, 'KP 9'], [0x62, 'KP 0'], [0x63, 'KP .']]);

/** Codice HID dal codice KeyboardEvent.code (per "premi un tasto"). */
export const HID_BY_CODE = {
  Escape: 0x29, Backquote: 0x35, Tab: 0x2b, CapsLock: 0x39, ShiftLeft: 0xe1, ControlLeft: 0xe0, MetaLeft: 0xe3,
  AltLeft: 0xe2, Space: 0x2c, AltRight: 0xe6, ControlRight: 0xe4, ShiftRight: 0xe5, MetaRight: 0xe7, Enter: 0x28,
  Backspace: 0x2a, Delete: 0x4c, Insert: 0x49, Home: 0x4a, End: 0x4d, PageUp: 0x4b, PageDown: 0x4e,
  ArrowUp: 0x52, ArrowDown: 0x51, ArrowLeft: 0x50, ArrowRight: 0x4f, Minus: 0x2d, Equal: 0x2e,
  BracketLeft: 0x2f, BracketRight: 0x30, Backslash: 0x31, Semicolon: 0x33, Quote: 0x34, Comma: 0x36,
  Period: 0x37, Slash: 0x38, IntlBackslash: 0x64, PrintScreen: 0x46, ScrollLock: 0x47, Pause: 0x48,
  ContextMenu: 0x65,
};
for (let i = 0; i < 26; i++) HID_BY_CODE[`Key${String.fromCharCode(65 + i)}`] = 0x04 + i;
for (let i = 1; i <= 9; i++) HID_BY_CODE[`Digit${i}`] = 0x1d + i;
HID_BY_CODE.Digit0 = 0x27;
for (let i = 1; i <= 12; i++) HID_BY_CODE[`F${i}`] = 0x39 + i;

/** Nome di un codice HID (o "HID 0x..") */
export function hidName(hid) {
  if (hid == null) return '—';
  return KEY_NAMES[hid] ?? `HID 0x${hid.toString(16).padStart(2, '0')}`;
}

/** Descrizione leggibile di una voce del keymap da 4 byte. `t` = funzione i18n. */
export function entryLabel(entry, t) {
  if (!entry) return t('common.unknown');
  const e = parseKeymapEntry(entry);
  switch (e.type) {
    case 'key': return hidName(e.hid);
    case 'disabled': return t('keymap.disabled');
    case 'combo': return e.keys.map(hidName).join(' + ');
    case 'action': return t(`action.${e.id}`);
    case 'macro': return `${t('keymap.macro', { n: e.index + 1 })} (${t(`keymap.macroMode.${e.mode}`)})`;
    case 'snap': return t('keymap.snap', { key: hidName(e.hid) });
    case 'modtap': return t('keymap.modtap', { key: hidName(e.hid), key2: hidName(e.hid2) });
    default: return `${t('keymap.special')} (${e.raw.map((b) => b.toString(16).padStart(2, '0')).join(' ')})`;
  }
}
