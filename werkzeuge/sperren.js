#!/usr/bin/env node
/*
 * Verschlüsselt die App-Seite (quelle/index.html) mit einem Zugangscode und
 * schreibt index.html neu: eine Codeseite, die den Inhalt erst nach dem
 * richtigen Code entschlüsselt und anzeigt.
 *
 *   node werkzeuge/sperren.js <code>
 *
 * Der Code selbst landet nirgends in einer Datei. Verfahren: PBKDF2-SHA256
 * (250 000 Runden) leitet aus dem Code einen AES-256-GCM-Schlüssel ab.
 * Nach jeder Änderung an quelle/index.html neu ausführen.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const code = process.argv[2];
if (!code || code.length < 4) {
  console.error('Aufruf: node werkzeuge/sperren.js <code>   (mindestens 4 Zeichen)');
  process.exit(1);
}

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'quelle', 'index.html'), 'utf8');
const ITER = 250000;
const ziel = path.join(ROOT, 'index.html');

/* Gleicher Code wie bisher? Dann das alte Salz behalten. So bleibt der
   Schlüssel gleich und Geräte, die schon freigeschaltet sind, müssen den
   Code nach einem Update nicht noch einmal eingeben. */
function altesSalz() {
  try {
    const m = fs.readFileSync(ziel, 'utf8').match(/var BOX = (\{.*?\});/);
    if (!m) return null;
    const alt = JSON.parse(m[1]);
    if (alt.iter !== ITER) return null;
    const s = Buffer.from(alt.salt, 'base64');
    const k = crypto.pbkdf2Sync(code.normalize('NFC'), s, ITER, 32, 'sha256');
    const d = Buffer.from(alt.data, 'base64');
    const dc = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(alt.iv, 'base64'));
    dc.setAuthTag(d.subarray(d.length - 16));
    dc.update(d.subarray(0, d.length - 16)); dc.final();
    return s;
  } catch (e) { return null; }
}
const behalten = altesSalz();
const salt = behalten || crypto.randomBytes(16);
const iv = crypto.randomBytes(12);
const key = crypto.pbkdf2Sync(code.normalize('NFC'), salt, ITER, 32, 'sha256');
const c = crypto.createCipheriv('aes-256-gcm', key, iv);
const data = Buffer.concat([c.update(html, 'utf8'), c.final(), c.getAuthTag()]);

const box = JSON.stringify({
  v: 1, iter: ITER,
  salt: salt.toString('base64'),
  iv: iv.toString('base64'),
  data: data.toString('base64'),
  numeric: /^\d+$/.test(code),
});

const seite = `<!DOCTYPE html>
<html lang="de" data-theme="graphit">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f5f5f7">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Handschrift">
<meta name="robots" content="noindex, nofollow">
<title>Handschrift</title>
<script>
  (function () {
    try {
      var t = (JSON.parse(localStorage.getItem('hs-settings') || '{}').theme) || 'auto';
      if (['graphit', 'kreide', 'nacht'].indexOf(t) < 0) t = 'auto';
      if (t === 'auto') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'nacht' : 'graphit';
      document.documentElement.dataset.theme = t;
    } catch (e) {}
  })();
</script>
<style>
  @font-face { font-family: "Geist"; src: url("vendor/fonts/Geist-Variable.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }
  [data-theme="graphit"] { --bg: #f5f5f7; --card: #ffffff; --ink: #1d1d1f; --muted: #6e6e73; --hair: rgba(0,0,0,.14); --accent: #0a62d0; --accent-ink: #fff; --bad: #c4312b; --shadow: 0 1px 2px rgba(29,29,31,.06), 0 18px 50px rgba(29,29,31,.10); }
  [data-theme="kreide"]  { --bg: #eceef1; --card: #f8f9fb; --ink: #1b222b; --muted: #5f6b78; --hair: rgba(27,34,43,.16); --accent: #c2513a; --accent-ink: #fff; --bad: #b3261e; --shadow: 0 1px 2px rgba(27,34,43,.06), 0 18px 50px rgba(27,34,43,.10); }
  [data-theme="nacht"]   { --bg: #0b0d12; --card: #151821; --ink: #f2f3f6; --muted: #959cab; --hair: rgba(255,255,255,.14); --accent: #3ddc97; --accent-ink: #062014; --bad: #ff8a80; --shadow: 0 18px 50px rgba(0,0,0,.45); }
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body {
    min-height: 100dvh; display: grid; place-items: center; padding: 24px;
    background: var(--bg); color: var(--ink);
    font: 16px/1.45 "Geist", system-ui, -apple-system, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .gate { width: min(100%, 360px); padding: 28px 24px 24px; border-radius: 22px; background: var(--card); box-shadow: var(--shadow); }
  .gate[hidden] { display: none; }
  h1 { margin: 0 0 4px; font-size: 22px; font-weight: 650; letter-spacing: -0.03em; }
  p { margin: 0 0 22px; color: var(--muted); font-size: 15px; }
  label { display: block; margin-bottom: 8px; font-size: 14px; font-weight: 600; }
  input {
    width: 100%; height: 50px; padding: 0 14px; border-radius: 12px;
    border: 1px solid var(--hair); background: var(--bg); color: var(--ink);
    font: 600 22px/1 "Geist", system-ui, sans-serif; letter-spacing: .18em;
  }
  input:focus { outline: 2px solid var(--accent); outline-offset: 1px; border-color: transparent; }
  .err { min-height: 20px; margin: 8px 0 14px; color: var(--bad); font-size: 14px; }
  button {
    width: 100%; height: 48px; border: 0; border-radius: 999px; cursor: pointer;
    background: var(--accent); color: var(--accent-ink); font: 650 16px/1 "Geist", system-ui, sans-serif;
    transition: transform .15s cubic-bezier(.16,1,.3,1), opacity .15s;
  }
  button:active { transform: scale(.98); }
  button:disabled { opacity: .6; cursor: default; }
  .shake { animation: shake .35s cubic-bezier(.36,.07,.19,.97); }
  @keyframes shake { 20%, 60% { transform: translateX(-6px); } 40%, 80% { transform: translateX(6px); } }
  @media (prefers-reduced-motion: reduce) { .shake { animation: none; } button { transition: none; } }
</style>
</head>
<body>
<form class="gate" id="gate" hidden autocomplete="off">
  <h1>Handschrift</h1>
  <p>Diese Seite ist gesperrt.</p>
  <label for="code">Zugangscode</label>
  <input id="code" name="code" type="password" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" required>
  <div class="err" id="err" role="alert" aria-live="polite"></div>
  <button type="submit" id="go">Öffnen</button>
</form>
<script>
(function () {
  var BOX = ${box};
  var KEY = 'hs-zugang';
  var form = document.getElementById('gate');
  var input = document.getElementById('code');
  var err = document.getElementById('err');
  var go = document.getElementById('go');
  if (BOX.numeric) input.setAttribute('inputmode', 'numeric');

  function b64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function toB64(buf) { var u = new Uint8Array(buf), s = ''; for (var i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); }

  function oeffnen(key) {
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(BOX.iv) }, key, b64(BOX.data)).then(function (buf) {
      return new TextDecoder().decode(buf);
    });
  }
  function zeigen(html) {
    document.open();
    document.write(html);
    document.close();
  }
  function schluesselAusCode(code) {
    return crypto.subtle.importKey('raw', new TextEncoder().encode(code.normalize('NFC')), 'PBKDF2', false, ['deriveKey'])
      .then(function (base) {
        return crypto.subtle.deriveKey(
          { name: 'PBKDF2', hash: 'SHA-256', salt: b64(BOX.salt), iterations: BOX.iter },
          base, { name: 'AES-GCM', length: 256 }, true, ['decrypt']);
      });
  }
  function formular() {
    form.hidden = false;
    input.focus();
  }

  if (!window.crypto || !crypto.subtle) {
    form.hidden = false;
    err.textContent = 'Dieser Browser kann die Seite nicht entschlüsseln.';
    go.disabled = true;
    return;
  }

  /* Auf diesem Gerät schon freigeschaltet? Dann direkt öffnen. */
  var gemerkt = null;
  try { gemerkt = localStorage.getItem(KEY); } catch (e) {}
  if (gemerkt) {
    crypto.subtle.importKey('raw', b64(gemerkt), 'AES-GCM', false, ['decrypt'])
      .then(oeffnen).then(zeigen)
      .catch(function () { try { localStorage.removeItem(KEY); } catch (e) {} formular(); });
  } else {
    formular();
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var code = input.value.trim();
    if (!code) return;
    go.disabled = true; go.textContent = 'Prüfe …'; err.textContent = '';
    var key;
    schluesselAusCode(code).then(function (k) { key = k; return oeffnen(k); })
      .then(function (html) {
        return crypto.subtle.exportKey('raw', key).then(function (raw) {
          try { localStorage.setItem(KEY, toB64(raw)); } catch (e) {}
          zeigen(html);
        });
      })
      .catch(function () {
        go.disabled = false; go.textContent = 'Öffnen';
        err.textContent = 'Der Code stimmt nicht.';
        input.select();
        form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
      });
  });
})();
</script>
</body>
</html>
`;

fs.writeFileSync(ziel, seite);
console.log('index.html gesperrt (' + Math.round(seite.length / 1024) + ' KB). Klartext bleibt in quelle/index.html.');
console.log(behalten ? 'Gleicher Code wie bisher: freigeschaltete Geräte bleiben freigeschaltet.'
                     : 'Neuer Schlüssel: jedes Gerät fragt einmal nach dem Code.');
