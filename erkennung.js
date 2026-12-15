'use strict';
/* Erkennung von Schreibstellen auf einem Arbeitsblatt. Gemeinsam für Webseite (blatt.js) und Claude-Skill.
   dark: Uint8Array W*H mit 1 = dunkles Pixel, ptW: Seitenbreite in pt. Ergebnis in pt:
   { kind: 'lines', x, y, w, h, lines: [Grundlinien] } für Linien, { kind: 'box', x, y, w, h } für leere Zellen. */
(function (root) {
  function darkMask(rgba, W, H) {
    const dark = new Uint8Array(W * H);
    for (let i = 0, j = 0; i < dark.length; i++, j += 4) dark[i] = rgba[j] * 0.299 + rgba[j + 1] * 0.587 + rgba[j + 2] * 0.114 < 170 ? 1 : 0;
    return dark;
  }
  function findFields(dark, W, H, ptW) {
    const k = W / ptW;                                          // Pixel pro pt
    const maxT = Math.max(3, Math.round(W / 400));            // dickste Linie in Pixeln
    const tol = maxT + 3;
    const mm = (72 / 25.4) * k;                                     // Pixel pro mm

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
      fields.push({ kind: 'lines', x: pt(x0), y: pt(top), w: pt(x1 - x0), h: pt(bottom - top), lines: g.ls.map((l) => pt(l.y)) });
    }
    for (const c0 of cells) {
      if (c0.y1 - c0.y0 < 4 * mm) continue;
      fields.push({ kind: 'box', x: pt(c0.x0), y: pt(c0.y0), w: pt(c0.x1 - c0.x0), h: pt(c0.y1 - c0.y0) });
    }
    return fields;
  }

  // Lesereihenfolge: Seite, dann Zeile (3 mm Spielraum), dann von links nach rechts
  function orderFields(list) {
    const key = (f) => (f.kind === 'lines' ? f.lines[0] : f.y);
    const tol = 3 * 72 / 25.4;
    return list.sort((a, b) => (a.page || 0) - (b.page || 0) || (Math.abs(key(a) - key(b)) > tol ? key(a) - key(b) : a.x - b.x));
  }
  const api = { darkMask, findFields, orderFields };
  root.Erkennung = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
