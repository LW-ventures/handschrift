'use strict';
/* Baut das Claude-Skill-Paket (ZIP) mit dem eigenen Zeichensatz. Gemeinsam für Web-App und Build-Skript. */
(function (root) {
  // Ramer-Douglas-Peucker auf x,y,(p)-Folgen; Ergebnis nur x,y, auf 3 Stellen gerundet
  function packStroke(st, step, eps) {
    const n = Math.floor(st.length / step);
    if (!n) return [];
    const X = (i) => st[i * step], Y = (i) => st[i * step + 1];
    const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      if (b - a < 2) continue;
      const dx = X(b) - X(a), dy = Y(b) - Y(a), len = Math.hypot(dx, dy) || 1e-9;
      let best = -1, bi = -1;
      for (let i = a + 1; i < b; i++) {
        const d = len < 1e-6 ? Math.hypot(X(i) - X(a), Y(i) - Y(a)) : Math.abs(dy * (X(i) - X(a)) - dx * (Y(i) - Y(a))) / len;
        if (d > best) { best = d; bi = i; }
      }
      if (best > eps) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(+X(i).toFixed(3), +Y(i).toFixed(3));
    return out;
  }
  // glyphs im Format der App ({ Zeichen: [{ s: [[x, y, p, …]], w }] }) -> kompakt ohne Druck
  function packGlyphs(glyphs, eps = 0.004) {
    const out = {};
    for (const [k, vs] of Object.entries(glyphs || {})) {
      const list = (vs || []).filter((v) => v && v.s && v.s.length).map((v) => ({ w: +(+v.w).toFixed(3), s: v.s.map((s) => packStroke(s, 3, eps)).filter((s) => s.length) }));
      if (list.length) out[k] = list;
    }
    return out;
  }
  const STIL_KEYS = ['size', 'letterSpace', 'wordSpace', 'penMm', 'slant', 'color', 'jitter', 'seed', 'lift', 'gnBoxes', 'gnFirst', 'gnLeft', 'gnRight', 'sheetXh'];
  // files: { 'SKILL.md': Uint8Array, 'scripts/handschrift.js': …, 'assets/…': … } (ohne Zeichensatz)
  function buildSkillZip(GN, files, glyphs, settings, pairs) {
    const stil = {};
    for (const k of STIL_KEYS) if (settings && settings[k] != null) stil[k] = settings[k];
    const set = { app: 'handschrift', version: 1, format: 'xy', erstellt: new Date().toISOString().slice(0, 10), pairs: pairs || [], stil, glyphs: packGlyphs(glyphs) };
    const enc = new TextEncoder();
    const list = Object.entries(files).map(([p, b]) => ['handschrift/' + p, b]);
    list.push(['handschrift/assets/zeichensatz.json', enc.encode(JSON.stringify(set))]);
    return GN.zip(list);
  }
  // Dateien, die in das Paket gehören: Ziel im Skill -> Pfad in der Web-App
  const SOURCES = {
    'SKILL.md': 'skill/SKILL.md',
    'scripts/handschrift.js': 'skill/handschrift.js',
    'scripts/goodnotes.js': 'goodnotes.js',
    'scripts/erkennung.js': 'erkennung.js',
    'assets/vorlage.events.pb': 'goodnotes/vorlage.events.pb',
    'assets/papier.pdf': 'goodnotes/papier.pdf',
    'assets/suche-papier.pb': 'goodnotes/suche-papier.pb',
    'assets/vorschau-leer.jpg': 'skill/vorschau-leer.jpg',
  };
  const api = { packGlyphs, buildSkillZip, SOURCES };
  root.Skillpaket = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
