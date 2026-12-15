'use strict';
/* Handschrift: eigene Buchstaben erfassen und Text damit setzen.
   Koordinaten der Zeichen: 1 Einheit = x-Höhe. Grundlinie y = 0, Mittellinie y = -1,
   Oberlinie y = -2, Unterlinie y = +1 (y wächst nach unten wie im Canvas).
   Ein Strich ist ein flaches Array [x, y, druck, x, y, druck, ...]. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const DPR = () => Math.min(window.devicePixelRatio || 1, 3);

const PAD_TOP = 2.45;   // Abstand Oberkante Schreibfeld bis Grundlinie
const PAD_H = 3.85;     // Gesamthöhe Schreibfeld
const MAX_CANVAS_PX = 16e6; // iPad-Safari-Grenze für Canvas-Fläche

const GROUPS = [
  { id: 'lower', title: 'Kleinbuchstaben', chars: [...'abcdefghijklmnopqrstuvwxyzäöüß'] },
  { id: 'upper', title: 'Großbuchstaben', chars: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜ'] },
  { id: 'digits', title: 'Ziffern', chars: [...'0123456789'] },
  { id: 'punct', title: 'Satzzeichen', chars: [...'.,:;!?-\'"„“()/&+=%€@*'] },
];
const PAIR_SUGGEST = ['ch', 'ck', 'sch', 'st', 'ei', 'ie', 'en', 'er', 'nd', 'ng', 'te', 'un', 'tt', 'll', 'ss'];
const INKS = [
  { name: 'Schwarz', value: '#1b1d22' },
  { name: 'Königsblau', value: '#22379c' },
  { name: 'Blaugrau', value: '#33435e' },
];
const PAGE_A4 = { w: 1654, h: 2339 }; // A4 bei 200 dpi
const GN = window.GoodNotes;           // Seite in GoodNotes-Einheiten, Karo 16 pt
const PAGE_GN = { w: GN.PAGE.w, h: GN.PAGE.h };
const PAGE_MODES = ['gn', 'a4', 'bg', 'crop'];

const DEFAULTS = {
  theme: 'auto', cells: 3, target: 3, pairs: [],
  size: 0.36, letterSpace: 0.1, wordSpace: 0.75, penMm: 0.5, slant: 0,
  color: '#22379c', jitter: 0.35, seed: 4711,
  page: 'a4', lineGap: 86, firstLine: 250, marginL: 150, marginR: 120, lift: 0.04, cropWidth: 1600,
  showLines: true, exportLines: false, exportScale: 2,
  gnBoxes: 2, gnFirst: 4, gnLeft: 2, gnRight: 1,
};

const CONTROLS = {
  font: [
    { k: 'size', label: 'Schriftgröße', min: 0.15, max: 1.5, hardMin: 0.02, step: 0.01, mul: 100, unit: '%' },
    { k: 'letterSpace', label: 'Buchstabenabstand', min: -0.3, max: 2, hardMin: -2, step: 0.01, mul: 100, unit: '%' },
    { k: 'wordSpace', label: 'Wortabstand', min: 0.2, max: 6, hardMin: 0, step: 0.01, mul: 100, unit: '%' },
    { k: 'penMm', label: 'Stiftdicke', min: 0.1, max: 5, hardMin: 0.02, step: 0.05, mul: 1, unit: 'mm', dec: 2,
      presets: [{ label: 'Fein', v: 0.3 }, { label: 'Mittel', v: 0.5 }, { label: 'Dick', v: 0.9 }] },
    { k: 'slant', label: 'Neigung', min: -30, max: 30, hardMin: -70, hardMax: 70, step: 0.5, mul: 1, unit: '°', dec: 1 },
  ],
  page: [
    { k: 'lineGap', label: 'Zeilenabstand', min: 20, max: 600, hardMin: 5, step: 1, mul: 1, unit: 'px', modes: 'a4 bg crop' },
    { k: 'gnBoxes', label: 'Zeilenabstand', min: 1, max: 10, hardMin: 0.5, step: 0.5, mul: 1, unit: 'Kästchen', dec: 1, modes: 'gn' },
    { k: 'gnFirst', label: 'Erste Zeile von oben', min: 1, max: 30, step: 1, mul: 1, unit: 'Kästchen', modes: 'gn' },
    { k: 'gnLeft', label: 'Rand links', min: 0, max: 15, step: 0.5, mul: 1, unit: 'Kästchen', dec: 1, modes: 'gn' },
    { k: 'gnRight', label: 'Rand rechts', min: 0, max: 15, step: 0.5, mul: 1, unit: 'Kästchen', dec: 1, modes: 'gn' },
    { k: 'lift', label: 'Abstand zur Linie', min: -0.3, max: 0.4, step: 0.01, mul: 100, unit: '%' },
    { k: 'firstLine', label: 'Erste Linie von oben', min: 0, max: 1500, step: 1, mul: 1, unit: 'px', modes: 'a4 bg' },
    { k: 'marginL', label: 'Rand links', min: 0, max: 900, step: 1, mul: 1, unit: 'px', modes: 'a4 bg' },
    { k: 'marginR', label: 'Rand rechts', min: 0, max: 900, step: 1, mul: 1, unit: 'px', modes: 'a4 bg' },
    { k: 'cropWidth', label: 'Zeilenbreite', min: 300, max: 4000, step: 10, mul: 1, unit: 'px', modes: 'crop' },
  ],
  natural: [
    { k: 'jitter', label: 'Unregelmäßigkeit', min: 0, max: 1, hardMax: 5, step: 0.05, mul: 100, unit: '%' },
  ],
};

const SAMPLE_TEXT = 'Hallo! Das ist ein Test mit meiner eigenen Handschrift.\nJede Zeile sitzt genau auf der Linie, und kein Buchstabe sieht zweimal gleich aus.';

/* ---------- Einstellungen ---------- */
let S = loadSettings();
function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('hs-settings') || '{}') }; }
  catch { return { ...DEFAULTS }; }
}
function saveSettings() { try { localStorage.setItem('hs-settings', JSON.stringify(S)); } catch {} }

/* ---------- Speicher (IndexedDB, Ausweich auf localStorage) ---------- */
const DB = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('handschrift', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const get = async (k) => {
    const db = await open();
    return new Promise((res, rej) => {
      const q = db.transaction('kv').objectStore('kv').get(k);
      q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    });
  };
  const set = async (k, v) => {
    const db = await open();
    return new Promise((res, rej) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(v, k);
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
  };
  return { get, set };
})();

let glyphs = {};          // Zeichen -> [{ s: [strich, ...], w: breite }]
const PAD_STROKE = 0.085; // Strichbreite im Schreibfeld und in den Vorschaukarten (Einheit: x-Höhe)

async function loadGlyphs() {
  try { glyphs = (await DB.get('glyphs')) || {}; }
  catch { try { glyphs = JSON.parse(localStorage.getItem('hs-glyphs') || '{}'); } catch { glyphs = {}; } }
}
let saveTimer;
function saveGlyphs() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { await DB.set('glyphs', glyphs); }
    catch {
      try { localStorage.setItem('hs-glyphs', JSON.stringify(glyphs)); }
      catch { toast('Speichern fehlgeschlagen. Bitte Zeichensatz als Datei sichern.'); }
    }
  }, 150);
}
const has = (k) => !!(glyphs[k] && glyphs[k].length);
const count = (k) => (glyphs[k] ? glyphs[k].length : 0);

/* ---------- Kleinkram ---------- */
let toastTimer;
function toast(msg, action) {
  const t = $('#toast'), btn = $('#toastAction');
  $('#toastMsg').textContent = msg;
  if (action) {
    btn.textContent = action.label; btn.hidden = false;
    btn.onclick = () => { t.classList.remove('show'); action.run(); };
  } else { btn.hidden = true; btn.onclick = null; }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), action ? 6000 : 2600);
}
const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/* ---------- Farbschemata ---------- */
const THEMES = [
  { id: 'auto', name: 'Automatisch', dot: 'linear-gradient(135deg, #f5f5f7 50%, #0b0d12 50%)' },
  { id: 'graphit', name: 'Graphit und Kobalt', dot: 'linear-gradient(135deg, #f5f5f7 50%, #0a62d0 50%)' },
  { id: 'kreide', name: 'Schiefer und Terrakotta', dot: 'linear-gradient(135deg, #eceef1 50%, #c2513a 50%)' },
  { id: 'nacht', name: 'Mitternacht und Jade', dot: 'linear-gradient(135deg, #0b0d12 50%, #3ddc97 50%)' },
];
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  if (!THEMES.some((th) => th.id === S.theme)) S.theme = 'auto'; // z. B. entferntes Schema "wald"
  let t = S.theme;
  if (t === 'auto') t = darkQuery.matches ? 'nacht' : 'graphit';
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = cssVar('--bg', '#f5f5f7');
  $$('#themeList button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.theme === (S.theme || 'auto'))));
  if (pad.ctx) { drawPad(); renderVariants(); }
  renderWordmark();
}
function initThemes() {
  const list = $('#themeList');
  for (const th of THEMES) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.theme = th.id; b.setAttribute('role', 'menuitemradio');
    b.innerHTML = `<span class="dot" style="background:${th.dot}"></span><span>${th.name}</span><i class="ph-bold ph-check tick" aria-hidden="true"></i>`;
    b.onclick = () => { S.theme = th.id; saveSettings(); applyTheme(); $('#themeMenu').open = false; };
    list.append(b);
  }
  darkQuery.addEventListener?.('change', () => { if ((S.theme || 'auto') === 'auto') applyTheme(); });
  document.addEventListener('click', (e) => { const m = $('#themeMenu'); if (m.open && !m.contains(e.target)) m.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#themeMenu').open = false; });
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (R) => (R() + R() + R() + R() - 2) / 0.577; // ungefähr normalverteilt, Streuung 1
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ---------- Strich zeichnen (gemeinsam für Schreibfeld, Vorschau und Export) ---------- */
function drawStroke(ctx, a, base) {
  const n = a.length / 3;
  const wAt = () => base;
  if (n === 1) {
    ctx.beginPath(); ctx.arc(a[0], a[1], wAt(0) / 2, 0, Math.PI * 2); ctx.fill(); return;
  }
  if (n === 2) {
    ctx.lineWidth = (wAt(0) + wAt(1)) / 2;
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(a[3], a[4]); ctx.stroke(); return;
  }
  let px = a[0], py = a[1];
  for (let i = 1; i < n - 1; i++) {
    const x = a[i * 3], y = a[i * 3 + 1];
    const mx = (x + a[i * 3 + 3]) / 2, my = (y + a[i * 3 + 4]) / 2;
    ctx.lineWidth = wAt(i);
    ctx.beginPath(); ctx.moveTo(px, py); ctx.quadraticCurveTo(x, y, mx, my); ctx.stroke();
    px = mx; py = my;
  }
  ctx.lineWidth = wAt(n - 1);
  ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(a[(n - 1) * 3], a[(n - 1) * 3 + 1]); ctx.stroke();
}
function drawGlyph(ctx, v, base = PAD_STROKE) {
  for (const s of v.s) drawStroke(ctx, s, base);
}

/* =========================================================
   Schreibfeld
   ========================================================= */
const pad = { cv: null, ctx: null, unit: 60, strokes: [], cur: null, curId: null, penSeen: false, raf: 0 };
let curKey = 'a';

const cellW = (key) => 2.4 + 1.3 * (key.length - 1);
const padAccent = () => cssVar('--accent', '#0a62d0');
// Regler wächst mit, wenn im Zahlenfeld ein Wert außerhalb seines Bereichs steht
function fitRange(r, c, v) {
  r.min = String(Math.min(c.min, v));
  r.max = String(Math.max(c.max, v));
}
function paintRange(r) {
  const p = ((+r.value - +r.min) / (+r.max - +r.min)) * 100;
  r.style.setProperty('--p', `${clamp(p, 0, 100)}%`);
}
const ORDER = () => [...GROUPS.flatMap((g) => g.chars), ...S.pairs];

function sizePad() {
  const wrap = $('#padWrap');
  if (!wrap || !wrap.clientWidth) return;
  const cw = cellW(curKey), n = S.cells;
  const availW = wrap.clientWidth - 2;
  const availH = clamp(window.innerHeight * 0.5, 200, 470);
  const unit = Math.min(availW / (n * cw), availH / PAD_H, 140);
  pad.unit = unit;
  const w = Math.floor(n * cw * unit), h = Math.floor(PAD_H * unit), d = DPR();
  pad.cv.style.width = w + 'px'; pad.cv.style.height = h + 'px';
  pad.cv.width = Math.round(w * d); pad.cv.height = Math.round(h * d);
  drawPad();
}

function drawPad() {
  const { ctx, cv, unit } = pad, d = DPR();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.setTransform(d * unit, 0, 0, d * unit, 0, PAD_TOP * d * unit);
  const cw = cellW(curKey), n = S.cells, W = n * cw, px = 1 / unit;

  ctx.fillStyle = 'rgba(39, 65, 168, 0.045)';
  ctx.fillRect(0, -1, W, 1);

  const hline = (y, color, width, dash) => {
    ctx.strokeStyle = color; ctx.lineWidth = width * px; ctx.setLineDash(dash ? dash.map((v) => v * px) : []);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  };
  hline(-2, '#c3c8d4', 1);
  hline(-1, '#aab2c4', 1, [6, 5]);
  hline(0, padAccent(), 1.6);
  hline(1, '#c3c8d4', 1);
  ctx.setLineDash([]);
  ctx.strokeStyle = '#d5d9e2'; ctx.lineWidth = px;
  for (let i = 1; i < n; i++) {
    ctx.beginPath(); ctx.moveTo(i * cw, -PAD_TOP); ctx.lineTo(i * cw, PAD_H - PAD_TOP); ctx.stroke();
  }
  ctx.fillStyle = '#a1a8b8';
  ctx.font = `${11 * px}px Geist, sans-serif`;
  for (let i = 0; i < n; i++) ctx.fillText(String(i + 1), i * cw + 6 * px, -PAD_TOP + 14 * px);

  ctx.strokeStyle = ctx.fillStyle = S.color;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const s of pad.strokes) drawStroke(ctx, s, PAD_STROKE);
  if (pad.cur && pad.cur.length) drawStroke(ctx, pad.cur, PAD_STROKE);
}
function schedulePad() {
  if (!pad.raf) pad.raf = requestAnimationFrame(() => { pad.raf = 0; drawPad(); });
}

function padPoint(e) {
  const r = pad.cv.getBoundingClientRect();
  const x = (e.clientX - r.left) / pad.unit;
  const y = (e.clientY - r.top) / pad.unit - PAD_TOP;
  const p = e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5;
  return [x, y, p];
}
function addPoint(arr, pt, force) {
  const n = arr.length;
  if (n && !force) {
    const dx = pt[0] - arr[n - 3], dy = pt[1] - arr[n - 2];
    if (dx * dx + dy * dy < 0.00008) return;
  }
  arr.push(+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(2));
}

function initPad() {
  pad.cv = $('#pad');
  pad.ctx = pad.cv.getContext('2d');
  const cv = pad.cv;
  cv.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' && pad.penSeen) return; // Handballen ignorieren, sobald ein Stift benutzt wurde
    if (e.pointerType === 'pen') pad.penSeen = true;
    if (e.button > 0 || pad.cur) return;
    e.preventDefault();
    cv.setPointerCapture(e.pointerId);
    pad.curId = e.pointerId;
    pad.cur = [];
    addPoint(pad.cur, padPoint(e), true);
    schedulePad();
  });
  cv.addEventListener('pointermove', (e) => {
    if (!pad.cur || e.pointerId !== pad.curId) return;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ev of (evs.length ? evs : [e])) addPoint(pad.cur, padPoint(ev));
    schedulePad();
  });
  const end = (e) => {
    if (!pad.cur || e.pointerId !== pad.curId) return;
    if (e.type === 'pointerup') {
      addPoint(pad.cur, padPoint(e));
      if (pad.cur.length >= 3) pad.strokes.push(pad.cur);
    }
    pad.cur = null; pad.curId = null;
    schedulePad();
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('touchstart', (e) => { if (e.touches.length === 1) e.preventDefault(); }, { passive: false });

  $('#undo').onclick = () => { pad.strokes.pop(); drawPad(); };
  $('#clear').onclick = () => { pad.strokes = []; drawPad(); };
  $('#commit').onclick = commitPad;
  $('#prevKey').onclick = () => stepKey(-1);
  $('#nextKey').onclick = () => stepKey(1);
  $('#cellsMinus').onclick = () => setCells(S.cells - 1);
  $('#cellsPlus').onclick = () => setCells(S.cells + 1);
  $('#targetMinus').onclick = () => setTarget(S.target - 1);
  $('#targetPlus').onclick = () => setTarget(S.target + 1);
  $('#removePair').onclick = removePair;
}

function setCells(n) {
  n = clamp(n, 1, 6);
  if (n === S.cells) return;
  if (n < S.cells && pad.strokes.length && !confirm('Weniger Felder löschen die nicht übernommenen Striche. Weiter?')) return;
  if (n < S.cells) pad.strokes = [];
  S.cells = n; saveSettings();
  $('#cellsOut').textContent = n;
  sizePad();
}
function setTarget(n) {
  S.target = clamp(n, 1, 8); saveSettings();
  $('#targetOut').textContent = S.target;
  renderIndex(); renderVariants();
}

function setKey(k, force) {
  if (k === curKey && !force) return;
  if (!force && pad.strokes.length && !confirm('Die nicht übernommenen Striche gehen verloren. Trotzdem wechseln?')) return;
  pad.strokes = [];
  curKey = k;
  $('#targetChar').textContent = k;
  $('#removePair').hidden = k.length < 2;
  sizePad();
  renderVariants();
  $$('.tile').forEach((t) => t.classList.toggle('current', t.dataset.key === k));
}
function stepKey(dir) {
  const o = ORDER();
  const i = o.indexOf(curKey);
  setKey(o[(i + dir + o.length) % o.length]);
}
function nextIncomplete(from) {
  const o = ORDER();
  const i = o.indexOf(from);
  for (let j = 1; j <= o.length; j++) {
    const k = o[(i + j) % o.length];
    if (count(k) < S.target) return k;
  }
  return null;
}

function commitPad() {
  if (!pad.strokes.length) { toast('Erst etwas ins Feld schreiben.'); return; }
  const cw = cellW(curKey);
  const buckets = Array.from({ length: S.cells }, () => []);
  for (const s of pad.strokes) {
    let sx = 0; const n = s.length / 3;
    for (let i = 0; i < n; i++) sx += s[i * 3];
    buckets[clamp(Math.floor(sx / n / cw), 0, S.cells - 1)].push(s);
  }
  if (!glyphs[curKey]) glyphs[curKey] = [];
  let added = 0;
  for (const b of buckets) {
    if (!b.length) continue;
    let mn = Infinity, mx = -Infinity;
    for (const s of b) for (let i = 0; i < s.length; i += 3) { mn = Math.min(mn, s[i]); mx = Math.max(mx, s[i]); }
    const strokes = b.map((s) => {
      const o = s.slice();
      for (let i = 0; i < o.length; i += 3) o[i] = +(o[i] - mn).toFixed(3);
      return o;
    });
    glyphs[curKey].push({ s: strokes, w: +Math.max(0.05, mx - mn).toFixed(3) });
    added++;
  }
  pad.strokes = [];
   saveGlyphs();
  renderIndex(); renderVariants(); renderWordmark();
  toast(added === 1 ? `1 Variante für „${curKey}“ gespeichert` : `${added} Varianten für „${curKey}“ gespeichert`);
  if (count(curKey) >= S.target) {
    const nx = nextIncomplete(curKey);
    if (nx) setKey(nx, true); else { drawPad(); toast('Alle Zeichen haben genug Varianten.'); }
  } else drawPad();
  previewDirty = true;
}

function renderVariants() {
  const box = $('#variants');
  box.innerHTML = '';
  const vs = glyphs[curKey] || [];
  $('#targetInfo').textContent = `${vs.length} von ${S.target}`;
  if (!vs.length) {
    box.innerHTML = '<p class="hint">Für dieses Zeichen ist noch nichts gespeichert.</p>';
    return;
  }
  const u = 24;
  vs.forEach((v, i) => {
    const fig = document.createElement('div');
    fig.className = 'variant';
    const c = document.createElement('canvas');
    const w = Math.max(v.w + 1.2, 2.2) * u, h = PAD_H * u, d = DPR();
    c.width = Math.round(w * d); c.height = Math.round(h * d);
    c.style.width = w + 'px'; c.style.height = h + 'px';
    const x = c.getContext('2d');
    x.setTransform(d * u, 0, 0, d * u, 0, PAD_TOP * d * u);
    x.strokeStyle = padAccent(); x.lineWidth = 1 / u;
    x.beginPath(); x.moveTo(0, 0); x.lineTo(w / u, 0); x.stroke();
    x.strokeStyle = '#c3c8d4'; x.setLineDash([3 / u, 3 / u]);
    x.beginPath(); x.moveTo(0, -1); x.lineTo(w / u, -1); x.stroke(); x.setLineDash([]);
    x.translate((w / u - v.w) / 2, 0);
    x.strokeStyle = x.fillStyle = S.color; x.lineCap = 'round'; x.lineJoin = 'round';
    drawGlyph(x, v);
    const del = document.createElement('button');
    del.innerHTML = '<i class="ph-bold ph-x" aria-hidden="true"></i>';
    del.setAttribute('aria-label', `Variante ${i + 1} löschen`);
    del.onclick = () => {
      const key = curKey;
      const [removed] = vs.splice(i, 1);
      if (!vs.length) delete glyphs[key];
      const refresh = () => {  saveGlyphs(); renderVariants(); renderIndex(); renderWordmark(); previewDirty = true; };
      refresh();
      toast(`Variante von „${key}“ gelöscht`, {
        label: 'Rückgängig',
        run: () => { (glyphs[key] || (glyphs[key] = [])).splice(i, 0, removed); refresh(); },
      });
    };
    fig.append(c, del);
    box.append(fig);
  });
}

function tileFor(key) {
  const b = document.createElement('button');
  const n = count(key);
  b.className = 'tile' + (n ? '' : ' empty') + (key.length > 1 ? ' wide' : '') + (key === curKey ? ' current' : '');
  b.dataset.key = key;
  b.setAttribute("aria-label", `${key}, ${n} ${n === 1 ? "Variante" : "Varianten"} gespeichert, Ziel ${S.target}`);
  b.textContent = key;
  const ticks = document.createElement('span');
  ticks.className = 'ticks';
  for (let i = 0; i < S.target; i++) {
    const t = document.createElement('i');
    if (i < n) t.className = 'on';
    ticks.append(t);
  }
  b.append(ticks);
  b.onclick = () => {
    setKey(key);
    if (window.innerWidth < 1024) $('.pad-col').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  return b;
}

function renderIndex() {
  const host = $('#index');
  host.innerHTML = '';
  let done = 0, total = 0;
  for (const g of GROUPS) {
    const sec = document.createElement('section');
    sec.className = 'group';
    const have = g.chars.filter(has).length;
    done += have; total += g.chars.length;
    sec.innerHTML = `<div class="group-head"><h3>${g.title}</h3><span class="mono">${have}/${g.chars.length}</span></div>`;
    const grid = document.createElement('div');
    grid.className = 'tiles';
    g.chars.forEach((c) => grid.append(tileFor(c)));
    sec.append(grid);
    host.append(sec);
  }
  // Buchstabengruppen für verbundene Schrift
  const sec = document.createElement('section');
  sec.className = 'group';
  sec.innerHTML = '<div class="group-head"><h3>Buchstabengruppen</h3><span class="mono">optional</span></div>' +
    '<p class="hint" style="margin:0 0 10px">Für verbundene Schrift: Gruppen wie „ch“ oder „sch“ schreibst du am Stück. Im Text werden sie dann statt der Einzelbuchstaben benutzt.</p>';
  if (S.pairs.length) {
    const grid = document.createElement('div');
    grid.className = 'tiles';
    S.pairs.forEach((p) => grid.append(tileFor(p)));
    sec.append(grid);
  }
  const form = document.createElement('form');
  form.className = 'pair-form';
  form.innerHTML = '<input type="text" name="pair" maxlength="4" placeholder="z. B. sch…" aria-label="Neue Buchstabengruppe" autocapitalize="off" autocomplete="off" spellcheck="false"><button class="pill-btn small" type="submit"><i class="ph-bold ph-plus" aria-hidden="true"></i>Hinzufügen</button>';
  form.onsubmit = (e) => { e.preventDefault(); addPair(form.querySelector('input').value); };
  sec.append(form);
  const chips = document.createElement('div');
  chips.className = 'chips';
  PAIR_SUGGEST.filter((p) => !S.pairs.includes(p)).forEach((p) => {
    const c = document.createElement('button');
    c.className = 'chip'; c.textContent = p; c.type = 'button';
    c.setAttribute('aria-label', `Gruppe ${p} hinzufügen`);
    c.onclick = () => addPair(p);
    chips.append(c);
  });
  sec.append(chips);
  host.append(sec);
  const pct = total ? Math.round((done / total) * 100) : 0;
  $('#ringFill').style.strokeDashoffset = String(100 - pct);
  $('#ringNum').textContent = done;
  $('#ring').setAttribute('aria-label', `${done} von ${total} Zeichen erfasst`);
  $('#ring').title = `${done} von ${total} Zeichen erfasst`;
}

function addPair(raw) {
  const p = (raw || '').trim();
  if (p.length < 2 || /\s/.test(p)) { toast('Eine Gruppe braucht 2 bis 4 Zeichen ohne Leerzeichen.'); return; }
  if (!S.pairs.includes(p)) { S.pairs.push(p); saveSettings(); }
  renderIndex();
  setKey(p);
}
function removePair() {
  if (curKey.length < 2) return;
  if (!confirm(`Gruppe „${curKey}“ mit allen Varianten entfernen?`)) return;
  S.pairs = S.pairs.filter((p) => p !== curKey);
  delete glyphs[curKey];
  saveSettings(); saveGlyphs(); 
  renderIndex(); setKey('a', true);
  previewDirty = true;
}

/* ---------- Sichern / Laden ---------- */
function initBackup() {
  $('#exportSet').onclick = () => {
    const data = JSON.stringify({ app: 'handschrift', version: 1, glyphs, pairs: S.pairs });
    const date = new Date().toISOString().slice(0, 10);
    downloadBlob(new Blob([data], { type: 'application/json' }), `handschrift-zeichensatz-${date}.json`);
  };
  $('#importSet').onclick = () => $('#importFile').click();
  $('#exportSkill').onclick = async () => {
    if (!Object.keys(glyphs).some(has)) { toast('Erst Buchstaben erfassen.'); return; }
    const btn = $('#exportSkill');
    btn.setAttribute('aria-busy', 'true');
    try {
      const files = {};
      await Promise.all(Object.entries(Skillpaket.SOURCES).map(async ([to, from]) => {
        const r = await fetch(from + '?v=' + Date.now());
        if (!r.ok) throw new Error(from);
        files[to] = new Uint8Array(await r.arrayBuffer());
      }));
      const zip = Skillpaket.buildSkillZip(GN, files, glyphs, S, S.pairs);
      const blob = new Blob([zip], { type: 'application/zip' });
      const f = new File([blob], 'handschrift.zip', { type: 'application/zip' });
      if (navigator.canShare && navigator.canShare({ files: [f] }) && 'ontouchend' in document) {
        try { await navigator.share({ files: [f] }); } catch (e) { if (e.name !== 'AbortError') downloadBlob(blob, f.name); }
      } else downloadBlob(blob, f.name);
      toast('Skill erstellt. Jetzt auf claude.ai bei den Skills hochladen.');
    } catch (e) {
      console.error(e);
      toast('Skill konnte nicht erstellt werden.');
    } finally { btn.removeAttribute('aria-busy'); }
  };
  $('#importFile').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!d || d.app !== 'handschrift' || typeof d.glyphs !== 'object') throw new Error('format');
      if (!confirm('Zeichensatz laden? Deine aktuellen Zeichen werden dabei ersetzt.')) return;
      glyphs = d.glyphs;
      S.pairs = Array.isArray(d.pairs) ? d.pairs : [];
      saveSettings(); saveGlyphs(); 
      renderIndex(); setKey(nextIncomplete('a') || 'a', true); renderWordmark();
      previewDirty = true;
      toast('Zeichensatz geladen.');
    } catch { toast('Die Datei ist kein Handschrift-Zeichensatz.'); }
  };
  $('#wipeSet').onclick = () => {
    if (!confirm('Wirklich alle gespeicherten Zeichen löschen? Das lässt sich nicht rückgängig machen, außer du hast eine Sicherung.')) return;
    glyphs = {};
    saveGlyphs(); 
    renderIndex(); setKey('a', true); renderWordmark();
    previewDirty = true;
  };
}

/* =========================================================
   Text setzen
   ========================================================= */
const measureCtx = document.createElement('canvas').getContext('2d');
function fallbackW(ch) {
  measureCtx.font = '500 145px Geist, sans-serif';
  return measureCtx.measureText(ch).width / 100;
}
function resolveKey(ch, prev) {
  const opening = !prev || /[\s(\[]/.test(prev);
  let cands = [ch];
  if (ch === '"') cands = opening ? ['„', '"', '“'] : ['“', '"', '„'];
  else if (ch === '„') cands = ['„', '"'];
  else if (ch === '“' || ch === '”') cands = ['“', '"'];
  else if ('‚‘’'.includes(ch)) cands = ["'"];
  else if ('–—−'.includes(ch)) cands = ['-'];
  for (const c of cands) if (has(c)) return c;
  return null;
}
function normalizeText(t) {
  return t.replace(/\r/g, '').replace(/\t/g, ' ').replace(/…/g, '...').replace(/ /g, ' ');
}

function makeSetter(R) {
  const multi = Object.keys(glyphs).filter((k) => k.length > 1 && has(k)).sort((a, b) => b.length - a.length);
  const last = {};
  const missing = new Set();
  const J = S.jitter;
  const pick = (key) => {
    const vs = glyphs[key];
    let i = Math.floor(R() * vs.length);
    if (vs.length > 1 && i === last[key]) i = (i + 1 + Math.floor(R() * (vs.length - 1))) % vs.length;
    last[key] = i;
    return vs[i];
  };
  const word = (w) => {
    const items = [];
    let x = 0, i = 0;
    while (i < w.length) {
      let key = null, len = 1;
      for (const m of multi) if (w.startsWith(m, i)) { key = m; len = m.length; break; }
      if (!key) key = resolveKey(w[i], i ? w[i - 1] : ' ');
      if (key) {
        const v = pick(key);
        const s = 1 + J * gauss(R) * 0.035;
        items.push({ v, x, s, dy: J * gauss(R) * 0.04, rot: J * gauss(R) * 0.025 });
        x += v.w * s + S.letterSpace * (1 + J * gauss(R) * 0.35);
      } else {
        const ch = w[i];
        missing.add(ch);
        items.push({ miss: ch, x });
        x += fallbackW(ch) + S.letterSpace;
      }
      i += len;
    }
    return { items, w: Math.max(0, x - S.letterSpace) };
  };
  return { word, missing };
}

let bgImg = null;
const isGn = () => S.page === 'gn';
const lineGap = () => (isGn() ? S.gnBoxes * GN.GRID : S.lineGap);
const firstLine = () => (isGn() ? S.gnFirst * GN.GRID : S.firstLine);
// Stiftdicke in Pixeln der Seite: GoodNotes rechnet in eigenen Einheiten, A4 und Vorlage gelten als 210 mm breit
const penPx = (pg) => (isGn() ? S.penMm / GN.MM : S.penMm * ((S.page === 'bg' ? pg.w : PAGE_A4.w) / 210));
function pageSize() {
  if (isGn()) return PAGE_GN;
  if (S.page === 'bg' && bgImg) return { w: bgImg.naturalWidth, h: bgImg.naturalHeight };
  if (S.page === 'crop') return null;
  return PAGE_A4;
}

function buildLayout(text) {
  const gap = lineGap(), top = firstLine();
  const xh = gap * S.size;
  const R = mulberry32(Math.imul(S.seed, 2654435761) >>> 0);
  const setter = makeSetter(R);
  const ps = pageSize();
  const crop = !ps;
  const W = crop ? S.cropWidth : ps.w;
  const mL = crop ? Math.round(gap * 0.35) : isGn() ? S.gnLeft * GN.GRID : S.marginL;
  const mR = crop ? Math.round(gap * 0.35) : isGn() ? S.gnRight * GN.GRID : S.marginR;
  const lineW = Math.max(1, (W - mL - mR) / xh);

  const lines = [];
  for (const para of normalizeText(text).split('\n')) {
    const words = para.split(' ').filter(Boolean);
    if (!words.length) { lines.push([]); continue; }
    let line = [], cx = 0;
    for (const w of words) {
      const wd = setter.word(w);
      const sp = S.wordSpace * (1 + S.jitter * gauss(R) * 0.15);
      if (line.length && cx + sp + wd.w > lineW) { lines.push(line); line = []; cx = 0; }
      const x0 = line.length ? cx + sp : 0;
      for (const it of wd.items) line.push({ ...it, x: it.x + x0 });
      cx = x0 + wd.w;
    }
    lines.push(line);
  }
  while (lines.length > 1 && !lines[lines.length - 1].length) lines.pop();

  let pages;
  if (crop) {
    const first = Math.round(gap * Math.max(0.9, S.size * 2.3));
    const H = Math.round(first + Math.max(0, lines.length - 1) * gap + gap * Math.max(0.55, S.size * 1.4));
    pages = [{ w: W, h: H, first, mL, lines }];
  } else {
    const per = Math.max(1, Math.floor((ps.h - top - gap * 0.4) / gap) + 1);
    pages = [];
    for (let i = 0; i < lines.length; i += per) pages.push({ w: ps.w, h: ps.h, first: top, mL, lines: lines.slice(i, i + per) });
    if (!pages.length) pages.push({ w: ps.w, h: ps.h, first: top, mL, lines: [] });
  }
  return { pages, missing: setter.missing, xh, gap };
}

function renderPage(ctx, pg, L, scale, o) {
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, pg.w, pg.h);
  if (o.paper) { ctx.fillStyle = '#fcfcfd'; ctx.fillRect(0, 0, pg.w, pg.h); }
  if (o.bg && bgImg && S.page === 'bg') ctx.drawImage(bgImg, 0, 0, pg.w, pg.h);
  // GoodNotes-Karo ist das echte Papier: in der Vorschau immer sichtbar
  if (isGn() && (o.paper || o.rules)) {
    ctx.strokeStyle = 'rgb(208, 210, 211)';
    ctx.lineWidth = Math.max(1 / scale, 0.92);
    ctx.beginPath();
    for (let y = GN.GRID; y < pg.h; y += GN.GRID) { ctx.moveTo(0, y); ctx.lineTo(pg.w, y); }
    for (let x = GN.GRID; x < pg.w; x += GN.GRID) { ctx.moveTo(x, 0); ctx.lineTo(x, pg.h); }
    ctx.stroke();
    if (o.preview && o.rules) {
      ctx.strokeStyle = 'rgba(60, 100, 190, 0.5)';
      ctx.beginPath();
      for (let y = pg.first; y < pg.h - 1; y += L.gap) { ctx.moveTo(0, y); ctx.lineTo(pg.w, y); }
      ctx.stroke();
    }
  } else if (o.rules) {
    ctx.strokeStyle = 'rgba(60, 100, 190, 0.42)';
    ctx.lineWidth = Math.max(1 / scale, pg.w / 900);
    ctx.beginPath();
    for (let y = pg.first; y < pg.h - 1; y += L.gap) { ctx.moveTo(0, y); ctx.lineTo(pg.w, y); }
    ctx.stroke();
  }
  const xh = L.xh, pen = penPx(pg);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  eachGlyph(pg, L, (it, m, X, base) => {
      if (it.miss) {
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.font = `500 ${xh * 1.45}px Geist, sans-serif`;
        ctx.fillStyle = o.preview ? '#c2410c' : S.color;
        ctx.fillText(it.miss, X, base);
        return;
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
      ctx.strokeStyle = ctx.fillStyle = S.color;
      drawGlyph(ctx, it.v, pen / (xh * it.s));
  });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
// Ruft fn für jedes gesetzte Zeichen mit seiner Matrix (Glyph-Einheiten -> Seitenpixel) auf
function eachGlyph(pg, L, fn) {
  const xh = L.xh, sh = -Math.tan((S.slant * Math.PI) / 180);
  const slant = new DOMMatrix([1, 0, sh, 1, 0, 0]);
  pg.lines.forEach((line, k) => {
    const base = pg.first + k * L.gap - S.lift * L.gap;
    for (const it of line) {
      const X = pg.mL + it.x * xh;
      if (it.miss) { fn(it, null, X, base); continue; }
      const v = it.v, s = it.s;
      const m = new DOMMatrix()
        .translate(X + (v.w * s * xh) / 2, base + it.dy * xh)
        .rotate((it.rot * 180) / Math.PI)
        .scale(xh * s)
        .translate(-v.w / 2, 0)
        .multiply(slant);
      fn(it, m, X, base);
    }
  });
}

/* ---------- Vorschau ---------- */
let L = null, previewDirty = true, previewTimer;
function schedulePreview() {
  previewDirty = true;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(renderPreview, 60);
}
function renderPreview() {
  if ($('#view-text').hidden) return;
  previewDirty = false;
  const text = $('#src').value;
  const host = $('#pages');
  if (!Object.keys(glyphs).some(has)) {
    host.innerHTML = '<div class="empty-state"><h2>Noch keine Buchstaben</h2><p>Erfass zuerst unter „Buchstaben“ ein paar Zeichen. Danach erscheint hier dein Text in deiner Schrift.</p><a class="pill-btn primary" href="#buchstaben">Zu den Buchstaben</a></div>';
    renderMissing(new Set());
    return;
  }
  L = buildLayout(text);
  if (host.querySelector('.empty-state')) host.innerHTML = '';
  while (host.children.length > L.pages.length) host.lastElementChild.remove();
  while (host.children.length < L.pages.length) {
    const f = document.createElement('figure');
    f.className = 'page'; f.style.margin = '0';
    f.innerHTML = '<figcaption class="page-label mono"></figcaption><canvas></canvas>';
    host.append(f);
  }
  const cssW = Math.min(host.clientWidth || 800, 900), d = DPR();
  L.pages.forEach((pg, i) => {
    const f = host.children[i];
    f.querySelector('figcaption').textContent = L.pages.length > 1 ? `Seite ${i + 1} von ${L.pages.length}` : `${pg.w} × ${pg.h} px`;
    const c = f.querySelector('canvas');
    const bw = Math.round(cssW * d), bh = Math.round((cssW * d * pg.h) / pg.w);
    if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
    c.style.aspectRatio = `${pg.w} / ${pg.h}`;
    renderPage(c.getContext('2d'), pg, L, bw / pg.w, { paper: true, bg: true, rules: S.showLines, preview: true });
  });
  renderMissing(L.missing);
}
function renderMissing(missing) {
  const box = $('#missing');
  if (!missing.size) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '<span>Fehlt noch:</span>';
  [...missing].forEach((ch) => {
    const b = document.createElement('button');
    b.className = 'chip'; b.type = 'button'; b.textContent = ch;
    b.setAttribute('aria-label', `Zeichen ${ch} jetzt erfassen`);
    b.onclick = () => { location.hash = '#buchstaben'; setTimeout(() => setKey(ch), 30); };
    box.append(b);
  });
}

/* ---------- Bedienelemente Text ---------- */
function buildControls() {
  for (const [group, list] of Object.entries(CONTROLS)) {
    const host = $('#ctl-' + group);
    for (const c of list) {
      const id = 'c-' + c.k;
      const row = document.createElement('div');
      row.className = 'ctrl';
      if (c.modes) row.dataset.modes = c.modes;
      row.innerHTML = `<label for="${id}">${c.label}</label>
        <span class="num"><input type="text" id="${id}-n" inputmode="decimal" autocomplete="off" aria-label="${c.label}, Wert"><span>${c.unit}</span></span>
        <input type="range" id="${id}" min="${c.min}" max="${c.max}" step="${c.step}">`;
      if (c.presets) {
        const box = document.createElement('div');
        box.className = 'presets';
        box.setAttribute('role', 'group');
        box.setAttribute('aria-label', c.label + ' Schnellwahl');
        for (const p of c.presets) {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'chip'; b.dataset.v = p.v;
          b.textContent = p.label + ' ' + String(p.v).replace('.', ',');
          b.onclick = () => { S[c.k] = p.v; syncControls(); onSettingChange(); };
          box.append(b);
        }
        row.append(box);
      }
      host.append(row);
      const range = row.querySelector('input[type=range]');
      const num = row.querySelector('.num input');
      range.oninput = () => { S[c.k] = +range.value; num.value = fmt(c, S[c.k]); paintRange(range); onSettingChange(); };
      num.onchange = () => {
        const raw = parseFloat(String(num.value).replace(',', '.'));
        if (!Number.isFinite(raw)) { num.value = fmt(c, S[c.k]); return; }
        const v = clamp(raw / c.mul, c.hardMin ?? c.min, c.hardMax ?? Infinity);
        S[c.k] = v; fitRange(range, c, v); range.value = v; num.value = fmt(c, v); paintRange(range); onSettingChange();
      };
    }
  }
  // Tinte
  const sw = $('#swatches');
  INKS.forEach((ink) => {
    const b = document.createElement('button');
    b.className = 'swatch'; b.style.background = ink.value; b.dataset.color = ink.value;
    b.setAttribute('aria-label', ink.name);
    b.onclick = () => { S.color = ink.value; syncControls(); onSettingChange(); drawPad(); renderVariants(); };
    sw.append(b);
  });
  const custom = document.createElement('label');
  custom.className = 'swatch swatch-custom';
  custom.setAttribute('aria-label', 'Eigene Farbe');
  custom.innerHTML = '<i class="ph-bold ph-plus"></i><input type="color" id="customColor">';
  sw.append(custom);
  $('#customColor').oninput = (e) => { S.color = e.target.value; syncControls(); onSettingChange(); drawPad(); };
  $('#customColor').onchange = () => renderVariants();

  $$('#pageMode button').forEach((b) => {
    b.onclick = () => {
      if (b.dataset.mode === 'bg' && !bgImg) { $('#bgFile').click(); return; }
      S.page = b.dataset.mode; syncControls(); onSettingChange();
    };
  });
  $('#pickBg').onclick = () => $('#bgFile').click();
  $('#bgFile').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const url = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
    await setBackground(url);
    try { await DB.set('bg', url); } catch {}
    S.page = 'bg';
    detectLines(true);
    syncControls(); onSettingChange();
  };
  $('#detectLines').onclick = () => detectLines(false);
  $('#showLines').onchange = (e) => { S.showLines = e.target.checked; onSettingChange(); };
  $('#exportLines').onchange = (e) => { S.exportLines = e.target.checked; saveSettings(); };
  $('#shuffle').onclick = () => { S.seed = (Math.random() * 1e9) | 0; onSettingChange(); };
  $('#exportScale').onchange = (e) => { S.exportScale = +e.target.value; saveSettings(); updateExportInfo(); };
  $('#src').oninput = () => { try { localStorage.setItem('hs-text', $('#src').value); } catch {} schedulePreview(); };

  if (navigator.canShare && /iPad|iPhone|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document) {
    // Das Teilen-Menü kann auch „In Fotos sichern“ und „In Dateien sichern“, ein Knopf reicht
    $('#sharePng').hidden = false;
    $('#downloadPng').hidden = true;
  }
  $('#sharePng').onclick = () => exportPng(true);
  $('#downloadPng').onclick = () => exportPng(false);
  $('#exportGn').onclick = () => exportGoodNotes();
}
function fmt(c, v) {
  const d = c.dec || 0;
  return (v * c.mul).toFixed(d);
}
function syncControls() {
  for (const list of Object.values(CONTROLS)) for (const c of list) {
    const r = $('#c-' + c.k), n = $('#c-' + c.k + '-n');
    if (!r) continue;
    fitRange(r, c, S[c.k]); r.value = S[c.k]; n.value = fmt(c, S[c.k]);
  }
  const ps = pageSize();
  if (ps) {
    $('#c-firstLine').max = Math.round(ps.h * 0.6);
    $('#c-marginL').max = $('#c-marginR').max = Math.round(ps.w * 0.45);
  }
  $$('.ctrl[data-modes]').forEach((row) => { row.hidden = !row.dataset.modes.split(' ').includes(S.page); });
  $$('#pageMode button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === S.page)));
  $$('.swatch[data-color]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.color.toLowerCase() === S.color.toLowerCase())));
  const isCustom = !INKS.some((i) => i.value.toLowerCase() === S.color.toLowerCase());
  $('.swatch-custom').setAttribute('aria-pressed', String(isCustom));
  $('.swatch-custom').style.background = isCustom ? S.color : '';
  $('#customColor').value = S.color;
  $('#showLines').checked = S.showLines;
  $('#exportLines').checked = S.exportLines;
  $('#exportScale').value = String(S.exportScale);
  $$('.presets .chip').forEach((b) => b.setAttribute('aria-pressed', String(Math.abs(+b.dataset.v - S.penMm) < 0.001)));
  $$('.ctrl input[type=range]').forEach(paintRange);
  $('#pageMode').style.setProperty('--i', String(Math.max(0, PAGE_MODES.indexOf(S.page))));
  $('#detectLines').disabled = !bgImg;
  const info = $('#pageInfo');
  if (isGn()) info.textContent = 'Kariertes Papier wie in GoodNotes. Die Zeilen rasten auf die Kästchen ein, so liegt die Schrift beim Export genau richtig.';
  else if (S.page === 'bg') info.textContent = bgImg ? `Vorlage ${bgImg.naturalWidth} × ${bgImg.naturalHeight} px. Exportiert wird in genau dieser Größe, so passt das Bild über die ganze Seite.` : 'Lade ein leeres Blatt aus GoodNotes als Bild.';
  else if (S.page === 'a4') info.textContent = `A4 mit ${PAGE_A4.w} × ${PAGE_A4.h} px. Für genaue Linien: in GoodNotes eine leere Seite als Bild exportieren und als eigene Vorlage laden.`;
  else info.textContent = 'Zugeschnittener Textblock ohne Seitenränder. Die Zeilen haben genau den eingestellten Abstand.';
  updateExportInfo();
}
function updateExportInfo() {
  const ps = pageSize();
  const w = ps ? ps.w : S.cropWidth;
  const h = ps ? ps.h : null;
  let sc = S.exportScale;
  if (h) sc = Math.min(sc, Math.sqrt(MAX_CANVAS_PX / (w * h)));
  const txt = h ? `${Math.round(w * sc)} × ${Math.round(h * sc)} px` : `${Math.round(w * sc)} px breit`;
  $('#exportInfo').textContent = `Hintergrund durchsichtig, ${txt}.`;
}
function onSettingChange() {
  saveSettings();
  schedulePreview();
  if (window.scheduleSheet) scheduleSheet();
}

/* ---------- Vorlage und Linienerkennung ---------- */
function setBackground(url) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => { bgImg = img; res(); };
    img.onerror = () => { bgImg = null; toast('Bild konnte nicht geladen werden.'); res(); };
    img.src = url;
  });
}
function detectLines(silent) {
  if (!bgImg) { if (!silent) toast('Erst eine Vorlage laden.'); return; }
  const sw = Math.min(900, bgImg.naturalWidth);
  const k = sw / bgImg.naturalWidth;
  const sh = Math.round(bgImg.naturalHeight * k);
  const c = document.createElement('canvas');
  c.width = sw; c.height = sh;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bgImg, 0, 0, sw, sh);
  const data = x.getImageData(0, 0, sw, sh).data;
  const x0 = Math.floor(sw * 0.3), x1 = Math.floor(sw * 0.7);
  const rows = new Float32Array(sh);
  for (let y = 0; y < sh; y++) {
    let sum = 0, n = 0;
    for (let xx = x0; xx < x1; xx += 2) {
      const i = (y * sw + xx) * 4;
      sum += 255 - (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      n++;
    }
    rows[y] = sum / n;
  }
  const sorted = Array.from(rows).sort((a, b) => a - b);
  const base = sorted[Math.floor(sh * 0.5)];
  const score = Array.from(rows, (v) => v - base);
  const top = Array.from(score).sort((a, b) => b - a)[Math.floor(sh * 0.01)] || 0;
  const thr = Math.max(2.5, top * 0.4);
  const peaks = [];
  for (let y = 0; y < sh;) {
    if (score[y] > thr) { const s = y; while (y < sh && score[y] > thr) y++; peaks.push((s + y - 1) / 2); }
    else y++;
  }
  const fail = () => { if (!silent) toast('Keine regelmäßigen Linien gefunden. Stell den Abstand bitte von Hand ein.'); };
  if (peaks.length < 4) return fail();
  const diffs = peaks.slice(1).map((p, i) => p - peaks[i]).sort((a, b) => a - b);
  const med = diffs[Math.floor(diffs.length / 2)];
  if (med < 6) return fail();
  const onGrid = peaks.filter((p, i) => i < peaks.length - 1 && Math.abs(peaks[i + 1] - p - med) < med * 0.12);
  if (onGrid.length < 3) return fail();
  // Durchschnittlicher Abstand über alle passenden Linien, genauer als der Median
  const firstP = onGrid[0], lastP = onGrid[onGrid.length - 1];
  const steps = Math.round((lastP - firstP) / med);
  const gap = steps > 0 ? (lastP - firstP) / steps : med;
  S.lineGap = Math.round(gap / k);
  S.firstLine = Math.round(firstP / k);
  saveSettings(); syncControls(); schedulePreview();
  toast(`Linien erkannt: Abstand ${S.lineGap} px, erste Linie bei ${S.firstLine} px.`);
}

/* ---------- Export ---------- */
async function exportPng(share) {
  if (!Object.keys(glyphs).some(has)) { toast('Erst Buchstaben erfassen.'); return; }
  await document.fonts.ready;
  const Lx = buildLayout($('#src').value);
  if (Lx.missing.size) toast(`Achtung, es fehlen noch Zeichen: ${[...Lx.missing].join(' ')}`);
  const files = [];
  for (let i = 0; i < Lx.pages.length; i++) {
    const pg = Lx.pages[i];
    const sc = Math.min(S.exportScale, Math.sqrt(MAX_CANVAS_PX / (pg.w * pg.h)));
    const c = document.createElement('canvas');
    c.width = Math.round(pg.w * sc); c.height = Math.round(pg.h * sc);
    renderPage(c.getContext('2d'), pg, Lx, c.width / pg.w, { paper: false, bg: false, rules: S.exportLines, preview: false });
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const name = Lx.pages.length > 1 ? `handschrift-seite-${i + 1}.png` : 'handschrift.png';
    files.push(new File([blob], name, { type: 'image/png' }));
    c.width = c.height = 0;
  }
  if (share && navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); } catch (e) { if (e.name !== 'AbortError') toast('Teilen hat nicht geklappt.'); }
    return;
  }
  files.forEach((f, i) => setTimeout(() => downloadBlob(f, f.name), i * 400));
  toast(files.length > 1 ? `${files.length} Seiten werden gespeichert.` : 'PNG wird gespeichert.');
}

/* ---------- Export als GoodNotes-Datei ---------- */
let gnTemplate = null;
async function loadGnTemplate() {
  if (gnTemplate) return gnTemplate;
  const get = async (f) => new Uint8Array(await (await fetch('goodnotes/' + f)).arrayBuffer());
  const [events, pdf, searchPdf] = await Promise.all([get('vorlage.events.pb'), get('papier.pdf'), get('suche-papier.pb')]);
  return (gnTemplate = { events, pdf, searchPdf });
}
// Ramer-Douglas-Peucker: entfernt Punkte, die weniger als eps (Seiteneinheiten, 0,4 = 0,08 mm) von der Linie abweichen
function simplify(pts, eps) {
  const n = pts.length / 2;
  if (n < 3) return pts;
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a * 2], ay = pts[a * 2 + 1], dx = pts[b * 2] - ax, dy = pts[b * 2 + 1] - ay;
    const len = Math.hypot(dx, dy) || 1e-9;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * (pts[i * 2] - ax) - dx * (pts[i * 2 + 1] - ay)) / len;
      if (d > best) { best = d; bi = i; }
    }
    if (best > eps) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}
function inkRgba() {
  const h = S.color.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).concat(1);
}
async function exportGoodNotes() {
  if (!Object.keys(glyphs).some(has)) { toast('Erst Buchstaben erfassen.'); return; }
  const btn = $('#exportGn');
  if (!isGn()) {
    // Der Export braucht das GoodNotes-Karopapier, sonst stimmen Größe und Linien nicht
    S.page = 'gn'; saveSettings(); syncControls(); renderPreview();
    toast('Auf GoodNotes-Karopapier umgestellt. Schau kurz in die Vorschau und tipp dann noch einmal auf „Als GoodNotes-Datei“.');
    return;
  }
  btn.setAttribute('aria-busy', 'true');
  try {
    const tpl = await loadGnTemplate();
    const Lx = buildLayout($('#src').value);
    const color = inkRgba();
    const pages = Lx.pages.map((pg) => {
      const strokes = [];
      const width = penPx(pg);
      eachGlyph(pg, Lx, (it, m) => {
        if (!m) return;
        for (const st of it.v.s) {
          const pts = [];
          for (let i = 0; i < st.length; i += 3) {
            const p = m.transformPoint({ x: st[i], y: st[i + 1] });
            pts.push(+p.x.toFixed(3), +p.y.toFixed(3));
          }
          strokes.push({ pts: simplify(pts, 0.4), width, color });
        }
      });
      return { strokes };
    });
    // Vorschaubild der ersten Seite, wie GoodNotes es mitliefert
    const tc = document.createElement('canvas');
    tc.width = 386; tc.height = Math.round((386 * PAGE_GN.h) / PAGE_GN.w);
    renderPage(tc.getContext('2d'), Lx.pages[0], Lx, tc.width / PAGE_GN.w, { paper: true, bg: false, rules: false, preview: false });
    const thumb = new Uint8Array(await (await new Promise((r) => tc.toBlob(r, 'image/jpeg', 0.72))).arrayBuffer());
    const data = GN.build(tpl, pages, { title: 'Handschrift', thumbnail: thumb });
    const blob = new Blob([data], { type: 'application/octet-stream' });
    const name = 'Handschrift.goodnotes';
    const f = new File([blob], name, { type: 'application/octet-stream' });
    if (Lx.missing.size) toast(`Achtung, diese Zeichen fehlen in der Datei: ${[...Lx.missing].join(' ')}`);
    if (navigator.canShare && navigator.canShare({ files: [f] }) && 'ontouchend' in document) {
      try { await navigator.share({ files: [f] }); } catch (e) { if (e.name !== 'AbortError') downloadBlob(blob, name); }
    } else {
      downloadBlob(blob, name);
      if (!Lx.missing.size) toast(`GoodNotes-Datei mit ${pages.length} ${pages.length === 1 ? 'Seite' : 'Seiten'} wird gespeichert.`);
    }
  } catch (e) {
    console.error(e);
    toast('GoodNotes-Datei konnte nicht erstellt werden.');
  } finally {
    btn.removeAttribute('aria-busy');
  }
}

/* ---------- Schriftzug oben links in eigener Schrift ---------- */
function renderWordmark() {
  const word = 'Handschrift';
  const cv = $('#wordmark'), txt = $('#wordmarkText');
  const ok = [...word].every((ch, i) => resolveKey(ch, i ? word[i - 1] : ' '));
  if (!ok) { cv.hidden = true; txt.hidden = false; return; }
  const R = mulberry32(17);
  const jBackup = S.jitter;
  S.jitter = 0.2; // Schriftzug ruhiger setzen als den Text
  const { items, w } = makeSetter(R).word(word);
  S.jitter = jBackup;
  const xh = 11, d = DPR(), pad = 4;
  const cw = w * xh + pad * 2, ch = xh * 3.3;
  cv.width = Math.round(cw * d); cv.height = Math.round(ch * d);
  cv.style.width = cw + 'px'; cv.style.height = ch + 'px';
  const x = cv.getContext('2d');
  const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim() || '#16181d';
  x.lineCap = 'round'; x.lineJoin = 'round';
  for (const it of items) {
    x.setTransform(d, 0, 0, d, 0, 0);
    x.translate(pad + it.x * xh, xh * 2.2 + it.dy * xh);
    x.scale(xh * it.s, xh * it.s);
    x.strokeStyle = x.fillStyle = ink;
    for (const s of it.v.s) drawStroke(x, s, 0.11);
  }
  cv.hidden = false; txt.hidden = true;
}

/* ---------- Ansichten ---------- */
function route() {
  const view = location.hash === '#text' ? 'text' : location.hash === '#blatt' ? 'sheet' : 'glyphs';
  $('#view-glyphs').hidden = view !== 'glyphs';
  $('#view-text').hidden = view !== 'text';
  $('#view-sheet').hidden = view !== 'sheet';
  $('.seg-nav').style.setProperty('--i', String(['glyphs', 'text', 'sheet'].indexOf(view)));
  $$('.tab').forEach((t) => {
    const on = t.dataset.view === view;
    t.classList.toggle('is-active', on);
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  if (view === 'glyphs') requestAnimationFrame(sizePad);
  else if (view === 'sheet') requestAnimationFrame(showSheetView);
  else requestAnimationFrame(renderPreview);
}

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (!$('#view-glyphs').hidden) sizePad(); else if (!$('#view-sheet').hidden) scheduleSheet(); else renderPreview(); }, 120);
});
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => {
  if (pad.strokes.length) { e.preventDefault(); e.returnValue = ''; }
});

/* ---------- Start ---------- */
(async function init() {
  await loadGlyphs();
  try { const bg = await DB.get('bg'); if (bg) await setBackground(bg); } catch {}
  if (S.page === 'bg' && !bgImg) S.page = 'a4';
  initThemes();
  applyTheme();
  initPad();
  initBackup();
  buildControls();
  syncControls();
  $('#cellsOut').textContent = S.cells;
  $('#targetOut').textContent = S.target;
  $('#src').value = localStorage.getItem('hs-text') ?? SAMPLE_TEXT;
  renderIndex();
  setKey(nextIncomplete(ORDER()[ORDER().length - 1]) || 'a', true);
  route();
  document.fonts.ready.then(() => { renderWordmark(); if (!$('#view-text').hidden) renderPreview(); });
})();
