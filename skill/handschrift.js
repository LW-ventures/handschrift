#!/usr/bin/env node
'use strict';
/* Handschrift-Skill: setzt Text in der eigenen Handschrift (Zeichensatz aus der Handschrift-Web-App)
   und erzeugt GoodNotes-Dateien und PNG-Bilder. Nur Node.js, keine Pakete.

   node handschrift.js info                          zeigt Zeichensatz, Stil und fehlende Zeichen
   node handschrift.js erkennen <blatt.pdf|bild>     findet Schreibstellen -> felder.json + Übersichtsbilder (im Arbeitsordner)
   node handschrift.js setzen <auftrag.json>         erzeugt die .goodnotes-Datei; PNGs nur mit "png": true im Auftrag
                                                     Vorschau-PNGs zum Prüfen landen immer im Arbeitsordner

   Optionen: --zeichensatz <datei.json>  anderer Zeichensatz (z. B. vom Nutzer angehängt)
             --aus <ordner>              Ausgabeordner (Standard /mnt/user-data/outputs, sonst ./ausgabe)
             --arbeit <ordner>           Arbeitsordner für Vorschau und Felder (Standard: Temp/handschrift-arbeit) */

const fs = require('fs'), path = require('path'), zlib = require('zlib'), cp = require('child_process'), os = require('os');
const GN = require('./goodnotes.js');
const Erkennung = require('./erkennung.js');

const ASSETS = path.join(__dirname, '..', 'assets');
const PT_MM = 72 / 25.4;          // pt pro mm
const U = 11 / 6;                 // GoodNotes-Einheiten pro pt
const RASTER_W = 1600;            // Breite der Seitenbilder (wie in der Web-App, die Erkennung ist darauf abgestimmt)
const KARO = { w: 612, h: 792, grid: 16 };   // GoodNotes-Karopapier (US Letter, 16-pt-Kästchen)
const A4 = { w: 595.28, h: 841.89 };

/* ---------- Aufruf ---------- */
const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf('--' + name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const SET_FILE = opt('zeichensatz');
const OUT = path.resolve(opt('aus') || (fs.existsSync('/mnt/user-data/outputs') ? '/mnt/user-data/outputs' : 'ausgabe'));
// Arbeitsdateien (Vorschau-PNGs, Felder) gehören nicht in die Ausgabe für den Nutzer
const WORK = path.resolve(opt('arbeit') || path.join(os.tmpdir(), 'handschrift-arbeit'));
const [cmd, arg] = argv;

function fail(msg) { console.error('FEHLER: ' + msg); process.exit(1); }

/* ---------- Zeichensatz und Stil ---------- */
const DEFAULT_STIL = {
  size: 0.36, letterSpace: 0.1, wordSpace: 0.75, penMm: 0.5, slant: 0, color: '#22379c', jitter: 0.35, seed: 4711,
  lift: 0.04, gnBoxes: 2, gnFirst: 4, gnLeft: 2, gnRight: 1, sheetXh: 2.2, lineMm: 8.5,
};
function loadSet() {
  const file = SET_FILE || path.join(ASSETS, 'zeichensatz.json');
  let d;
  try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail(`Zeichensatz ${file} nicht lesbar: ${e.message}`); }
  if (!d || d.app !== 'handschrift' || typeof d.glyphs !== 'object') fail(`${file} ist kein Handschrift-Zeichensatz.`);
  const step = d.format === 'xy' ? 2 : 3;       // Sicherung aus der App: x, y, Druck; im Skill gepackt: x, y
  const glyphs = {};
  for (const [k, vs] of Object.entries(d.glyphs)) {
    const list = (vs || []).filter((v) => v && v.s && v.s.length).map((v) => ({
      w: v.w, s: v.s.map((st) => (step === 2 ? st : st.filter((_, i) => i % 3 !== 2))),
    }));
    if (list.length) glyphs[k] = list;
  }
  return { file, glyphs, stil: { ...DEFAULT_STIL, ...(d.stil || {}) } };
}

/* ---------- Zufall (wie in der App) ---------- */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (R) => (R() + R() + R() + R() - 2) / 0.577;
const hashStr = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

/* ---------- Satz ---------- */
function normalizeText(t) {
  return String(t).replace(/\r/g, '').replace(/\t/g, ' ').replace(/…/g, '...').replace(/[  ]/g, ' ');
}
function makeSetter(glyphs, st, R) {
  const has = (k) => !!(glyphs[k] && glyphs[k].length);
  const multi = Object.keys(glyphs).filter((k) => k.length > 1).sort((a, b) => b.length - a.length);
  const resolveKey = (ch, prev) => {
    const opening = !prev || /[\s(\[]/.test(prev);
    let c = [ch];
    if (ch === '"') c = opening ? ['„', '"', '“'] : ['“', '"', '„'];
    else if (ch === '„') c = ['„', '"'];
    else if (ch === '“' || ch === '”') c = ['“', '"'];
    else if ('‚‘’'.includes(ch)) c = ["'"];
    else if ('–—−'.includes(ch)) c = ['-'];
    for (const x of c) if (has(x)) return x;
    return null;
  };
  const last = {}, missing = new Set(), J = st.jitter;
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
        const v = pick(key), s = 1 + J * gauss(R) * 0.035;
        items.push({ v, x, s, dy: J * gauss(R) * 0.04, rot: J * gauss(R) * 0.025 });
        x += v.w * s + st.letterSpace * (1 + J * gauss(R) * 0.35);
      } else {
        missing.add(w[i]);
        x += 0.9 + st.letterSpace;          // fehlendes Zeichen: Lücke lassen
      }
      i += len;
    }
    return { items, w: Math.max(0, x - st.letterSpace) };
  };
  return { word, missing };
}
// Bricht Text in Zeilen um; Breite in x-Höhen
function wrap(text, lineW, setter, st, R) {
  const rows = [];
  for (const para of normalizeText(text).split('\n')) {
    const words = para.split(' ').filter(Boolean);
    let row = [], cx = 0;
    for (const w of words) {
      const wd = setter.word(w);
      const sp = st.wordSpace * (1 + st.jitter * gauss(R) * 0.15);
      if (row.length && cx + sp + wd.w > lineW) { rows.push(row); row = []; cx = 0; }
      const x0 = row.length ? cx + sp : 0;
      for (const it of wd.items) row.push({ ...it, x: it.x + x0 });
      cx = x0 + wd.w;
    }
    rows.push(row);
  }
  while (rows.length > 1 && !rows[rows.length - 1].length) rows.pop();
  return rows;
}

/* ---------- 2D-Matrizen (a b c d e f wie DOMMatrix) ---------- */
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const T = (x, y) => [1, 0, 0, 1, x, y];
const Sc = (s) => [s, 0, 0, s, 0, 0];
const Rot = (r) => [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
// Striche eines gesetzten Zeichens in Seitenkoordinaten (pt)
function glyphStrokes(it, X, base, xh, st) {
  const v = it.v, s = it.s;
  const slant = [1, 0, -Math.tan((st.slant * Math.PI) / 180), 1, 0, 0];
  let m = T(X + (v.w * s * xh) / 2, base + it.dy * xh);
  m = mul(m, Rot(it.rot)); m = mul(m, Sc(xh * s)); m = mul(m, T(-v.w / 2, 0)); m = mul(m, slant);
  return v.s.map((stroke) => {
    const out = [];
    for (let i = 0; i < stroke.length; i += 2) out.push(...apply(m, stroke[i], stroke[i + 1]));
    return out;
  });
}

/* ---------- Seiten aus Fließtext ---------- */
// Ergebnis: Seiten mit Strichen in pt
function setText(set, st, text, papier) {
  let page, gap, first, mL, mR;
  if (papier === 'karo') {
    page = { w: KARO.w, h: KARO.h };
    gap = st.gnBoxes * KARO.grid; first = st.gnFirst * KARO.grid; mL = st.gnLeft * KARO.grid; mR = st.gnRight * KARO.grid;
  } else {
    page = { w: A4.w, h: A4.h };
    gap = st.lineMm * PT_MM; first = 25 * PT_MM; mL = 20 * PT_MM; mR = 15 * PT_MM;
  }
  const xh = gap * st.size;
  const R = mulberry32(Math.imul(st.seed, 2654435761) >>> 0);
  const setter = makeSetter(set.glyphs, st, R);
  const rows = wrap(text, Math.max(1, (page.w - mL - mR) / xh), setter, st, R);
  const per = Math.max(1, Math.floor((page.h - first - gap * 0.4) / gap) + 1);
  const pages = [];
  for (let i = 0; i < Math.max(1, rows.length); i += per) {
    const strokes = [];
    rows.slice(i, i + per).forEach((row, k) => {
      const base = first + k * gap - st.lift * gap;
      for (const it of row) strokes.push(...glyphStrokes(it, mL + it.x * xh, base, xh, st));
    });
    pages.push({ ...page, strokes, rules: papier === 'blanko' ? null : { first, gap, papier } });
  }
  return { pages, missing: setter.missing };
}

/* ---------- Felder auf einem Arbeitsblatt (wie blatt.js der App) ---------- */
function layoutField(set, st, f) {
  const seed = (hashStr(String(f.nr)) ^ Math.imul(st.seed, 2654435761)) >>> 0;
  const xh0 = st.sheetXh * PT_MM * (f.groesse || 1);
  const run = (widthPt, xh) => {
    const R = mulberry32(seed);
    const setter = makeSetter(set.glyphs, st, R);
    return { rows: wrap(f.text || '', Math.max(1, widthPt / xh), setter, st, R), missing: setter.missing };
  };
  if (f.art === 'linien') {
    const L = f.linien;
    const step = L.length > 1 ? L[1] - L[0] : L[0] - f.y;
    const padX = Math.min(2 * PT_MM, f.b * 0.04);
    let xh = Math.min(xh0, step * 0.42), res;
    for (let t = 0; t < 8; t++) {
      res = run(f.b - padX * 2, xh);
      if (res.rows.length <= L.length || xh <= xh0 * 0.5) break;
      xh *= 0.9;
    }
    const gap = L.length > 1 ? L[L.length - 1] - L[L.length - 2] : step;
    const bases = res.rows.map((_, i) => (i < L.length ? L[i] : L[L.length - 1] + (i - L.length + 1) * gap) - xh * 0.18);
    return { ...res, bases, xh, x0: f.x + padX, overflow: res.rows.length > L.length };
  }
  const pad = Math.max(1.2 * PT_MM, Math.min(f.b, f.h) * 0.08);
  let xh = Math.min(xh0, f.h * 0.4), res, gap, block;
  for (let t = 0; t < 10; t++) {
    gap = xh * 2.7;
    res = run(f.b - pad * 2, xh);
    block = xh * 1.75 + (res.rows.length - 1) * gap + xh * 0.6;
    if (block <= f.h - pad * 1.2 || xh <= xh0 * 0.4) break;
    xh *= 0.9;
  }
  const top = f.y + Math.max(pad * 0.6, (f.h - block) / 2);
  return { ...res, bases: res.rows.map((_, i) => top + xh * 1.75 + i * gap), xh, x0: f.x + pad, overflow: block > f.h + 0.5 };
}
function checkField(f, i) {
  const where = `Feld ${f.nr != null ? f.nr : i + 1}`;
  for (const k of ['seite', 'x', 'y', 'b', 'h']) if (typeof f[k] !== 'number') fail(`${where}: "${k}" fehlt oder ist keine Zahl.`);
  if (f.art !== 'linien' && f.art !== 'kasten') fail(`${where}: "art" muss "linien" oder "kasten" sein.`);
  if (f.art === 'linien' && (!Array.isArray(f.linien) || !f.linien.length)) fail(`${where}: Felder der Art "linien" brauchen "linien" (Grundlinien in pt).`);
}

/* ---------- Bilder lesen und schreiben ---------- */
const have = (bin) => { try { cp.execFileSync(bin, ['-v'], { stdio: 'ignore' }); return true; } catch (e) { return e.code !== 'ENOENT'; } };
function readPpm(file) {
  const b = fs.readFileSync(file);
  let p = 0; const tok = [];
  while (tok.length < 4) {
    while (/\s/.test(String.fromCharCode(b[p]))) p++;
    if (b[p] === 0x23) { while (b[p] !== 0x0a) p++; continue; }
    let s = ''; while (!/\s/.test(String.fromCharCode(b[p]))) s += String.fromCharCode(b[p++]);
    tok.push(s);
  }
  p++;
  const [magic, W, H] = [tok[0], +tok[1], +tok[2]];
  const data = b.subarray(p);
  if (magic === 'P6') return { W, H, rgb: Buffer.from(data.subarray(0, W * H * 3)) };
  if (magic === 'P5') { const rgb = Buffer.alloc(W * H * 3); for (let i = 0; i < W * H; i++) rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = data[i]; return { W, H, rgb }; }
  fail('Unbekanntes Bildformat ' + magic);
}
const PNG_CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = PNG_CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function writePng(file, img) {
  const { W, H, rgb } = img;
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) rgb.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]));
}
// PNG ohne Pakete lesen (8 Bit, nicht verschachtelt: Grau, RGB, Palette, mit oder ohne Alpha)
function readPng(buf) {
  let p = 8, W, H, depth, type, inter, pal = null, trns = null; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), t = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (t === 'IHDR') { W = d.readUInt32BE(0); H = d.readUInt32BE(4); depth = d[8]; type = d[9]; inter = d[12]; }
    else if (t === 'PLTE') pal = d; else if (t === 'tRNS') trns = d; else if (t === 'IDAT') idat.push(d); else if (t === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || inter) return null;
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = W * ch;
  const px = Buffer.alloc(stride * H);
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const o = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[o + x - ch] : 0, b = y ? px[o - stride + x] : 0, c = x >= ch && y ? px[o - stride + x - ch] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[o + x] = v & 255;
    }
  }
  const rgb = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    let r, g, b, al = 255;
    if (type === 3) { const k = px[i]; r = pal[k * 3]; g = pal[k * 3 + 1]; b = pal[k * 3 + 2]; if (trns && k < trns.length) al = trns[k]; }
    else if (ch <= 2) { r = g = b = px[i * ch]; if (ch === 2) al = px[i * 2 + 1]; }
    else { r = px[i * ch]; g = px[i * ch + 1]; b = px[i * ch + 2]; if (ch === 4) al = px[i * 4 + 3]; }
    const k = al / 255;   // durchsichtig = weißes Papier
    rgb[i * 3] = r * k + 255 * (1 - k); rgb[i * 3 + 1] = g * k + 255 * (1 - k); rgb[i * 3 + 2] = b * k + 255 * (1 - k);
  }
  return { W, H, rgb };
}
// auf RASTER_W Breite bringen (Flächenmittel beim Verkleinern)
function toRasterWidth(img) {
  if (img.W <= RASTER_W * 1.05 && img.W >= RASTER_W * 0.6) return img;
  const W = RASTER_W, H = Math.round((img.H * W) / img.W), s = img.W / W, rgb = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const x0 = Math.floor(x * s), x1 = Math.max(x0 + 1, Math.floor((x + 1) * s)), y0 = Math.floor(y * s), y1 = Math.max(y0 + 1, Math.floor((y + 1) * s));
    const acc = [0, 0, 0]; let n = 0;
    for (let yy = y0; yy < Math.min(y1, img.H); yy++) for (let xx = x0; xx < Math.min(x1, img.W); xx++) { const o = (yy * img.W + xx) * 3; acc[0] += img.rgb[o]; acc[1] += img.rgb[o + 1]; acc[2] += img.rgb[o + 2]; n++; }
    const o = (y * W + x) * 3; rgb[o] = acc[0] / n; rgb[o + 1] = acc[1] / n; rgb[o + 2] = acc[2] / n;
  }
  return { W, H, rgb };
}
const blank = (W, H) => ({ W, H, rgb: Buffer.alloc(W * H * 3, 255) });
function hexRgb(hex) { const h = String(hex).replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); }
// Linie mit runden Enden und weicher Kante; pts in Pixeln
function drawPolyline(img, pts, r, col, alpha = 1) {
  const { W, H, rgb } = img;
  const seg = (ax, ay, bx, by) => {
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r - 1)), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx) + r + 1));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r - 1)), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by) + r + 1));
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
      const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      const a = Math.max(0, Math.min(1, r + 0.5 - d)) * alpha;
      if (a <= 0) continue;
      const o = (y * W + x) * 3;
      for (let c = 0; c < 3; c++) { const v = rgb[o + c] * (1 - a) + col[c] * a; if (v < rgb[o + c]) rgb[o + c] = v; }
    }
  };
  if (pts.length === 2) seg(pts[0], pts[1], pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) seg(pts[i - 2], pts[i - 1], pts[i], pts[i + 1]);
}
function fillRect(img, x0, y0, x1, y1, col, alpha) {
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(img.H, Math.round(y1)); y++)
    for (let x = Math.max(0, Math.round(x0)); x < Math.min(img.W, Math.round(x1)); x++) {
      const o = (y * img.W + x) * 3;
      for (let c = 0; c < 3; c++) img.rgb[o + c] = img.rgb[o + c] * (1 - alpha) + col[c] * alpha;
    }
}
// Ziffern 3x5 für Feldnummern und Maßstab
const DIGITS = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'];
function drawNumber(img, x, y, n, px, col, bg) {
  const s = String(n);
  if (bg) fillRect(img, x - px, y - px, x + s.length * 4 * px, y + 6 * px, bg, 1);
  [...s].forEach((d, i) => {
    const g = DIGITS[+d];
    for (let r = 0; r < 5; r++) for (let c = 0; c < 3; c++) if (g[r * 3 + c] === '1') fillRect(img, x + (i * 4 + c) * px, y + r * px, x + (i * 4 + c + 1) * px, y + (r + 1) * px, col, 1);
  });
}
function darkOf(img) {
  const d = new Uint8Array(img.W * img.H);
  for (let i = 0, j = 0; i < d.length; i++, j += 3) d[i] = img.rgb[j] * 0.299 + img.rgb[j + 1] * 0.587 + img.rgb[j + 2] * 0.114 < 170 ? 1 : 0;
  return d;
}

/* ---------- PDF- und Bilddateien in Seitenbilder ---------- */
const isPdf = (b) => b.subarray(0, 4).toString('latin1') === '%PDF';
const isJpeg = (b) => b[0] === 0xff && b[1] === 0xd8;
function jpegSize(b) {
  let p = 2;
  while (p < b.length) { const m = b[p + 1], l = b.readUInt16BE(p + 2); if (m >= 0xc0 && m <= 0xc3) return [b.readUInt16BE(p + 7), b.readUInt16BE(p + 5)]; p += 2 + l; }
  return null;
}
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'handschrift-')); }
function python(code, args) {
  for (const bin of ['python3', 'python']) {
    try { return cp.execFileSync(bin, ['-c', code, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString(); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  throw new Error('kein Python');
}
// Ergebnis: { kind, bytes, pages: [{ w, h (pt), img }] }
function loadSheet(file) {
  if (!fs.existsSync(file)) fail(`Datei ${file} gibt es nicht.`);
  const bytes = fs.readFileSync(file);
  const dir = tmpDir();
  const pages = [];
  if (isPdf(bytes)) {
    let sizes = [];
    try {
      const info = cp.execFileSync('pdfinfo', ['-f', '1', '-l', '999', file]).toString();
      sizes = [...info.matchAll(/Page\s+\d+\s+size:\s+([\d.]+) x ([\d.]+)/g)].map((m) => ({ w: +m[1], h: +m[2] }));
      if (!sizes.length) { const m = info.match(/Page size:\s+([\d.]+) x ([\d.]+)/); const n = +(info.match(/Pages:\s+(\d+)/) || [0, 1])[1]; if (m) sizes = Array.from({ length: n }, () => ({ w: +m[1], h: +m[2] })); }
    } catch {}
    let files = [];
    try {
      cp.execFileSync('pdftoppm', ['-scale-to-x', String(RASTER_W), '-scale-to-y', '-1', '-l', '20', file, path.join(dir, 's')], { stdio: 'ignore' });
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.ppm')).sort();
    } catch {
      // Ersatz ohne Poppler: PyMuPDF
      python(`import sys, fitz
d = fitz.open(sys.argv[1])
for i, p in enumerate(d):
    if i >= 20: break
    z = ${RASTER_W} / p.rect.width
    pm = p.get_pixmap(matrix=fitz.Matrix(z, z), alpha=False)
    pm.save(sys.argv[2] + "/s-%02d.ppm" % (i + 1))
    print(p.rect.width, p.rect.height)`, [file, dir]).trim().split('\n').forEach((l, i) => { const [w, h] = l.split(' ').map(Number); sizes[i] = sizes[i] || { w, h }; });
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.ppm')).sort();
    }
    if (!files.length) fail('PDF konnte nicht gerastert werden (weder pdftoppm noch PyMuPDF verfügbar).');
    files.forEach((f, i) => {
      const img = readPpm(path.join(dir, f));
      const s = sizes[i] || { w: A4.w, h: (A4.w * img.H) / img.W };
      pages.push({ w: s.w, h: s.h, img });
    });
    return { kind: 'pdf', bytes, file, pages, dir };
  }
  // PNG direkt lesen; andere Bilder mit Pillow (dreht nach EXIF) oder ImageMagick in PPM wandeln
  const png = bytes.subarray(0, 4).toString('latin1') === '\x89PNG' ? readPng(bytes) : null;
  if (png) {
    const img = toRasterWidth(png);
    pages.push({ w: A4.w, h: (A4.w * img.H) / img.W, img });
    return { kind: 'image', bytes, file, pages, dir };
  }
  const out = path.join(dir, 'bild.ppm');
  try {
    python(`import sys
from PIL import Image, ImageOps
im = ImageOps.exif_transpose(Image.open(sys.argv[1])).convert("RGB")
w = ${RASTER_W}
im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
im.save(sys.argv[2])`, [file, out]);
  } catch {
    // ImageMagick; unter Windows ist "convert" ein Laufwerksprogramm, deshalb dort nur "magick"
    const im = process.platform === 'win32' ? ['magick'] : ['magick', 'convert'];
    try {
      let done = false;
      for (const bin of im) { try { cp.execFileSync(bin, [file, '-auto-orient', '-resize', `${RASTER_W}x`, out], { stdio: 'ignore' }); done = true; break; } catch (e) { if (e.code !== 'ENOENT') throw e; } }
      if (!done) throw new Error('kein ImageMagick');
    }
    catch { fail('Bild konnte nicht gelesen werden (Pillow oder ImageMagick fehlt).'); }
  }
  const img = readPpm(out);
  pages.push({ w: A4.w, h: (A4.w * img.H) / img.W, img });
  return { kind: isJpeg(bytes) ? 'jpeg' : 'image', bytes, file, pages, dir };
}

/* ---------- Papier für GoodNotes ---------- */
function pdfOf(objs) {
  const parts = []; let len = 0; const off = [];
  const put = (x) => { const b = Buffer.isBuffer(x) ? x : Buffer.from(x, 'latin1'); parts.push(b); len += b.length; };
  put('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  objs.forEach((o, i) => {
    off.push(len);
    put(`${i + 1} 0 obj\n${o.dict}\n`);
    if (o.stream) { put('stream\n'); put(o.stream); put('\nendstream\n'); }
    put('endobj\n');
  });
  const x = len;
  put(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join(''));
  put(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`);
  return Buffer.concat(parts);
}
function imagePdf(img, w, h) {
  const data = zlib.deflateSync(img.rgb, { level: 6 });
  const content = Buffer.from(`q ${w.toFixed(3)} 0 0 ${h.toFixed(3)} 0 0 cm /Im0 Do Q`);
  return pdfOf([
    { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
    { dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { dict: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w.toFixed(3)} ${h.toFixed(3)}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>` },
    { dict: `<< /Type /XObject /Subtype /Image /Width ${img.W} /Height ${img.H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>`, stream: data },
    { dict: `<< /Length ${content.length} >>`, stream: content },
  ]);
}
// Liniertes A4-Papier als Vektor-PDF
function linedPdf(page, rules) {
  let c = '0.80 0.83 0.88 RG 0.6 w\n';
  if (rules) for (let y = rules.first; y < page.h - 10; y += rules.gap) c += `0 ${(page.h - y).toFixed(2)} m ${page.w.toFixed(2)} ${(page.h - y).toFixed(2)} l S\n`;
  const content = Buffer.from(c);
  return pdfOf([
    { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
    { dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { dict: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.w.toFixed(3)} ${page.h.toFixed(3)}] /Contents 4 0 R >>` },
    { dict: `<< /Length ${content.length} >>`, stream: content },
  ]);
}
function sheetPapers(sheet) {
  if (sheet.kind === 'pdf' && sheet.pages.length === 1) return [{ pdf: sheet.bytes, w: sheet.pages[0].w * U, h: sheet.pages[0].h * U }];
  return sheet.pages.map((pg, i) => {
    let pdf = null;
    if (sheet.kind === 'pdf') {
      // einzelne Seite als Vektor-PDF herauslösen, sonst das Seitenbild nehmen
      try {
        const out = path.join(sheet.dir, `seite-${i + 1}.pdf`);
        cp.execFileSync('pdfseparate', ['-f', String(i + 1), '-l', String(i + 1), sheet.file, out], { stdio: 'ignore' });
        pdf = fs.readFileSync(out);
      } catch {}
    } else if (sheet.kind === 'jpeg') {
      const sz = jpegSize(sheet.bytes);
      if (sz && Math.abs(sz[0] / sz[1] - pg.img.W / pg.img.H) < 0.01) pdf = Buffer.from(GN.jpegPdf(new Uint8Array(sheet.bytes), sz[0], sz[1], pg.w, pg.h));
    }
    return { pdf: pdf || imagePdf(pg.img, pg.w, pg.h), w: pg.w * U, h: pg.h * U };
  });
}

/* ---------- Ausgabe ---------- */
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
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * (pts[i * 2] - ax) - dx * (pts[i * 2 + 1] - ay)) / len; if (d > best) { best = d; bi = i; } }
    if (best > eps) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}
const safeName = (s) => String(s || 'Handschrift').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80) || 'Handschrift';
function writeOutputs(title, pages, st, opts) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(WORK, { recursive: true });
  const name = safeName(title);
  const col = hexRgb(st.color);
  const previews = [], files = [];
  // PNG je Seite: immer als Vorschau im Arbeitsordner, in der Ausgabe nur auf Wunsch
  pages.forEach((pg, i) => {
    const img = pg.bg ? { W: pg.bg.W, H: pg.bg.H, rgb: Buffer.from(pg.bg.rgb) } : blank(RASTER_W, Math.round((RASTER_W * pg.h) / pg.w));
    const k = img.W / pg.w;
    if (!pg.bg && pg.rules) {
      if (pg.rules.papier === 'karo') {
        for (let y = KARO.grid; y < pg.h; y += KARO.grid) drawPolyline(img, [0, y * k, img.W, y * k], 0.5, [208, 210, 211]);
        for (let x = KARO.grid; x < pg.w; x += KARO.grid) drawPolyline(img, [x * k, 0, x * k, img.H], 0.5, [208, 210, 211]);
      } else for (let y = pg.rules.first; y < pg.h - 10; y += pg.rules.gap) drawPolyline(img, [0, y * k, img.W, y * k], 0.6, [204, 212, 224]);
    }
    const r = Math.max(0.6, (st.penMm * PT_MM * k) / 2);
    for (const s of pg.strokes) drawPolyline(img, s.map((v) => v * k), r, col);
    const fname = pages.length > 1 ? `${name} - Seite ${i + 1}.png` : `${name}.png`;
    const f = path.join(WORK, fname);
    writePng(f, img);
    previews.push(f);
    if (opts.png) { const o = path.join(OUT, fname); fs.copyFileSync(f, o); files.push(o); }
  });
  // GoodNotes-Datei
  const tpl = { events: fs.readFileSync(path.join(ASSETS, 'vorlage.events.pb')), pdf: fs.readFileSync(path.join(ASSETS, 'papier.pdf')), searchPdf: fs.readFileSync(path.join(ASSETS, 'suche-papier.pb')) };
  const rgba = col.map((c) => c / 255).concat(1);
  const width = st.penMm / GN.MM;
  const gnPages = pages.map((pg, i) => ({
    paper: i,
    strokes: pg.strokes.map((s) => ({ pts: simplify(s.map((v) => +(v * U).toFixed(3)), 0.4), width, color: rgba })),
  }));
  // Vorschaubild für GoodNotes: erste Seite als JPEG über Pillow, sonst ein leeres Blatt
  let thumbnail = fs.readFileSync(path.join(ASSETS, 'vorschau-leer.jpg'));
  try {
    const tj = path.join(tmpDir(), 'vorschau.jpg');
    python('import sys\nfrom PIL import Image\nim = Image.open(sys.argv[1]).convert("RGB")\nim.thumbnail((386, 2000))\nim.save(sys.argv[2], quality=72)', [previews[0], tj]);
    thumbnail = fs.readFileSync(tj);
  } catch {}
  const data = GN.build(tpl, gnPages, { title: String(title || 'Handschrift'), papers: opts.papers || null, thumbnail: new Uint8Array(thumbnail) });
  const gf = path.join(OUT, `${name}.goodnotes`);
  fs.writeFileSync(gf, data);
  files.unshift(gf);
  return { files, previews };
}

/* ---------- Befehle ---------- */
const pct = (v) => `${Math.round(v * 100)} %`;
function stilText(st) {
  return [`Schriftgröße ${pct(st.size)}`, `Buchstabenabstand ${pct(st.letterSpace)}`, `Wortabstand ${pct(st.wordSpace)}`, `Stift ${st.penMm} mm`,
    `Neigung ${st.slant}°`, `Tinte ${st.color}`, `Abstand zur Linie ${pct(st.lift)}`,
    `Karo: Zeilen alle ${st.gnBoxes}, erste Zeile ${st.gnFirst}, Rand links ${st.gnLeft}, rechts ${st.gnRight} Kästchen`].join(', ');
}
function cmdInfo() {
  const set = loadSet();
  const keys = Object.keys(set.glyphs);
  const single = keys.filter((k) => k.length === 1).sort();
  const want = 'abcdefghijklmnopqrstuvwxyzäöüßABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜ0123456789.,:;!?-()"\'/+=%&€@*';
  console.log(`Zeichensatz: ${set.file}`);
  console.log(`Zeichen (${single.length}): ${single.join('')}`);
  const pairs = keys.filter((k) => k.length > 1);
  if (pairs.length) console.log(`Buchstabengruppen: ${pairs.join(' ')}`);
  const miss = [...want].filter((c) => !set.glyphs[c]);
  console.log(`Fehlen (werden als Lücke gesetzt): ${miss.length ? miss.join(' ') : 'keine'}`);
  console.log('Typografische Anführungszeichen und Gedankenstriche werden automatisch auf vorhandene Zeichen abgebildet.');
  console.log(`Gespeicherter Stil des Nutzers (gilt automatisch, nicht ändern): ${stilText(set.stil)}`);
}

function cmdErkennen(file) {
  if (!file) fail('Aufruf: node handschrift.js erkennen <blatt.pdf|bild>');
  const sheet = loadSheet(file);
  const fields = [];
  sheet.pages.forEach((pg, i) => {
    for (const f of Erkennung.findFields(darkOf(pg.img), pg.img.W, pg.img.H, pg.w)) fields.push({ ...f, page: i });
  });
  Erkennung.orderFields(fields);
  const r1 = (v) => Math.round(v * 10) / 10;
  const out = fields.map((f, i) => {
    const o = { nr: i + 1, seite: f.page + 1, art: f.kind === 'lines' ? 'linien' : 'kasten', x: r1(f.x), y: r1(f.y), b: r1(f.w), h: r1(f.h) };
    if (f.kind === 'lines') o.linien = f.lines.map(r1);
    o.text = '';
    return o;
  });
  fs.mkdirSync(WORK, { recursive: true });
  const base = safeName(path.basename(file).replace(/\.[^.]+$/, ''));
  const jf = path.join(WORK, `${base} - felder.json`);
  fs.writeFileSync(jf, JSON.stringify({ blatt: path.resolve(file), seiten: sheet.pages.map((p) => ({ b: r1(p.w), h: r1(p.h) })), felder: out }, null, 1));
  // Übersicht: Felder blau mit Nummer, Maßstab in pt am Rand
  const imgs = sheet.pages.map((pg, i) => {
    const img = { W: pg.img.W, H: pg.img.H, rgb: Buffer.from(pg.img.rgb) };
    const k = img.W / pg.w, blue = [10, 98, 208], px = Math.max(2, Math.round(img.W / 500));
    for (let v = 50; v < pg.w; v += 50) { drawPolyline(img, [v * k, 0, v * k, v % 100 ? 8 : 16], 0.6, [200, 40, 40]); if (v % 100 === 0) drawNumber(img, v * k + 3, 18, v, 2, [200, 40, 40]); }
    for (let v = 50; v < pg.h; v += 50) { drawPolyline(img, [0, v * k, v % 100 ? 8 : 16, v * k], 0.6, [200, 40, 40]); if (v % 100 === 0) drawNumber(img, 18, v * k + 3, v, 2, [200, 40, 40]); }
    for (const f of out.filter((q) => q.seite === i + 1)) {
      const x0 = f.x * k, y0 = f.y * k, x1 = (f.x + f.b) * k, y1 = (f.y + f.h) * k;
      fillRect(img, x0, y0, x1, y1, blue, 0.08);
      drawPolyline(img, [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0], 1.2, blue);
      if (f.linien) for (const l of f.linien) drawPolyline(img, [x0, l * k, x1, l * k], 0.8, [230, 120, 20]);
      drawNumber(img, x0 + px * 2, y0 + px * 2, f.nr, px, [255, 255, 255], blue);
    }
    const p = path.join(WORK, sheet.pages.length > 1 ? `${base} - felder - Seite ${i + 1}.png` : `${base} - felder.png`);
    writePng(p, img);
    return p;
  });
  console.log(`${out.length} Schreibstellen auf ${sheet.pages.length} Seite(n) gefunden.`);
  console.log(`Seitengröße in pt: ${sheet.pages.map((p) => `${r1(p.w)} x ${r1(p.h)}`).join(', ')}`);
  console.log(`Felder: ${jf}`);
  console.log(`Übersicht (blau = Feld mit Nummer, orange = Schreiblinie, rot = Maßstab in pt): ${imgs.join(', ')}`);
}

function cmdSetzen(file) {
  if (!file) fail('Aufruf: node handschrift.js setzen <auftrag.json>');
  let job;
  try { job = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail(`Auftrag ${file} nicht lesbar: ${e.message}`); }
  const set = loadSet();
  const st = { ...set.stil, ...(job.stil || {}) };
  const title = job.titel || 'Handschrift';
  let pages, missing = new Set(), papers = null, notes = [];
  if (job.blatt) {
    const sheet = loadSheet(job.blatt);
    const felder = job.felder || [];
    felder.forEach(checkField);
    pages = sheet.pages.map((pg) => ({ w: pg.w, h: pg.h, bg: pg.img, strokes: [] }));
    felder.forEach((f, i) => {
      if (!f.text) return;
      const pg = pages[f.seite - 1];
      if (!pg) fail(`Feld ${f.nr || i + 1}: Seite ${f.seite} gibt es nicht.`);
      const Lf = layoutField(set, st, { ...f, nr: f.nr != null ? f.nr : i + 1 });
      Lf.missing.forEach((c) => missing.add(c));
      if (Lf.overflow) notes.push(`Feld ${f.nr || i + 1} läuft über (Text zu lang oder Feld zu klein).`);
      Lf.rows.forEach((row, r) => { for (const it of row) pg.strokes.push(...glyphStrokes(it, Lf.x0 + it.x * Lf.xh, Lf.bases[r], Lf.xh, st)); });
    });
    papers = sheetPapers(sheet);
  } else {
    if (typeof job.text !== 'string') fail('Der Auftrag braucht "text" (Fließtext) oder "blatt" mit "felder".');
    const papier = job.papier || 'karo';
    if (!['karo', 'liniert', 'blanko'].includes(papier)) fail('"papier" muss "karo", "liniert" oder "blanko" sein.');
    const res = setText(set, st, job.text, papier);
    pages = res.pages; missing = res.missing;
    if (papier !== 'karo') papers = pages.map((pg) => ({ pdf: linedPdf(pg, pg.rules), w: pg.w * U, h: pg.h * U }));
  }
  const { files, previews } = writeOutputs(title, pages, st, { papers, png: job.png === true });
  console.log(`Fertig: ${pages.length} Seite(n). Für den Nutzer:`);
  files.forEach((f) => console.log('  ' + f));
  console.log('Vorschau nur zum Prüfen (nicht an den Nutzer geben):');
  previews.forEach((f) => console.log('  ' + f));
  console.log(`Stil: ${stilText(st)}${job.stil ? ' (mit Änderungen aus dem Auftrag)' : ' (gespeicherte Einstellungen des Nutzers)'}`);
  if (missing.size) console.log(`ACHTUNG, diese Zeichen fehlen im Zeichensatz und wurden ausgelassen: ${[...missing].join(' ')}`);
  notes.forEach((n) => console.log('HINWEIS: ' + n));
}

if (cmd === 'info') cmdInfo();
else if (cmd === 'erkennen') cmdErkennen(arg);
else if (cmd === 'setzen') cmdSetzen(arg);
else { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 11).join('\n')); process.exit(cmd ? 1 : 0); }
