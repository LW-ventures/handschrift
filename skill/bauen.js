// Baut das Skill-ZIP: node skill/bauen.js <zeichensatz.json> <ziel.zip> [einstellungen.json]
const fs = require('fs'), path = require('path');
const GN = require('../goodnotes.js');
const Skillpaket = require('../skillpaket.js');
const [setFile, zipFile, settingsFile] = process.argv.slice(2);
if (!setFile || !zipFile) { console.error('Aufruf: node skill/bauen.js <zeichensatz.json> <ziel.zip> [einstellungen.json]'); process.exit(1); }
const root = path.join(__dirname, '..');
const d = JSON.parse(fs.readFileSync(setFile, 'utf8'));
const settings = settingsFile ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
const files = {};
for (const [to, from] of Object.entries(Skillpaket.SOURCES)) files[to] = new Uint8Array(fs.readFileSync(path.join(root, from)));
const zip = Skillpaket.buildSkillZip(GN, files, d.glyphs, settings, d.pairs);
fs.writeFileSync(zipFile, zip);
console.log(`${zipFile}: ${(zip.length / 1024).toFixed(0)} KB, ${Object.keys(d.glyphs).length} Zeichen`);
