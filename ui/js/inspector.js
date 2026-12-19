// Ispettore del tasto: profondità live con indicatore di attivazione e
// rilascio, grafico della corsa negli ultimi secondi e riepilogo delle
// impostazioni. Segue il tasto premuto sulla tastiera (se attivo) oppure il
// tasto selezionato per ultimo.

import { KEY_BY_INDEX } from './layout.js';
import { t, onLangChange } from './i18n.js';
import { MIXED } from './store.js';

const GRAPH_SECONDS = 4;
const FOLLOW_KEY = 'm1ui.followPress';
const GAUGE_MAX_MM = 4;

export class Inspector {
  constructor(el, store) {
    this.el = el;
    this.store = store;
    this.follow = localStorage.getItem(FOLLOW_KEY) !== '0';
    this.liveKey = null;
    this.liveAt = 0;
    this.shown = undefined;
    this.samples = [];
    this.peak = 0;

    store.on('depth', (keys) => {
      for (const [k] of keys) {
        if (KEY_BY_INDEX.has(k) && store.depth[k] > 0.15) { this.liveKey = k; this.liveAt = performance.now(); }
      }
    });
    store.on('change', () => this.render(true));
    store.on('selection', () => this.render(true));
    onLangChange(() => this.render(true));
    this.render(true);
    const loop = () => { this.tick(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  current() {
    const recent = performance.now() - this.liveAt < 2500;
    if (this.follow && this.liveKey !== null && recent) return this.liveKey;
    return this.store.focus;
  }

  render(force = false) {
    const idx = this.current();
    if (!force && idx === this.shown) return;
    if (idx !== this.shown) { this.samples = []; this.peak = 0; }
    this.shown = idx;
    const s = this.store;
    const k = idx == null ? null : KEY_BY_INDEX.get(idx);
    const followToggle = `
      <label class="toggle small" style="margin-top:14px">
        <input type="checkbox" id="followPress" ${this.follow ? 'checked' : ''}><span></span>
        <em>${t('inspector.follow')}</em>
      </label>`;
    if (!k) {
      this.el.innerHTML = `<div class="section-title">${t('inspector.title')}</div>
        <div class="empty">${t('inspector.pressHint')}</div>${followToggle}`;
      this.bindFollow();
      this.refs = null;
      return;
    }
    const travel = s.keyValue(idx, 'travel');
    const lift = s.keyValue(idx, 'liftTravel');
    const dz = s.keyValue(idx, 'deadzone');
    const tdz = s.keyValue(idx, 'topDeadzone');
    const mode = s.keyValue(idx, 'mode');
    const led = s.led;
    const fmt = (v) => (v == null || v === MIXED ? t('common.unknown') : `${Number(v).toFixed(2)} ${t('unit.mm')}`);
    const num = (v) => (v == null || v === MIXED ? '—' : Number(v).toFixed(2));
    const pct = (mm) => `${Math.max(0, Math.min(100, (mm / GAUGE_MAX_MM) * 100))}%`;
    const ledSwatch = led ? (led.colorKind === 'rainbow' ? 'conic-gradient(red,yellow,lime,cyan,blue,magenta,red)' : led.rgb) : 'transparent';
    this.el.innerHTML = `
      <div class="insp-head">
        <div class="insp-cap" id="inspCap">${escapeHtml(k.label || k.code)}</div>
        <div>
          <div class="insp-title">${escapeHtml(k.code)}</div>
          <div class="insp-sub">${t('inspector.index')} ${idx}${s.selection.size > 1 ? ` · ${t('sel.count', { n: s.selection.size })}` : ''}</div>
        </div>
      </div>
      <div class="insp-depth">
        <div class="gauge" id="gauge">
          ${tdz ? `<div class="zone" style="top:0;height:${pct(tdz)}"></div>` : ''}
          ${dz ? `<div class="zone" style="bottom:0;height:${pct(dz)}"></div>` : ''}
          <div class="fill" id="gaugeFill" style="height:0"></div>
          ${travel != null ? `<div class="mark" style="top:${pct(travel)}"><span>${t('inspector.actuation')}</span></div>` : ''}
          ${lift != null && mode?.rt === false ? `<div class="mark release" style="top:${pct(lift)}"><span>${t('inspector.release')}</span></div>` : ''}
        </div>
        <div>
          <div class="section-title">${t('inspector.depth')}</div>
          <div class="depth-big num" id="depthNum">0.00<small>${t('unit.mm')}</small></div>
          <div class="insp-sub" id="peakNum" style="margin-top:6px">${t('inspector.peak')} 0.00 ${t('unit.mm')}</div>
          <dl class="kv">
            <dt>${t('inspector.actuation')}</dt><dd>${fmt(travel)}</dd>
            <dt>${t('inspector.release')}</dt><dd>${mode?.rt ? '—' : fmt(lift)}</dd>
            <dt>${t('inspector.mode')}</dt><dd>${mode ? t(`mode.${mode.mode}`) : '—'}</dd>
            <dt>RT</dt><dd>${mode?.rt ? `${num(s.keyValue(idx, 'rtPress'))} / ${num(s.keyValue(idx, 'rtLift'))} ${t('unit.mm')}` : t('common.off')}</dd>
          </dl>
        </div>
      </div>
      <div class="section-title">${t('inspector.graph')}</div>
      <canvas class="graph" id="graph"></canvas>
      <dl class="kv">
        <dt>${t('inspector.mapping')}</dt><dd>${escapeHtml(hidName(s.keymapValue(idx)))}</dd>
        <dt>${t('inspector.led')}</dt><dd><span class="swatch" style="background:${ledSwatch}"></span>${led ? t(`lightMode.${modeKey(led.mode)}`) : '—'}</dd>
        <dt>${t('inspector.deadzones')}</dt><dd>${fmt(tdz)} / ${fmt(dz)}</dd>
      </dl>
      ${followToggle}`;
    this.refs = {
      fill: this.el.querySelector('#gaugeFill'),
      num: this.el.querySelector('#depthNum'),
      peak: this.el.querySelector('#peakNum'),
      graph: this.el.querySelector('#graph'),
      cap: this.el.querySelector('#inspCap'),
      travel, lift, rt: !!mode?.rt,
    };
    this.bindFollow();
  }

  bindFollow() {
    const cb = this.el.querySelector('#followPress');
    if (cb) cb.onchange = () => { this.follow = cb.checked; localStorage.setItem(FOLLOW_KEY, cb.checked ? '1' : '0'); this.render(true); };
  }

  tick() {
    const idx = this.current();
    if (idx !== this.shown) this.render(true);
    if (!this.refs || idx == null) return;
    const d = this.store.depth[idx] || 0;
    this.peak = Math.max(this.peak, d);
    const now = performance.now();
    this.samples.push([now, d]);
    while (this.samples.length && now - this.samples[0][0] > GRAPH_SECONDS * 1000) this.samples.shift();
    this.refs.fill.style.height = `${Math.min(100, (d / GAUGE_MAX_MM) * 100)}%`;
    this.refs.num.firstChild.nodeValue = d.toFixed(2);
    this.refs.peak.textContent = `${t('inspector.peak')} ${this.peak.toFixed(2)} ${t('unit.mm')}`;
    const actuated = this.refs.travel != null && d >= this.refs.travel && d > 0.02;
    this.refs.cap.style.setProperty('--keyglow', actuated ? 'var(--accent)' : 'transparent');
    this.refs.cap.style.transform = `translateY(${Math.min(4, d * 1.2)}px)`;
    this.drawGraph(now);
  }

  drawGraph(now) {
    const c = this.refs.graph;
    const w = c.clientWidth; const h = c.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const y = (mm) => 6 + (mm / GAUGE_MAX_MM) * (h - 12);
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#22d3ee';
    // linee guida
    g.strokeStyle = 'rgba(255,255,255,.06)';
    g.lineWidth = 1;
    for (let mm = 1; mm < GAUGE_MAX_MM; mm++) { g.beginPath(); g.moveTo(0, y(mm)); g.lineTo(w, y(mm)); g.stroke(); }
    if (this.refs.travel != null) {
      g.strokeStyle = 'rgba(255,255,255,.55)';
      g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(0, y(this.refs.travel)); g.lineTo(w, y(this.refs.travel)); g.stroke();
      g.setLineDash([]);
    }
    if (this.samples.length < 2) return;
    g.strokeStyle = accent;
    g.lineWidth = 2;
    g.beginPath();
    this.samples.forEach(([ts, d], i) => {
      const x = w - ((now - ts) / (GRAPH_SECONDS * 1000)) * w;
      if (i === 0) g.moveTo(x, y(d)); else g.lineTo(x, y(d));
    });
    g.stroke();
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

import { LIGHT_MODES } from './protocol.js';
function modeKey(id) { return LIGHT_MODES.find((m) => m.id === id)?.key ?? 'unknown'; }

import { KEY_NAMES } from './keycodes.js';
function hidName(hid) {
  if (hid == null) return '—';
  return KEY_NAMES[hid] ?? `HID 0x${hid.toString(16).padStart(2, '0')}`;
}
