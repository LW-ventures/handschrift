'use strict';
/* Arbeitsblatt: PDF oder Bild laden, Schreibstellen erkennen, Felder in eigener Handschrift füllen.
   Nutzt die gemeinsamen Teile aus app.js (S, glyphs, makeSetter, drawGlyph, toast, DB …).
   Alle Maße auf dem Blatt sind in pt (1/72 Zoll); Bilder gelten als A4 breit. */

const PT_MM = 72 / 25.4;             // pt pro mm
const RASTER_W = 1600;               // Rasterbreite für Vorschau, Erkennung und GoodNotes-Papier
const MAX_SHEET_PAGES = 20;
const A4_PT = { w: 595.28, h: 841.89 };

CONTROLS.sheet = [
  { k: 'sheetXh', label: 'Schriftgröße', min: 1, max: 6, step: 0.1, mul: 1, unit: 'mm', dec: 1, hardMin: 0.4, hardMax: 40 },
];
if (S.sheetXh == null) S.sheetXh = 2.2;
if (S.sheetShow == null) S.sheetShow = true;

const sheet = { name: '', kind: null, bytes: null, pages: [], fields: [], loaded: false, loading: null };
let selId = null, addMode = false, sheetTimer, saveSheetTimer, pdfjsLib = null;

/* ---------- Laden ---------- */
async function loadPdfjs() {
  if (pdfjsLib) return pdfjsLib;
  pdfjsLib = await import('./vendor/pdfjs/pdf.min.js');
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.js', location.href).href;
  return pdfjsLib;
}
const isPdfBytes = (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
const toBlobP = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));

// Zeichnet Seite i in eine Leinwand mit der gewünschten Pixelbreite
async function rasterPage(i, widthPx) {
  const pg = sheet.pages[i];
  const c = document.createElement('canvas');
  c.width = Math.round(widthPx); c.height = Math.round((widthPx * pg.h) / pg.w);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, c.width, c.height);
  if (sheet.kind === 'pdf') {
    const doc = await sheetDoc();
    const page = await doc.getPage(i + 1);
    const vp = page.getViewport({ scale: c.width / pg.w });
    await page.render({ canvasContext: x, viewport: vp }).promise;
  } else {
    x.drawImage(sheet.original, 0, 0, c.width, c.height);
  }
  return c;
}
let pdfDocP = null;
function sheetDoc() {
  if (!pdfDocP) pdfDocP = loadPdfjs().then((lib) => lib.getDocument({ data: sheet.bytes.slice() }).promise);
  return pdfDocP;
}

async function openSheet(rec, detect) {
  sheet.loaded = false; selId = null;
  sheet.name = rec.name; sheet.kind = rec.kind; sheet.bytes = rec.bytes;
  sheet.pages.forEach((p) => URL.revokeObjectURL(p.url));
  sheet.pages = []; pdfDocP = null; sheet.original = null;
  let n = 1;
  if (rec.kind === 'pdf') {
    const doc = await sheetDoc();
    n = Math.min(doc.numPages, MAX_SHEET_PAGES);
    if (doc.numPages > MAX_SHEET_PAGES) toast(`Nur die ersten ${MAX_SHEET_PAGES} Seiten werden geladen.`);
    for (let i = 0; i < n; i++) {
      const vp = (await doc.getPage(i + 1)).getViewport({ scale: 1 });
      sheet.pages.push({ w: vp.width, h: vp.height });
    }
  } else {
    const img = await createImageBitmap(new Blob([rec.bytes]));
    sheet.original = img;
    sheet.pages.push({ w: A4_PT.w, h: (A4_PT.w * img.height) / img.width });
  }
  const found = [];
  for (let i = 0; i < sheet.pages.length; i++) {
    const c = await rasterPage(i, RASTER_W);
    if (detect) found.push(...detectFields(c, i));
    const blob = await toBlobP(c, 'image/jpeg', 0.9);
    const pg = sheet.pages[i];
    pg.px = c.width; pg.py = c.height;
    pg.jpeg = new Uint8Array(await blob.arrayBuffer());
    pg.url = URL.createObjectURL(blob);
    pg.img = await createImageBitmap(blob);
    c.width = c.height = 0;
  }
  sheet.fields = detect ? orderFields(found) : rec.fields || [];
  sheet.loaded = true;
  selId = null;
}

async function pickSheetFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = isPdfBytes(bytes) ? 'pdf' : 'image';
  const name = file.name.replace(/\.[^.]+$/, '') || 'Arbeitsblatt';
  setSheetBusy(true, 'Blatt wird gelesen …');
  try {
    await openSheet({ name, kind, bytes }, true);
    saveSheet(true);
    setSheetBusy(false);
    buildSheetDom();
    const n = sheet.fields.length;
    toast(n ? `${n} ${n === 1 ? 'Schreibstelle' : 'Schreibstellen'} erkannt. Tipp eine an und schreib los.` : 'Keine Schreibstellen erkannt. Zieh Felder mit „Feld ziehen“ selbst auf.');
  } catch (e) {
    console.error(e);
    toast('Die Datei konnte nicht gelesen werden.');
    setSheetBusy(false);
    renderSheetEmpty();
    return;
  }
  setSheetBusy(false);
}

function saveSheet(now) {
  clearTimeout(saveSheetTimer);
  const run = async () => {
    try { await DB.set('sheet', { name: sheet.name, kind: sheet.kind, bytes: sheet.bytes, fields: sheet.fields }); }
    catch { toast('Arbeitsblatt konnte nicht gespeichert werden.'); }
  };
  if (now) run(); else saveSheetTimer = setTimeout(run, 500);
}
async function restoreSheet() {
  if (sheet.loaded || sheet.loading) return sheet.loading;
  sheet.loading = (async () => {
    try {
      const rec = await DB.get('sheet');
      if (rec && rec.bytes) { setSheetBusy(true, 'Blatt wird geladen …'); await openSheet(rec, false); }
    } catch (e) { console.error(e); }
    finally { setSheetBusy(false); sheet.loading = null; }
  })();
  return sheet.loading;
}

/* ---------- Erkennung von Schreibstellen ---------- */
// Liefert Felder: Linien (Unterstriche, Schreiblinien, auch gepunktet) und leere Tabellen- oder Kastenzellen
function detectFields(c, pi) {
  const pg = sheet.pages[pi];
  const W = c.width, H = c.height, k = W / pg.w;            // Pixel pro pt
  const px = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const dark = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < dark.length; i++, j += 4) dark[i] = px[j] * 0.299 + px[j + 1] * 0.587 + px[j + 2] * 0.114 < 170 ? 1 : 0;
  const maxT = Math.max(3, Math.round(W / 400));            // dickste Linie in Pixeln
  const tol = maxT + 3;
  const mm = PT_MM * k;                                      // Pixel pro mm

  // Läufe dunkler Pixel entlang einer Richtung, kurze Lücken erlaubt (gepunktete Linien)
  function runs(len, across, at, minLen, gapMax, density) {
    const out = [];
    for (let a = 0; a < across; a++) {
      let b = 0;
      while (b < len) {
        if (!at(a, b)) { b++; continue; }
        let last = b, cnt = 0, e = b;
        while (e < len && e - last <= gapMax) { if (at(a, e)) { last = e; cnt++; } e++; }
        const l = last - b + 1;
        if (l >= minLen && cnt / l >= density) out.push({ a, b0: b, b1: last, d: cnt / l });
        b = last + 1;
      }
    }
    return out;
  }
  // benachbarte Läufe zu Linien zusammenfassen; zu dicke Gebilde sind Text oder Flächen
  function merge(list) {
    const segs = [], open = [];
    for (const r of list) {
      let hit = null;
      for (const s of open) {
        if (s.a1 >= r.a - 1 && Math.min(s.b1, r.b1) - Math.max(s.b0, r.b0) > 0.5 * Math.min(s.b1 - s.b0, r.b1 - r.b0)) { hit = s; break; }
      }
      if (hit) { hit.a1 = r.a; hit.b0 = Math.min(hit.b0, r.b0); hit.b1 = Math.max(hit.b1, r.b1); hit.d = Math.max(hit.d, r.d); }
      else { const s = { a0: r.a, a1: r.a, b0: r.b0, b1: r.b1, d: r.d }; open.push(s); segs.push(s); }
      for (let i = open.length - 1; i >= 0; i--) if (open[i].a1 < r.a - 1) open.splice(i, 1);
    }
    return segs.filter((s) => s.a1 - s.a0 + 1 <= maxT).map((s) => ({ pos: (s.a0 + s.a1) / 2, b0: s.b0, b1: s.b1, d: s.d }));
  }
  const hsRaw = merge(runs(W, H, (y, x) => dark[y * W + x], Math.round(W * 0.035), Math.round(W * 0.006), 0.2))
    .map((s) => ({ y: s.pos, x0: s.b0, x1: s.b1, d: s.d })).sort((a, b) => a.y - b.y);
  const vs = merge(runs(H, W, (x, y) => dark[y * W + x], Math.round(W * 0.02), 1, 0.9))
    .map((s) => ({ x: s.pos, y0: s.b0, y1: s.b1 }));

  const inkShare = (x0, y0, x1, y1) => {
    x0 = Math.max(0, Math.round(x0)); y0 = Math.max(0, Math.round(y0));
    x1 = Math.min(W, Math.round(x1)); y1 = Math.min(H, Math.round(y1));
    if (x1 <= x0 || y1 <= y0) return 0;
    let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0, o = y * W; x < x1; x++) n += dark[o + x];
    return n / ((x1 - x0) * (y1 - y0));
  };

  // Lückenhafte Linien (gepunktet) zählen nur, wenn direkt darüber und darunter nichts ist.
  // So werden die Oberkanten von Wörtern in einer Textzeile nicht für Linien gehalten.
  const hs = hsRaw.filter((h) => h.d >= 0.85 || (inkShare(h.x0, h.y + maxT, h.x1, h.y + 1.5 * mm) < 0.05 && inkShare(h.x0, h.y - 1.5 * mm, h.x1, h.y - maxT) < 0.05));

  // Zellen: zwei waagrechte Linien, dazwischen mindestens zwei durchgehende senkrechte
  const cells = [], seen = new Set();
  for (const a of hs) {
    for (const b of hs) {
      if (b.y <= a.y + 4 * mm) continue;
      if (b.y > a.y + 120 * mm) break;
      const ox0 = Math.max(a.x0, b.x0), ox1 = Math.min(a.x1, b.x1);
      if (ox1 - ox0 < 8 * mm) continue;
      const xs = vs.filter((v) => v.x >= ox0 - tol && v.x <= ox1 + tol && v.y0 <= a.y + tol && v.y1 >= b.y - tol)
        .map((v) => v.x).sort((p, q) => p - q)
        .filter((x, i, arr) => !i || x - arr[i - 1] > tol);
      if (xs.length < 2) continue;
      for (let i = 0; i + 1 < xs.length; i++) {
        const x0 = xs[i], x1 = xs[i + 1];
        if (x1 - x0 < 8 * mm) continue;
        const split = hs.some((h) => h !== a && h !== b && h.y > a.y + tol && h.y < b.y - tol && h.x0 <= x0 + tol * 2 && h.x1 >= x1 - tol * 2);
        if (split) continue;
        a.used = b.used = true;
        const key = `${Math.round(x0)}:${Math.round(a.y)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const ins = tol + 2;
        // Zellen mit vorgedrucktem Inhalt (Überschriften, Beschriftungen) bleiben frei
        if (inkShare(x0 + ins, a.y + ins, x1 - ins, b.y - ins) > 0.012) continue;
        cells.push({ x0: x0 + ins, y0: a.y + ins, x1: x1 - ins, y1: b.y - ins });
      }
    }
  }

  // Übrige Linien sind Schreiblinien, wenn über ihnen nichts gedruckt ist
  const lines = hs.filter((h) => !h.used && h.x1 - h.x0 >= 12 * mm && inkShare(h.x0, h.y - 5 * mm, h.x1, h.y - tol) < 0.03);
  const groups = [];
  for (const l of lines) {
    const g = groups.find((g) => {
      const p = g.ls[g.ls.length - 1], d = l.y - p.y;
      return Math.abs(l.x0 - p.x0) < 3 * mm && Math.abs(l.x1 - p.x1) < 3 * mm && d >= 5 * mm && d <= 16 * mm && (!g.d || Math.abs(d - g.d) < 0.2 * g.d);
    });
    if (g) { g.d = g.d || l.y - g.ls[g.ls.length - 1].y; g.ls.push(l); }
    else groups.push({ ls: [l], d: 0 });
  }

  const pt = (v) => v / k;
  const fields = [];
  for (const g of groups) {
    const first = g.ls[0];
    let above = g.d;
    if (!above) {
      // Einzelne Linie: Platz bis zur nächsten Linie darüber, höchstens 9 mm
      const prev = hs.filter((h) => h.y < first.y - 3 * mm && Math.min(h.x1, first.x1) > Math.max(h.x0, first.x0)).pop();
      above = Math.min(9 * mm, prev ? first.y - prev.y : 9 * mm);
    }
    const x0 = Math.min(...g.ls.map((l) => l.x0)), x1 = Math.max(...g.ls.map((l) => l.x1));
    const top = first.y - above * 0.92, bottom = g.ls[g.ls.length - 1].y + 1.2 * mm;
    fields.push({ id: newId(), page: pi, kind: 'lines', x: pt(x0), y: pt(top), w: pt(x1 - x0), h: pt(bottom - top), lines: g.ls.map((l) => pt(l.y)), text: '' });
  }
  for (const c0 of cells) {
    if (c0.y1 - c0.y0 < 4 * mm) continue;
    fields.push({ id: newId(), page: pi, kind: 'box', x: pt(c0.x0), y: pt(c0.y0), w: pt(c0.x1 - c0.x0), h: pt(c0.y1 - c0.y0), text: '' });
  }
  return fields;
}
const newId = () => Math.random().toString(36).slice(2, 10);
// Lesereihenfolge: Seite, dann Zeile (3 mm Spielraum), dann von links nach rechts
function orderFields(list) {
  const key = (f) => (f.kind === 'lines' ? f.lines[0] : f.y);
  return list.sort((a, b) => a.page - b.page || (Math.abs(key(a) - key(b)) > 3 * PT_MM ? key(a) - key(b) : a.x - b.x));
}

/* ---------- Satz in einem Feld ---------- */
const hashStr = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
function wrapText(text, widthPt, xh, seed) {
  const R = mulberry32(seed);
  const setter = makeSetter(R);
  const lineW = Math.max(1, widthPt / xh);
  const rows = [];
  for (const para of normalizeText(text).split('\n')) {
    const words = para.split(' ').filter(Boolean);
    let row = [], cx = 0;
    for (const w of words) {
      const wd = setter.word(w);
      const sp = S.wordSpace * (1 + S.jitter * gauss(R) * 0.15);
      if (row.length && cx + sp + wd.w > lineW) { rows.push(row); row = []; cx = 0; }
      const x0 = row.length ? cx + sp : 0;
      for (const it of wd.items) row.push({ ...it, x: it.x + x0 });
      cx = x0 + wd.w;
    }
    rows.push(row);
  }
  while (rows.length > 1 && !rows[rows.length - 1].length) rows.pop();
  return { rows, missing: setter.missing };
}
// Ergebnis: Zeilen mit Grundlinien, x-Höhe und ob der Text überläuft
function layoutField(f) {
  const seed = (hashStr(f.id) ^ Math.imul(S.seed, 2654435761)) >>> 0;
  const xh0 = S.sheetXh * PT_MM * (f.scale || 1);
  const text = f.text || '';
  if (f.kind === 'lines') {
    const step = f.lines.length > 1 ? f.lines[1] - f.lines[0] : f.lines[0] - f.y;
    const padX = Math.min(2 * PT_MM, f.w * 0.04);
    let xh = Math.min(xh0, step * 0.42), res;
    for (let t = 0; t < 8; t++) {
      res = wrapText(text, f.w - padX * 2, xh, seed);
      if (res.rows.length <= f.lines.length || xh <= xh0 * 0.5) break;
      xh *= 0.9;
    }
    const gap = f.lines.length > 1 ? f.lines[f.lines.length - 1] - f.lines[f.lines.length - 2] : step;
    const bases = res.rows.map((_, i) => (i < f.lines.length ? f.lines[i] : f.lines[f.lines.length - 1] + (i - f.lines.length + 1) * gap) - xh * 0.18);
    return { rows: res.rows, bases, xh, x0: f.x + padX, missing: res.missing, overflow: res.rows.length > f.lines.length };
  }
  const pad = Math.max(1.2 * PT_MM, Math.min(f.w, f.h) * 0.08);
  let xh = Math.min(xh0, f.h * 0.4), res, gap, block;
  for (let t = 0; t < 10; t++) {
    gap = xh * 2.7;
    res = wrapText(text, f.w - pad * 2, xh, seed);
    block = xh * 1.75 + (res.rows.length - 1) * gap + xh * 0.6;
    if (block <= f.h - pad * 1.2 || xh <= xh0 * 0.4) break;
    xh *= 0.9;
  }
  const top = f.y + Math.max(pad * 0.6, (f.h - block) / 2);
  const bases = res.rows.map((_, i) => top + xh * 1.75 + i * gap);
  return { rows: res.rows, bases, xh, x0: f.x + pad, missing: res.missing, overflow: block > f.h + 0.5 };
}
// fn(it, matrix | null, X, base, xh) für jedes Zeichen eines Feldes, Einheiten pt
function eachFieldGlyph(f, fn) {
  const Lf = layoutField(f);
  const sh = -Math.tan((S.slant * Math.PI) / 180), slant = new DOMMatrix([1, 0, sh, 1, 0, 0]);
  Lf.rows.forEach((row, i) => {
    const base = Lf.bases[i];
    for (const it of row) {
      const X = Lf.x0 + it.x * Lf.xh;
      if (it.miss) { fn(it, null, X, base, Lf.xh); continue; }
      const v = it.v, s = it.s, xh = Lf.xh;
      const m = new DOMMatrix().translate(X + (v.w * s * xh) / 2, base + it.dy * xh).rotate((it.rot * 180) / Math.PI)
        .scale(xh * s).translate(-v.w / 2, 0).multiply(slant);
      fn(it, m, X, base, xh);
    }
  });
  return Lf;
}

/* ---------- Zeichnen ---------- */
// scale: Pixel pro pt
function drawSheetPage(ctx, i, scale, o) {
  const pg = sheet.pages[i];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (o.bg) ctx.drawImage(o.bgImage || pg.img, 0, 0, pg.w * scale, pg.h * scale);
  const pen = S.penMm * PT_MM;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const missing = new Set();
  for (const f of sheet.fields) {
    if (f.page !== i || !f.text) continue;
    const Lf = eachFieldGlyph(f, (it, m, X, base, xh) => {
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      if (!m) {
        ctx.font = `500 ${xh * 1.45}px Geist, sans-serif`;
        ctx.fillStyle = o.preview ? '#c2410c' : S.color;
        ctx.fillText(it.miss, X, base);
        return;
      }
      ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
      ctx.strokeStyle = ctx.fillStyle = S.color;
      drawGlyph(ctx, it.v, pen / (xh * it.s));
    });
    Lf.missing.forEach((ch) => missing.add(ch));
    f._overflow = Lf.overflow;
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return missing;
}

/* ---------- Ansicht ---------- */
function setSheetBusy(on, msg) {
  const host = $('#sheetPages');
  if (!host) return;
  host.setAttribute('aria-busy', String(!!on));
  if (on) host.innerHTML = `<div class="empty-state sheet-busy"><div class="skeleton-page" aria-hidden="true"></div><p>${msg || 'Einen Moment …'}</p></div>`;
}
function scheduleSheet(pageOnly) {
  if ($('#view-sheet').hidden || !sheet.loaded) return;
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(() => renderSheet(pageOnly), 40);
}
window.scheduleSheet = scheduleSheet;

async function showSheetView() {
  syncSheetPanel();
  if (!sheet.loaded) {
    await restoreSheet();
    if (!sheet.loaded) { renderSheetEmpty(); return; }
  }
  buildSheetDom();
}
function renderSheetEmpty() {
  $('#sheetPages').innerHTML = `<div class="empty-state"><h2>Noch kein Arbeitsblatt</h2>
    <p>Lade ein PDF oder ein Foto. Linien, Lücken und leere Tabellenzellen werden zu Feldern, in die du tippst. Geschrieben wird in deiner Handschrift.</p>
    <button class="pill-btn primary" type="button" data-pick><i class="ph-bold ph-file-arrow-up" aria-hidden="true"></i>Blatt laden</button></div>`;
  $('#sheetPages [data-pick]').onclick = () => $('#sheetFile').click();
  syncSheetPanel();
}

function buildSheetDom() {
  const host = $('#sheetPages');
  host.innerHTML = '';
  sheet.pages.forEach((pg, i) => {
    const f = document.createElement('figure');
    f.className = 'page sheet-page';
    f.innerHTML = `<figcaption class="page-label mono">${sheet.pages.length > 1 ? `Seite ${i + 1} von ${sheet.pages.length}` : sheet.name}</figcaption>
      <div class="sheet-stage" data-page="${i}" style="aspect-ratio:${pg.w} / ${pg.h}"><canvas></canvas><div class="sheet-overlay"></div></div>`;
    host.append(f);
    bindStage(f.querySelector('.sheet-stage'), i);
  });
  renderSheet();
}

function renderSheet(pageOnly) {
  const host = $('#sheetPages');
  if (!sheet.loaded || !host.querySelector('.sheet-stage')) return;
  const d = DPR();
  $$('.sheet-stage', host).forEach((st) => {
    const i = +st.dataset.page;
    const pg = sheet.pages[i];
    if (pageOnly != null && pageOnly !== i) return;
    const cssW = st.clientWidth || 800;
    const c = st.querySelector('canvas');
    const bw = Math.round(cssW * d), bh = Math.round((bw * pg.h) / pg.w);
    if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
    pg.missing = drawSheetPage(c.getContext('2d'), i, bw / pg.w, { bg: true, preview: true });
    renderOverlay(st, i);
  });
  const missing = new Set();
  sheet.pages.forEach((p) => p.missing && p.missing.forEach((ch) => missing.add(ch)));
  renderSheetMissing(missing);
  syncSheetPanel();
}
function renderSheetMissing(missing) {
  const box = $('#sheetMissing');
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

const pct = (v, total) => `${(v / total) * 100}%`;
function renderOverlay(st, i) {
  const pg = sheet.pages[i];
  const ov = st.querySelector('.sheet-overlay');
  ov.classList.toggle('show-fields', S.sheetShow);
  ov.classList.toggle('adding', addMode);
  const list = sheet.fields.filter((f) => f.page === i);
  const keep = new Set(list.map((f) => f.id));
  $$('.field', ov).forEach((el) => { if (!keep.has(el.dataset.id)) el.remove(); });
  list.forEach((f) => {
    let el = ov.querySelector(`.field[data-id="${f.id}"]`);
    if (!el) {
      el = document.createElement('button');
      el.type = 'button'; el.className = 'field'; el.dataset.id = f.id;
      el.innerHTML = '<span class="field-grip" aria-hidden="true"></span>';
      ov.append(el);
    }
    const n = sheet.fields.indexOf(f) + 1;
    el.style.left = pct(f.x, pg.w); el.style.top = pct(f.y, pg.h);
    el.style.width = pct(f.w, pg.w); el.style.height = pct(f.h, pg.h);
    el.classList.toggle('is-sel', f.id === selId);
    el.classList.toggle('is-filled', !!f.text);
    el.classList.toggle('is-over', !!f._overflow);
    el.setAttribute('aria-label', `Feld ${n}${f.text ? ': ' + f.text.slice(0, 40) : ', leer'}`);
  });
  placeEditor();
}

/* ---------- Bearbeiten ---------- */
const selField = () => sheet.fields.find((f) => f.id === selId) || null;
function select(id, focus) {
  selId = id;
  $$('.field').forEach((el) => el.classList.toggle('is-sel', el.dataset.id === id));
  placeEditor();
  const ed = $('#fieldEditor');
  if (id && focus) {
    const ta = $('#fieldText');
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
  if (id) requestAnimationFrame(() => ed.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  syncSheetPanel();
}
function placeEditor() {
  const ed = $('#fieldEditor');
  const f = selField();
  if (!f) { ed.hidden = true; if (ed.parentElement !== document.body) document.body.append(ed); return; }
  const st = $(`.sheet-stage[data-page="${f.page}"]`);
  if (!st) { ed.hidden = true; return; }
  if (ed.parentElement !== st) st.append(ed);
  const pg = sheet.pages[f.page];
  const below = (f.y + f.h) / pg.h;
  ed.hidden = false;
  ed.style.left = `clamp(0px, ${pct(f.x, pg.w)}, calc(100% - min(380px, 100%)))`;
  if (below < 0.78) { ed.style.top = `calc(${pct(f.y + f.h, pg.h)} + 8px)`; ed.style.bottom = ''; }
  else { ed.style.top = ''; ed.style.bottom = `calc(${pct(pg.h - f.y, pg.h)} + 8px)`; }
  const ta = $('#fieldText');
  if (document.activeElement !== ta || ta.dataset.id !== f.id) ta.value = f.text || '';
  ta.dataset.id = f.id;
  const n = sheet.fields.indexOf(f) + 1;
  $('#fieldPos').textContent = `${n} / ${sheet.fields.length}`;
  $('#fieldPrev').disabled = n <= 1;
  $('#fieldNext').innerHTML = n >= sheet.fields.length
    ? '<i class="ph-bold ph-check" aria-hidden="true"></i>Fertig'
    : 'Weiter<i class="ph-bold ph-arrow-right" aria-hidden="true"></i>';
  $('#fieldScale').textContent = `${Math.round((f.scale || 1) * 100)} %`;
}
function step(dir) {
  const i = sheet.fields.findIndex((f) => f.id === selId);
  const j = i + dir;
  if (j < 0) return;
  if (j >= sheet.fields.length) { select(null); $('#fieldText').blur(); return; }
  select(sheet.fields[j].id, true);
}
function deleteField() {
  const f = selField();
  if (!f) return;
  const i = sheet.fields.indexOf(f);
  sheet.fields.splice(i, 1);
  select(null);
  renderSheet(f.page); saveSheet();
  toast('Feld gelöscht.', { label: 'Rückgängig', run: () => { sheet.fields.splice(i, 0, f); renderSheet(f.page); saveSheet(); select(f.id); } });
}

// Ziehen auf dem Blatt: ausgewähltes Feld verschieben oder an der Ecke größer ziehen, im Zeichenmodus neues Feld aufziehen
function bindStage(st, i) {
  let drag = null;
  const toPt = (e) => {
    const r = st.getBoundingClientRect(), pg = sheet.pages[i];
    return { x: ((e.clientX - r.left) / r.width) * pg.w, y: ((e.clientY - r.top) / r.height) * pg.h };
  };
  st.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.field-editor')) return;
    const el = e.target.closest('.field');
    const p = toPt(e);
    if (addMode && !el) {
      drag = { mode: 'new', start: p, id: null };
    } else if (el && el.dataset.id === selId) {
      const f = selField();
      drag = { mode: e.target.closest('.field-grip') ? 'size' : 'move', start: p, f, orig: { x: f.x, y: f.y, w: f.w, h: f.h, lines: f.lines && f.lines.slice() }, moved: false };
    } else return;
    st.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  st.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = toPt(e), pg = sheet.pages[i];
    const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    if (!drag.moved && Math.hypot(dx, dy) < 2) return;
    drag.moved = true;
    if (drag.mode === 'new') {
      if (!drag.id) {
        const f = { id: newId(), page: i, kind: 'box', x: p.x, y: p.y, w: 1, h: 1, text: '' };
        sheet.fields.push(f); drag.id = f.id; selId = f.id;
      }
      const f = sheet.fields.find((q) => q.id === drag.id);
      f.x = Math.max(0, Math.min(drag.start.x, p.x)); f.y = Math.max(0, Math.min(drag.start.y, p.y));
      f.w = Math.min(pg.w - f.x, Math.abs(dx)); f.h = Math.min(pg.h - f.y, Math.abs(dy));
    } else if (drag.mode === 'move') {
      const o = drag.orig, f = drag.f;
      f.x = Math.max(0, Math.min(pg.w - o.w, o.x + dx)); f.y = Math.max(0, Math.min(pg.h - o.h, o.y + dy));
      if (f.lines) f.lines = o.lines.map((l) => l + (f.y - o.y));
    } else {
      const o = drag.orig, f = drag.f;
      f.w = Math.max(6 * PT_MM, Math.min(pg.w - o.x, o.w + dx)); f.h = Math.max(4 * PT_MM, Math.min(pg.h - o.y, o.h + dy));
      if (f.lines) f.lines = o.lines.map((l) => o.y + ((l - o.y) * f.h) / o.h);
    }
    renderSheet(i);
  });
  const end = () => {
    if (!drag) return;
    const d = drag; drag = null;
    if (d.mode === 'new') {
      const f = sheet.fields.find((q) => q.id === d.id);
      if (f && (f.w < 5 * PT_MM || f.h < 3 * PT_MM)) { sheet.fields.splice(sheet.fields.indexOf(f), 1); selId = null; }
      else if (f) {
        // in die Lesereihenfolge einsortieren
        orderFields(sheet.fields);
        setAddMode(false);
        renderSheet(i); saveSheet(); select(f.id, true);
        return;
      }
      renderSheet(i);
    } else if (d.moved) saveSheet();
  };
  st.addEventListener('pointerup', end);
  st.addEventListener('pointercancel', end);
  st.addEventListener('click', (e) => {
    const el = e.target.closest('.field');
    if (!el || addMode) return;
    if (el.dataset.id !== selId) select(el.dataset.id, true);
  });
}
function setAddMode(on) {
  addMode = on;
  $('#sheetAdd').setAttribute('aria-pressed', String(on));
  $$('.sheet-overlay').forEach((o) => o.classList.toggle('adding', on));
  if (on) { select(null); toast('Zieh auf dem Blatt ein Rechteck auf, wo geschrieben werden soll.'); }
}

function syncSheetPanel() {
  const has = sheet.loaded;
  $('#sheetName').textContent = has ? `${sheet.name} · ${sheet.pages.length} ${sheet.pages.length === 1 ? 'Seite' : 'Seiten'}, ${sheet.fields.length} Felder` : 'Noch kein Blatt geladen.';
  $('#sheetDetect').disabled = !has;
  $('#sheetAdd').disabled = !has;
  $('#sheetPng').disabled = !has;
  $('#sheetShare').disabled = !has;
  $('#sheetGn').disabled = !has;
  $('#sheetShow').checked = S.sheetShow;
  const filled = sheet.fields.filter((f) => f.text).length;
  $('#sheetInfo').textContent = has ? `${filled} von ${sheet.fields.length} Feldern ausgefüllt.` : 'Exportiert wird das Blatt mit deiner Schrift darauf.';
}

/* ---------- Export ---------- */
async function exportSheetPng(share) {
  if (!sheet.loaded) return;
  await document.fonts.ready;
  const files = [];
  for (let i = 0; i < sheet.pages.length; i++) {
    const pg = sheet.pages[i];
    const wPx = Math.min(pg.w * (300 / 72), Math.sqrt(MAX_CANVAS_PX * (pg.w / pg.h)));   // 300 dpi, Safari-Grenze beachten
    const bgc = await rasterPage(i, wPx);
    const c = document.createElement('canvas');
    c.width = bgc.width; c.height = bgc.height;
    drawSheetPage(c.getContext('2d'), i, c.width / pg.w, { bg: true, bgImage: bgc, preview: false });
    bgc.width = bgc.height = 0;
    const blob = await toBlobP(c, 'image/png');
    c.width = c.height = 0;
    const name = sheet.pages.length > 1 ? `${sheet.name}-seite-${i + 1}.png` : `${sheet.name}.png`;
    files.push(new File([blob], name, { type: 'image/png' }));
  }
  if (share && navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); } catch (e) { if (e.name !== 'AbortError') toast('Teilen hat nicht geklappt.'); }
    return;
  }
  files.forEach((f, i) => setTimeout(() => downloadBlob(f, f.name), i * 400));
  toast(files.length > 1 ? `${files.length} Seiten werden gespeichert.` : 'PNG wird gespeichert.');
}

async function exportSheetGn() {
  if (!sheet.loaded) return;
  const btn = $('#sheetGn');
  btn.setAttribute('aria-busy', 'true');
  try {
    const tpl = await loadGnTemplate();
    const U = 11 / 6;                       // GoodNotes-Einheiten pro pt
    const color = inkRgba();
    const width = S.penMm / GN.MM;
    const missing = new Set();
    const pages = sheet.pages.map((pg, i) => {
      const strokes = [];
      for (const f of sheet.fields) {
        if (f.page !== i || !f.text) continue;
        const Lf = eachFieldGlyph(f, (it, m) => {
          if (!m) return;
          for (const st of it.v.s) {
            const pts = [];
            for (let j = 0; j < st.length; j += 3) {
              const p = m.transformPoint({ x: st[j], y: st[j + 1] });
              pts.push(+(p.x * U).toFixed(3), +(p.y * U).toFixed(3));
            }
            strokes.push({ pts: simplify(pts, 0.4), width, color });
          }
        });
        Lf.missing.forEach((ch) => missing.add(ch));
      }
      return { strokes, paper: i };
    });
    // Papier: ein einseitiges PDF bleibt wie es ist, sonst je Seite ein Bild-PDF
    const papers = sheet.kind === 'pdf' && sheet.pages.length === 1
      ? [{ pdf: sheet.bytes, w: sheet.pages[0].w * U, h: sheet.pages[0].h * U }]
      : sheet.pages.map((pg) => ({ pdf: GN.jpegPdf(pg.jpeg, pg.px, pg.py, pg.w, pg.h), w: pg.w * U, h: pg.h * U }));
    const p0 = sheet.pages[0];
    const tc = document.createElement('canvas');
    tc.width = 386; tc.height = Math.round((386 * p0.h) / p0.w);
    drawSheetPage(tc.getContext('2d'), 0, tc.width / p0.w, { bg: true, preview: false });
    const thumb = new Uint8Array(await (await toBlobP(tc, 'image/jpeg', 0.72)).arrayBuffer());
    const data = GN.build(tpl, pages, { title: sheet.name, thumbnail: thumb, papers });
    const name = `${sheet.name}.goodnotes`;
    const blob = new Blob([data], { type: 'application/octet-stream' });
    const file = new File([blob], name, { type: 'application/octet-stream' });
    if (missing.size) toast(`Achtung, diese Zeichen fehlen in der Datei: ${[...missing].join(' ')}`);
    if (navigator.canShare && navigator.canShare({ files: [file] }) && 'ontouchend' in document) {
      try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') downloadBlob(blob, name); }
    } else {
      downloadBlob(blob, name);
      if (!missing.size) toast('GoodNotes-Datei wird gespeichert.');
    }
  } catch (e) {
    console.error(e);
    toast('GoodNotes-Datei konnte nicht erstellt werden.');
  } finally { btn.removeAttribute('aria-busy'); }
}

/* ---------- Bedienelemente ---------- */
(function initSheet() {
  $('#sheetPick').onclick = () => $('#sheetFile').click();
  $('#sheetFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) pickSheetFile(f); };
  $('#sheetDetect').onclick = async () => {
    if (!sheet.loaded) return;
    const typed = sheet.fields.filter((f) => f.text).length;
    const old = sheet.fields;
    setSheetBusy(true, 'Schreibstellen werden gesucht …');
    try {
      const found = [];
      for (let i = 0; i < sheet.pages.length; i++) { const c = await rasterPage(i, RASTER_W); found.push(...detectFields(c, i)); c.width = c.height = 0; }
      sheet.fields = orderFields(found);
      selId = null;
    } finally { setSheetBusy(false); }
    buildSheetDom(); saveSheet();
    toast(`${sheet.fields.length} Schreibstellen erkannt.`, typed ? { label: 'Rückgängig', run: () => { sheet.fields = old; buildSheetDom(); saveSheet(); } } : undefined);
  };
  $('#sheetAdd').onclick = () => setAddMode(!addMode);
  $('#sheetShow').onchange = (e) => { S.sheetShow = e.target.checked; saveSettings(); $$('.sheet-overlay').forEach((o) => o.classList.toggle('show-fields', S.sheetShow)); };
  const ta = $('#fieldText');
  ta.addEventListener('input', () => {
    const f = selField();
    if (!f) return;
    f.text = ta.value;
    scheduleSheet(f.page); saveSheet();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { select(null); ta.blur(); }
  });
  $('#fieldPrev').onclick = () => step(-1);
  $('#fieldNext').onclick = () => step(1);
  $('#fieldDelete').onclick = deleteField;
  $('#fieldClose').onclick = () => select(null);
  const scaleBy = (k) => {
    const f = selField(); if (!f) return;
    f.scale = Math.max(0.3, Math.min(4, Math.round((f.scale || 1) * k * 100) / 100));
    renderSheet(f.page); saveSheet();
  };
  $('#fieldSmaller').onclick = () => scaleBy(1 / 1.15);
  $('#fieldBigger').onclick = () => scaleBy(1.15);
  const touchShare = navigator.canShare && /iPad|iPhone|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;
  $('#sheetShare').hidden = !touchShare;
  $('#sheetPng').hidden = touchShare;
  $('#sheetShare').onclick = () => exportSheetPng(true);
  $('#sheetPng').onclick = () => exportSheetPng(false);
  $('#sheetGn').onclick = exportSheetGn;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && addMode) setAddMode(false); });
})();
