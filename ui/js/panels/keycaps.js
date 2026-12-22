// Pannello "Keycap": anteprima grafica dei keycap personalizzati (immagini e
// colori). È SOLO sullo schermo: non scrive nulla sulla tastiera, non usa la
// bozza né il pulsante Applica. Lo stato vive in ctx.keycaps (KeycapStore).

import { addStrings } from '../i18n.js';

addStrings('it', {
  keycaps: {
    title: 'Keycap',
    lead: 'Anteprima grafica dei keycap personalizzati: è solo sullo schermo. Le immagini restano in questo browser e nulla viene scritto sulla tastiera.',
    applyTo: 'Applica a',
    applyAll: 'Tutta la tastiera',
    applySelection: 'Ogni tasto selezionato',
    applySpan: 'Stesa sui tasti selezionati',
    selectKeysNotice: 'Seleziona i tasti sul modello.',
    image: 'Immagine',
    dropHere: "Trascina qui un'immagine o clicca per scegliere il file (PNG, JPEG, WebP, AVIF, GIF)",
    currentImage: 'Immagine attuale',
    noImage: 'Nessuna immagine',
    remove: 'Rimuovi',
    reuse: 'Immagini caricate (clic per riusarle)',
    scale: 'Scala',
    offsetX: 'Spostamento X',
    offsetY: 'Spostamento Y',
    rotation: 'Rotazione',
    sides: 'Anche sui lati',
    colorTitle: 'Colore dei keycap',
    colorStock: 'Originale sfumato',
    colorSolid: 'Tinta unita',
    selectedColor: 'Colore dei tasti selezionati',
    restore: 'Ripristina',
    legends: 'Scritte',
    legendsFront: 'Fronte',
    legendsTop: 'Sopra',
    legendsBoth: 'Entrambe',
    legendsNone: 'Nessuna',
    reset: 'Ripristina keycap originali',
    resetConfirm: 'Ripristinare i keycap originali? Le personalizzazioni salvate in questo browser andranno perse.',
    added: 'Immagine aggiunta',
    errType: 'Formato non supportato: usa PNG, JPEG, WebP, AVIF o GIF (no SVG).',
    errSize: "L'immagine supera i 25 MB.",
    errDecode: "Impossibile decodificare l'immagine.",
  },
});
addStrings('en', {
  keycaps: {
    title: 'Keycaps',
    lead: 'Graphic preview of custom keycaps: it is only on screen. Images stay in this browser and nothing is written to the keyboard.',
    applyTo: 'Apply to',
    applyAll: 'Whole keyboard',
    applySelection: 'Each selected key',
    applySpan: 'Stretched over selected keys',
    selectKeysNotice: 'Select keys on the model.',
    image: 'Image',
    dropHere: 'Drag an image here or click to choose a file (PNG, JPEG, WebP, AVIF, GIF)',
    currentImage: 'Current image',
    noImage: 'No image',
    remove: 'Remove',
    reuse: 'Loaded images (click to reuse)',
    scale: 'Scale',
    offsetX: 'Offset X',
    offsetY: 'Offset Y',
    rotation: 'Rotation',
    sides: 'Also on the sides',
    colorTitle: 'Keycap color',
    colorStock: 'Original gradient',
    colorSolid: 'Solid tint',
    selectedColor: 'Selected keys color',
    restore: 'Restore',
    legends: 'Legends',
    legendsFront: 'Front',
    legendsTop: 'Top',
    legendsBoth: 'Both',
    legendsNone: 'None',
    reset: 'Restore original keycaps',
    resetConfirm: 'Restore original keycaps? Customizations saved in this browser will be lost.',
    added: 'Image added',
    errType: 'Unsupported format: use PNG, JPEG, WebP, AVIF or GIF (no SVG).',
    errSize: 'The image exceeds 25 MB.',
    errDecode: 'Could not decode the image.',
  },
});

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') el.setAttribute('style', v);
    else if (v !== null && v !== undefined) el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

const fmtNum = (v) => String(Math.round(v * 100) / 100);

const LEGEND_OPTIONS = [
  ['front', 'keycaps.legendsFront'],
  ['top', 'keycaps.legendsTop'],
  ['both', 'keycaps.legendsBoth'],
  ['none', 'keycaps.legendsNone'],
];

const ERR_KEYS = { type: 'keycaps.errType', size: 'keycaps.errSize', decode: 'keycaps.errDecode' };

export function mount(el, ctx) {
  const { store, kb, t, toast, layout, keycaps } = ctx;

  const cleanups = [];
  function on(target, ev, fn, opts) {
    target.addEventListener(ev, fn, opts);
    cleanups.push(() => target.removeEventListener(ev, fn, opts));
  }

  const section = (titleKey, ...children) => h('div', { class: 'section' },
    h('h3', { class: 'section-title', text: t(titleKey) }), ...children);

  el.append(h('h2', { text: t('keycaps.title') }));
  el.append(h('p', { class: 'lead', text: t('keycaps.lead') }));

  // ------------------------------------------- destinazione ("Applica a")
  let dest = store.selection.size ? 'selection' : 'all'; // 'all' = board | 'selection' | 'span'
  const destChips = [
    ['all', 'keycaps.applyAll'],
    ['selection', 'keycaps.applySelection'],
    ['span', 'keycaps.applySpan'],
  ].map(([id, label]) => {
    const c = h('button', { class: 'chip', text: t(label) });
    c.onclick = () => { dest = id; update(); };
    return { id, c };
  });
  const selNotice = h('div', { class: 'notice', text: t('keycaps.selectKeysNotice') });
  el.append(section('keycaps.applyTo',
    h('div', { class: 'card', style: 'display:grid;gap:10px' },
      h('div', { class: 'chips' }, ...destChips.map((x) => x.c)),
      selNotice)));

  // ------------------------------------------------------------ immagine
  const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/avif,image/gif', style: 'display:none' });
  el.append(fileInput);
  const dropzone = h('div', { class: 'keycap-drop', text: t('keycaps.dropHere') });
  dropzone.onclick = () => fileInput.click();
  on(dropzone, 'dragover', (e) => e.preventDefault());
  // Un file lasciato fuori dal riquadro non deve far uscire il browser dalla pagina.
  for (const ev of ['dragover', 'drop']) on(window, ev, (e) => e.preventDefault());
  on(dropzone, 'drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) handleFile(f);
  });
  on(fileInput, 'change', () => {
    const f = fileInput.files?.[0];
    fileInput.value = '';
    if (f) handleFile(f);
  });

  const currentThumb = h('div', { class: 'keycap-thumb' });
  const removeBtn = h('button', { class: 'ghost', text: t('keycaps.remove') });
  removeBtn.onclick = () => removeCurrent();

  // Slider sull'Art della destinazione (board oppure tasti selezionati con immagine).
  const sliders = [];
  function makeSlider(labelKey, field, min, max, step) {
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
    const value = h('span', { class: 'field-value' });
    const fill = () => input.style.setProperty('--p', `${((Number(input.value) - min) / (max - min)) * 100}%`);
    on(input, 'input', () => {
      const v = Number(input.value);
      value.textContent = fmtNum(v);
      value.classList.remove('mixed');
      fill();
      patchTargets({ [field]: v });
    });
    fill();
    sliders.push({ input, value, fill, field });
    return h('div', { class: 'field' },
      h('div', { class: 'field-head' },
        h('span', { class: 'field-label', text: t(labelKey) }), value),
      input);
  }

  const sidesInput = h('input', { type: 'checkbox' });
  on(sidesInput, 'change', () => patchTargets({ sides: sidesInput.checked }));
  const sidesToggle = h('label', { class: 'toggle' },
    sidesInput, h('span'), h('em', { text: t('keycaps.sides') }));

  const reuseRow = h('div', { class: 'chips' });

  el.append(section('keycaps.image',
    h('div', { class: 'card', style: 'display:grid;gap:12px' },
      dropzone,
      h('div', { class: 'keycap-row' },
        h('span', { class: 'field-label', text: t('keycaps.currentImage') }),
        currentThumb, removeBtn),
      h('div', { class: 'grid-2' },
        makeSlider('keycaps.scale', 'scale', 0.2, 5, 0.05),
        makeSlider('keycaps.rotation', 'rot', -180, 180, 1),
        makeSlider('keycaps.offsetX', 'x', -1, 1, 0.01),
        makeSlider('keycaps.offsetY', 'y', -1, 1, 0.01)),
      sidesToggle,
      h('div', {},
        h('div', { class: 'field-label', style: 'margin-bottom:6px', text: t('keycaps.reuse') }),
        reuseRow))));

  // ------------------------------------------------- colore dei keycap
  const stockChip = h('button', { class: 'chip', text: t('keycaps.colorStock') });
  stockChip.onclick = () => keycaps.update((d) => { d.base = { kind: 'stock' }; });
  const baseColorInput = h('input', { type: 'color' });
  baseColorInput.value = '#808080';
  const solidChip = h('button', { class: 'chip', text: t('keycaps.colorSolid') });
  solidChip.onclick = () => keycaps.update((d) => { d.base = { kind: 'solid', color: baseColorInput.value }; });
  on(baseColorInput, 'input', () => keycaps.update((d) => { d.base = { kind: 'solid', color: baseColorInput.value }; }));

  const selColorInput = h('input', { type: 'color' });
  selColorInput.value = '#ffffff';
  const restoreColorBtn = h('button', { class: 'ghost', text: t('keycaps.restore') });
  on(selColorInput, 'input', () => {
    const codes = selectedCodes();
    if (codes.length) keycaps.setKeyColor(codes, selColorInput.value);
  });
  restoreColorBtn.onclick = () => keycaps.setKeyColor(selectedCodes(), null);

  el.append(section('keycaps.colorTitle',
    h('div', { class: 'card', style: 'display:grid;gap:10px' },
      h('div', { class: 'chips', style: 'align-items:center' }, stockChip, solidChip, baseColorInput),
      h('div', { class: 'field' },
        h('div', { class: 'field-head' }, h('span', { class: 'field-label', text: t('keycaps.selectedColor') })),
        h('div', { class: 'chips', style: 'align-items:center' }, selColorInput, restoreColorBtn)))));

  // ------------------------------------------------------------- scritte
  const legendChips = LEGEND_OPTIONS.map(([v, label]) => {
    const c = h('button', { class: 'chip', text: t(label) });
    c.onclick = () => keycaps.update((d) => { d.legends = v; });
    return { v, c };
  });
  el.append(section('keycaps.legends', h('div', { class: 'chips' }, ...legendChips.map((x) => x.c))));

  // ------------------------------------------------------------- reset
  const resetBtn = h('button', { class: 'ghost', text: t('keycaps.reset') });
  resetBtn.onclick = () => { if (confirm(t('keycaps.resetConfirm'))) keycaps.reset(); };
  el.append(h('div', { class: 'section' }, resetBtn));

  // --------------------------------------------------------------- logica
  function selectedCodes() {
    const codes = [];
    for (const i of store.selection) {
      const k = layout.KEY_BY_INDEX.get(i);
      if (k) codes.push(k.code);
    }
    return codes;
  }

  // Art della destinazione corrente: board oppure tasti selezionati con immagine.
  function targetArts() {
    const d = keycaps.design;
    if (dest === 'all') return d.board ? [d.board] : [];
    return selectedCodes().map((c) => d.keys[c]).filter(Boolean);
  }

  function patchTargets(patch) {
    if (dest === 'all') {
      if (keycaps.design.board) keycaps.patchBoard(patch);
      return;
    }
    const codes = selectedCodes().filter((c) => keycaps.design.keys[c]);
    if (codes.length) keycaps.patchKeys(codes, patch);
  }

  function applyImage(id) {
    if (dest === 'all') { keycaps.setBoard({ image: id }); return; }
    const codes = selectedCodes();
    if (!codes.length) { toast(t('keycaps.selectKeysNotice'), '', 3500); return; }
    keycaps.applyToKeys(codes, dest === 'span' ? { image: id, span: codes } : { image: id, sides: false });
  }

  function removeCurrent() {
    if (dest === 'all') { keycaps.setBoard(null); return; }
    const codes = selectedCodes();
    if (codes.length) keycaps.applyToKeys(codes, null);
  }

  async function handleFile(file) {
    try {
      const id = await keycaps.addImage(file);
      applyImage(id);
      toast(t('keycaps.added'), 'good', 2500);
    } catch (e) {
      toast(t(ERR_KEYS[e.code] ?? 'keycaps.errDecode'), 'bad', 6000);
    }
  }

  // Miniatura disegnata su canvas dall'ImageBitmap (niente innerHTML con dati utente).
  function thumbCanvas(bitmap) {
    const w = 56;
    const hgt = 40;
    const dpr = window.devicePixelRatio || 1;
    const c = document.createElement('canvas');
    c.width = Math.round(w * dpr);
    c.height = Math.round(hgt * dpr);
    c.style.width = `${w}px`;
    c.style.height = `${hgt}px`;
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    const s = Math.min(w / bitmap.width, hgt / bitmap.height);
    const dw = bitmap.width * s;
    const dh = bitmap.height * s;
    g.drawImage(bitmap, (w - dw) / 2, (hgt - dh) / 2, dw, dh);
    return c;
  }

  let thumbSig = null;
  function refreshCurrentThumb(arts) {
    const id = arts[0]?.image ?? null;
    const sig = `${id ?? ''}|${id && keycaps.images.has(id) ? 1 : 0}`;
    if (sig === thumbSig) return;
    thumbSig = sig;
    currentThumb.textContent = '';
    const bitmap = id ? keycaps.images.get(id) : null;
    if (bitmap) currentThumb.append(thumbCanvas(bitmap));
    else currentThumb.textContent = t('keycaps.noImage');
  }

  let reuseSig = null;
  function refreshReuse() {
    const sig = [...keycaps.images.keys()].join(',');
    if (sig === reuseSig) return;
    reuseSig = sig;
    reuseRow.textContent = '';
    for (const [id, bitmap] of keycaps.images) {
      const b = h('button', { class: 'chip keycap-thumb-btn', title: id });
      b.append(thumbCanvas(bitmap));
      b.onclick = () => applyImage(id);
      reuseRow.append(b);
    }
    reuseRow.style.display = keycaps.images.size ? '' : 'none';
  }

  function refreshSliders(arts) {
    for (const s of sliders) {
      const focused = document.activeElement === s.input;
      const empty = arts.length === 0;
      // senza toccare il focus: se lo slider è attivo il suo valore non si sovrascrive
      if (!focused) {
        s.input.disabled = empty;
        s.input.value = String(empty ? (s.field === 'scale' ? 1 : 0) : arts[0][s.field]);
      }
      const mixed = !empty && arts.some((a) => a[s.field] !== arts[0][s.field]);
      if (mixed) {
        s.value.textContent = t('sel.mixed');
        s.value.classList.add('mixed');
      } else if (!empty) {
        s.value.textContent = fmtNum(arts[0][s.field]);
        s.value.classList.remove('mixed');
      } else {
        s.value.textContent = '—';
        s.value.classList.remove('mixed');
      }
      s.fill();
    }
    if (document.activeElement !== sidesInput) {
      sidesInput.disabled = arts.length === 0;
      sidesInput.checked = arts.length ? arts.every((a) => a.sides) : true;
    }
  }

  function refreshColors(codes) {
    const base = keycaps.design.base;
    stockChip.classList.toggle('active', base.kind === 'stock');
    solidChip.classList.toggle('active', base.kind === 'solid');
    if (base.kind === 'solid' && document.activeElement !== baseColorInput) baseColorInput.value = base.color;

    selColorInput.disabled = !codes.length;
    restoreColorBtn.disabled = !codes.length;
    const uniq = [...new Set(codes.map((c) => keycaps.design.colors[c]).filter(Boolean))];
    if (uniq.length === 1 && document.activeElement !== selColorInput) selColorInput.value = uniq[0];
  }

  // --------------------------------------------------------------- update
  // Chiamato a ogni cambio di selezione/stato: aggiorna i controlli senza
  // ricostruire il DOM e senza togliere il focus agli slider.
  function update() {
    const codes = selectedCodes();
    const arts = targetArts();

    for (const { id, c } of destChips) c.classList.toggle('active', id === dest);
    selNotice.style.display = dest !== 'all' && !codes.length ? '' : 'none';

    refreshCurrentThumb(arts);
    removeBtn.disabled = arts.length === 0;
    refreshSliders(arts);
    refreshReuse();
    refreshColors(codes);
    for (const { v, c } of legendChips) c.classList.toggle('active', keycaps.design.legends === v);
  }

  const offKeycaps = keycaps.on('change', update);
  kb.setSelectionTint?.(false); // il colore della selezione falserebbe l'anteprima

  update();
  return {
    update,
    destroy() {
      offKeycaps();
      kb.setSelectionTint?.(true);
      for (const fn of cleanups) fn();
    },
  };
}
