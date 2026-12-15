/* =========================================================
   GoodNotes-Export (.goodnotes)
   Inoffiziell, nachgebaut aus einer echten GoodNotes-Datei:
   ZIP mit Protobuf-Ereignissen, je Seite eine Notizdatei,
   jeder Strich als Apple-LZ4-Block mit einem tpl-Bild
   "vuA(v)A(S(uu))A(S(uuuu))vA(f)".
   Läuft im Browser (window.GoodNotes) und in Node (require).
   ========================================================= */
(function (root) {
  'use strict';

  // GoodNotes-Seite (US Letter) in GoodNotes-Einheiten: 612 pt * 11/6
  const PAGE = { w: 1122, h: 1452 };
  const GRID = 16 * 11 / 6;                 // Karo-Abstand des Vorlagenpapiers (16 pt)
  const MM = 25.4 / 132;                    // 1 Einheit in mm (132 Einheiten pro Zoll)

  const enc = new TextEncoder();
  const latin1 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return s; };
  const fromLatin1 = (s) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };
  const concat = (parts) => {
    let n = 0; for (const p of parts) n += p.length;
    const out = new Uint8Array(n); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };

  /* ---------- Protobuf ---------- */
  function varint(v) {
    let n = BigInt(v); const out = [];
    do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n);
    return Uint8Array.from(out);
  }
  const key = (field, wire) => varint((field << 3) | wire);
  const fVarint = (f, v) => concat([key(f, 0), varint(v)]);
  const fBytes = (f, b) => concat([key(f, 2), varint(b.length), b]);
  const fStr = (f, s) => fBytes(f, enc.encode(s));
  const fMsg = (f, parts) => fBytes(f, concat(parts));
  function fFloat(f, v) { const b = new Uint8Array(5); b.set(key(f, 5)); new DataView(b.buffer).setFloat32(1, v, true); return b; }
  const delimited = (msg) => concat([varint(msg.length), msg]);

  function readVarint(b, p) {
    let r = 0n, s = 0n, x;
    do { x = b[p++]; r |= BigInt(x & 0x7f) << s; s += 7n; } while (x & 0x80);
    return [r, p];
  }
  function splitDelimited(b) {
    const out = []; let p = 0;
    while (p < b.length) { const [l, q] = readVarint(b, p); out.push(b.subarray(q, q + Number(l))); p = q + Number(l); }
    return out;
  }
  // Felder einer Nachricht mit ihren Rohbytes, damit sie unverändert wieder geschrieben werden können
  function parse(b) {
    const out = []; let p = 0;
    while (p < b.length) {
      const start = p;
      const [k, p1] = readVarint(b, p);
      const field = Number(k >> 3n), wire = Number(k & 7n);
      let value, end;
      if (wire === 0) { end = readVarint(b, p1)[1]; value = b.subarray(p1, end); }
      else if (wire === 1) { end = p1 + 8; value = b.subarray(p1, end); }
      else if (wire === 5) { end = p1 + 4; value = b.subarray(p1, end); }
      else if (wire === 2) { const [l, q] = readVarint(b, p1); end = q + Number(l); value = b.subarray(q, end); }
      else throw new Error('Protobuf: Typ ' + wire);
      out.push({ field, wire, value, raw: b.subarray(start, end) });
      p = end;
    }
    return out;
  }
  // Ersetzt den Inhalt eines Unterfeldes entlang eines Pfades (nur Länge-präfixierte Felder)
  function replaceAt(msg, pathFields, newValue) {
    const fields = parse(msg);
    return concat(fields.map((f) => {
      if (f.field !== pathFields[0] || f.wire !== 2) return f.raw;
      const inner = pathFields.length === 1 ? newValue : replaceAt(f.value, pathFields.slice(1), newValue);
      return fBytes(f.field, inner);
    }));
  }

  // Felder einer Unternachricht (rec -> Feld kind) bearbeiten: fn(felder) gibt Rohbytes zurück
  function editInner(rec, kind, fn) {
    return concat(parse(rec).map((f) => (f.field === kind && f.wire === 2 ? fBytes(kind, concat(fn(parse(f.value)))) : f.raw)));
  }

  /* ---------- Kennungen ---------- */
  const rnd = (n) => { const a = new Uint8Array(n); (root.crypto || require('crypto').webcrypto).getRandomValues(a); return a; };
  function uuid() {
    const b = rnd(16);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  // Notiz-Kennung = Kennung des Seiteneintrags + 1 (so ist es in GoodNotes-Dateien)
  function entryAndNotes() {
    let e;
    do { e = uuid(); } while (/F$/.test(e));
    return [e, e.slice(0, -1) + (parseInt(e.slice(-1), 16) + 1).toString(16).toUpperCase()];
  }
  const rand32 = () => new DataView(rnd(4).buffer).getUint32(0);
  const UUID4 = /[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}/g;

  /* ---------- Apple LZ4 ---------- */
  // Ein LZ4-Block nur aus Literalen ist gültig und braucht keinen Kompressor
  function lz4Literal(data) {
    const n = data.length, head = [];
    head.push((Math.min(n, 15)) << 4);
    if (n >= 15) { let r = n - 15; while (r >= 255) { head.push(255); r -= 255; } head.push(r); }
    return concat([Uint8Array.from(head), data]);
  }
  function appleLz4(data) {
    const block = lz4Literal(data);
    const h = new Uint8Array(12); h.set(enc.encode('bv41'));
    const dv = new DataView(h.buffer); dv.setUint32(4, data.length, true); dv.setUint32(8, block.length, true);
    return concat([h, block, enc.encode('bv4$')]);
  }

  /* ---------- Strich als tpl-Bild ---------- */
  const SIG = 'vuA(v)A(S(uu))A(S(uuuu))vA(f)';
  // pts: [x0, y0, x1, y1, ...] in Seiteneinheiten. Glättung wie in der App: Mittelpunkte als Kurvenenden.
  function segments(pts) {
    const n = pts.length / 2, P = (i) => [pts[i * 2], pts[i * 2 + 1]];
    if (n === 1) { const [x, y] = P(0); return { start: [x, y], segs: [[x + 0.05, y, x + 0.1, y]] }; }
    if (n === 2) { const [a, b] = [P(0), P(1)]; return { start: a, segs: [[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, b[0], b[1]]] }; }
    const segs = []; let prev = P(0);
    for (let i = 1; i < n - 1; i++) {
      const c = P(i), d = P(i + 1), m = [(c[0] + d[0]) / 2, (c[1] + d[1]) / 2];
      segs.push([c[0], c[1], m[0], m[1]]); prev = m;
    }
    const e = P(n - 1);
    segs.push([(prev[0] + e[0]) / 2, (prev[1] + e[1]) / 2, e[0], e[1]]);
    return { start: P(0), segs };
  }
  function tplStroke(pts, width) {
    const { start, segs } = segments(pts);
    const nFlags = 1 + segs.length;
    const size = 2 + 4 + 4 + nFlags * 2 + 4 + 8 + 4 + segs.length * 16 + 2 + 4;
    const data = new DataView(new ArrayBuffer(size)); let p = 0;
    const u16 = (v) => { data.setUint16(p, v, true); p += 2; };
    const u32 = (v) => { data.setUint32(p, v, true); p += 4; };
    const f32 = (v) => { data.setFloat32(p, v, true); p += 4; };
    u16(2); f32(width);
    u32(nFlags); for (let i = 0; i < nFlags; i++) u16(i ? 1 : 0);
    u32(1); f32(start[0]); f32(start[1]);
    u32(segs.length); for (const s of segs) { f32(s[0]); f32(s[1]); f32(s[2]); f32(s[3]); }
    u16(1); u32(0);
    const sig = enc.encode(SIG + '\0');
    const total = 8 + sig.length + size;
    const head = new Uint8Array(8); head.set(enc.encode('tpl')); new DataView(head.buffer).setUint32(4, total, true);
    return concat([head, sig, new Uint8Array(data.buffer)]);
  }

  /* ---------- Notizdatei einer Seite ---------- */
  function notesFile(strokes, author, counter) {
    const out = [];
    for (const s of strokes) {
      if (!s.pts || s.pts.length < 2) continue;
      const id = uuid(), ver = rand32();
      const [r, g, b, a] = s.color;
      out.push(delimited(concat([
        fStr(1, id), fMsg(2, [fVarint(1, 1), fVarint(2, ver)]),
        fVarint(8, author), fVarint(9, counter.n++), fVarint(14, 5381), fVarint(16, 24),
      ])));
      const color = [];
      if (r) color.push(fFloat(1, r)); if (g) color.push(fFloat(2, g)); if (b) color.push(fFloat(3, b));
      color.push(fFloat(4, a));
      out.push(delimited(fMsg(7, [
        fStr(1, id), fBytes(2, appleLz4(tplStroke(s.pts, s.width))), fMsg(4, color),
        fBytes(6, new Uint8Array(0)), fMsg(7, [fMsg(1, [fVarint(1, 1), fVarint(2, rand32())])]),
        fBytes(9, new Uint8Array(0)), fMsg(15, [fVarint(1, 1), fVarint(2, ver)]),
        fBytes(20, new Uint8Array(0)), fVarint(21, 24),
      ])));
    }
    return concat(out);
  }

  /* ---------- ZIP (ohne Kompression) ---------- */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u) { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function zip(files) {
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const locals = [], centrals = []; let offset = 0;
    for (const [name, data] of files) {
      const nm = enc.encode(name), crc = crc32(data);
      const l = new DataView(new ArrayBuffer(30));
      l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); l.setUint16(8, 0, true);
      l.setUint16(10, time, true); l.setUint16(12, date, true); l.setUint32(14, crc, true);
      l.setUint32(18, data.length, true); l.setUint32(22, data.length, true); l.setUint16(26, nm.length, true);
      locals.push(new Uint8Array(l.buffer), nm, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
      c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nm.length, true);
      c.setUint32(42, offset, true);
      centrals.push(new Uint8Array(c.buffer), nm);
      offset += 30 + nm.length + data.length;
    }
    const cd = concat(centrals);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, cd.length, true); e.setUint32(16, offset, true);
    return concat([...locals, cd, new Uint8Array(e.buffer)]);
  }

  /* ---------- Dokument zusammensetzen ---------- */
  // tpl: { events, pdf, searchPdf } als Uint8Array (aus dem Ordner goodnotes/)
  // pages: [{ strokes: [{ pts: [x, y, ...], width, color: [r, g, b, a] }], paper?: Index in opts.papers }]
  // opts.papers: [{ pdf: Uint8Array (eine Seite), w, h (GoodNotes-Einheiten) }] statt des Karopapiers
  function build(tpl, pages, opts = {}) {
    if (!pages.length) pages = [{ strokes: [] }];
    // 1. alle zufälligen Kennungen der Vorlage neu vergeben, Seiteneintrag und Notizen gekoppelt
    let recs = splitDelimited(tpl.events);
    const kindOf = (r) => parse(r).find((x) => x.field !== 1).field;
    const innerOf = (r, k) => parse(parse(r).find((x) => x.field === k).value);
    const strOf = (fields, f) => latin1(fields.find((x) => x.field === f).value);
    const entryOld = strOf(innerOf(recs.find((r) => kindOf(r) === 54), 54), 2);
    const notesOld = strOf(innerOf(recs.find((r) => kindOf(r) === 102), 102), 1);
    const map = new Map();
    const [e0, n0] = entryAndNotes(); map.set(entryOld, e0); map.set(notesOld, n0);
    const remap = (u8) => fromLatin1(latin1(u8).replace(UUID4, (m) => { if (!map.has(m)) map.set(m, uuid()); return map.get(m); }));
    recs = recs.map(remap);

    const docRec = recs.find((r) => kindOf(r) === 30);
    const docInner = innerOf(docRec, 30);
    const author = readVarint(docInner.find((x) => x.field === 13).raw, 1)[0];
    const pageRec = recs.find((r) => kindOf(r) === 2);
    const entryRec = recs.find((r) => kindOf(r) === 54);
    const notesRec = recs.find((r) => kindOf(r) === 102);
    const pageId0 = strOf(parse(pageRec), 1);
    const orderField = innerOf(entryRec, 54).find((x) => x.field === 4);
    const orderKey0 = orderField ? strOf(parse(orderField.value), 1) : '';
    const attachId = strOf(innerOf(recs.find((r) => kindOf(r) === 6), 6), 1);

    // 2. Titel setzen (Dokument -> Feld 2 -> Feld 1)
    let doc = docRec;
    if (opts.title) doc = replaceAt(docRec, [30, 2, 1], enc.encode(opts.title));

    // 3. je Seite: Seite, Seiteneintrag, Notiz-Anmeldung
    const pageRecs = [], entryRecs = [], noteRecs = [], ids = [];
    const eventId = (r) => strOf(innerOf(r, kindOf(r)), 11);
    pages.forEach((pg, i) => {
      let pid = pageId0, eid = e0, nid = n0;
      if (i) { pid = uuid(); [eid, nid] = entryAndNotes(); }
      ids.push({ entry: eid, notes: nid });
      const swap = (u8) => {
        if (!i) return u8;
        let s = latin1(u8);
        s = s.split(pageId0).join(pid).split(e0).join(eid).split(n0).join(nid);
        s = s.split(eventId(u8)).join(uuid());   // jede Zeile braucht eine eigene Ereignis-Kennung
        // Reihenfolge der Seiten: gleiche Länge, letztes Zeichen hochzählen
        if (orderKey0) s = s.split(orderKey0).join(orderKey0.slice(0, -1) + String.fromCharCode(orderKey0.charCodeAt(orderKey0.length - 1) + i));
        return fromLatin1(s);
      };
      pageRecs.push(swap(pageRec)); entryRecs.push(swap(entryRec)); noteRecs.push(swap(notesRec));
    });
    let rest = recs.filter((r) => ![30, 2, 54, 102].includes(kindOf(r)));
    // eigenes Papier: je Blatt ein Anhang (Ereignis 6 + Status 105), Seiten verweisen darauf
    const papers = opts.papers && opts.papers.length ? opts.papers : null;
    const attachIds = [attachId];
    if (papers) {
      const att = rest.find((r) => kindOf(r) === 6);
      const status = rest.find((r) => kindOf(r) === 105 && latin1(r).includes(attachId));
      const attClones = [], statusClones = [];
      papers.forEach((p, j) => {
        const aid = j ? uuid() : attachId;
        if (j) attachIds.push(aid);
        const swap = (u8) => {
          let t = latin1(u8);
          if (j) t = t.split(attachId).join(aid).split(eventId(u8)).join(uuid());
          return fromLatin1(t);
        };
        attClones.push(editInner(swap(att), 6, (fs) => fs.map((f) => (f.field === 5 ? fVarint(5, p.pdf.length) : f.raw))));
        if (status) statusClones.push(swap(status));
      });
      // an derselben Stelle wie im Original einsetzen, damit die Reihenfolge der Ereignisse gleich bleibt
      rest = rest.flatMap((r) => (r === att ? attClones : r === status ? statusClones : [r]));
      // Seiten: Größe des Blatts, Karo- und Vorlagenangaben weg, Verweis auf den eigenen Anhang
      pageRecs.forEach((r, i) => {
        const j = Math.min(pages[i].paper || 0, papers.length - 1);
        let t = r;
        if (j) t = fromLatin1(latin1(t).split(attachId).join(attachIds[j]));
        pageRecs[i] = editInner(t, 2, (fs) => fs.filter((f) => ![7, 9, 12, 18].includes(f.field))
          .map((f) => (f.field === 8 ? fMsg(8, [fFloat(1, papers[j].w), fFloat(2, papers[j].h)]) : f.raw)));
      });
    }
    const first = rest.filter((r) => kindOf(r) === 6);
    const middle = rest.filter((r) => kindOf(r) !== 6 && kindOf(r) !== 10);
    const paging = rest.filter((r) => kindOf(r) === 10);
    const events = concat([doc, ...first, ...pageRecs, ...middle, ...entryRecs, ...paging, ...noteRecs].map(delimited));

    // 4. Dateien
    const counter = { n: 1000 };
    const files = [];
    files.push(['document.info.pb', new Uint8Array(0)]);
    const searchIdx = [], notesIdx = [];
    ids.forEach(({ entry, notes }, i) => {
      notesIdx.push(delimited(concat([fStr(1, notes), fStr(2, 'notes/' + notes)])));
      searchIdx.push(delimited(concat([fStr(1, notes), fStr(2, 'search/' + notes)])));
      files.push(['search/' + notes, fStr(5, entry)]);      // leere Handschrifterkennung
      files.push(['notes/' + notes, notesFile(pages[i].strokes, author, counter)]);
    });
    attachIds.forEach((aid) => {
      searchIdx.push(delimited(concat([fStr(1, aid), fStr(2, 'search/' + aid), fVarint(3, 1)])));
      files.push(['search/' + aid, tpl.searchPdf]);
    });
    files.push(['index.search.pb', concat(searchIdx)]);
    files.push(['index.notes.pb', concat(notesIdx)]);
    files.push(['index.events.pb', events]);
    if (opts.thumbnail) files.push(['thumbnail.jpg', opts.thumbnail]);
    files.push(['index.attachments.pb', concat(attachIds.map((aid) => delimited(concat([fStr(1, aid), fStr(2, 'attachments/' + aid)]))))]);
    attachIds.forEach((aid, j) => files.push(['attachments/' + aid, papers ? papers[j].pdf : tpl.pdf]));
    files.push(['schema.pb', Uint8Array.from([0x08, 0x18])]);
    return zip(files);
  }

  /* ---------- PDF mit einem JPEG als Seite ---------- */
  // w, h: Seitengröße in pt; jpeg: Uint8Array, pw x ph Pixel
  function jpegPdf(jpeg, pw, ph, w, h) {
    const parts = [], offs = [];
    let len = 0;
    const put = (x) => { const u = typeof x === 'string' ? fromLatin1(x) : x; parts.push(u); len += u.length; };
    const obj = (n, body, stream) => {
      offs[n] = len;
      put(`${n} 0 obj\n${body}\n`);
      if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
      put('endobj\n');
    };
    const content = fromLatin1(`q ${w.toFixed(3)} 0 0 ${h.toFixed(3)} 0 0 cm /Im0 Do Q`);
    put('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w.toFixed(3)} ${h.toFixed(3)}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
    obj(4, `<< /Type /XObject /Subtype /Image /Width ${pw} /Height ${ph} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
    obj(5, `<< /Length ${content.length} >>`, content);
    const xref = len;
    let x = 'xref\n0 6\n0000000000 65535 f \n';
    for (let n = 1; n <= 5; n++) x += String(offs[n]).padStart(10, '0') + ' 00000 n \n';
    put(x + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return concat(parts);
  }

  const api = { PAGE, GRID, MM, build, tplStroke, segments, zip, crc32, jpegPdf };
  root.GoodNotes = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
