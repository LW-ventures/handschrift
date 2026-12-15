---
name: handschrift
description: Schreibt Text in der echten Handschrift des Nutzers und liefert eine GoodNotes-Datei (.goodnotes) und PNG-Bilder. Nutzen, wenn der Nutzer etwas "in meiner Handschrift", "handschriftlich", "als GoodNotes-Datei" oder "für GoodNotes" haben will, wenn er ein Arbeitsblatt (PDF oder Foto) ausgefüllt zurückhaben möchte, oder wenn er eine Aufgabe gelöst und handschriftlich aufgeschrieben haben will.
---

# Handschrift

Der Nutzer hat seine Handschrift Zeichen für Zeichen erfasst (Web-App „Handschrift“, lw-ventures.github.io/handschrift). Dieser Skill setzt beliebigen Text mit diesen echten Strichen und erzeugt:

- eine **GoodNotes-Datei** (`.goodnotes`), die der Nutzer auf dem iPad in GoodNotes öffnet. Die Schrift ist dort echte, radierbare Stifttinte.
- **PNG-Bilder** jeder Seite. Sie dienen dir zur Kontrolle und dem Nutzer als Bild.

Alles läuft mit `node` und den Dateien in diesem Skill, ohne Internet und ohne Pakete.

## Ablauf

1. Prüfe einmal `node --version` (Node 18 oder neuer). Kopiere den Skill-Ordner nicht, sondern rufe das Skript direkt auf: `node <skill-ordner>/scripts/handschrift.js …`
2. Hat der Nutzer eine Datei `handschrift-zeichensatz-*.json` angehängt, ist das seine neueste Schrift. Hänge dann an jeden Aufruf `--zeichensatz <pfad>` an. Sonst gilt `assets/zeichensatz.json`.
3. Bei Unsicherheit, welche Zeichen es gibt: `node scripts/handschrift.js info`.
4. Erzeuge die Dateien (siehe unten). Ausgabeordner ist `/mnt/user-data/outputs`.
5. **Sieh dir die PNG-Datei(en) an**, bevor du antwortest. Prüfe, ob alles lesbar ist, auf den Linien sitzt und nichts überläuft. Korrigiere sonst den Auftrag und setze neu.
6. Gib dem Nutzer die `.goodnotes`-Datei, bei Bedarf auch die PNGs. Erkläre kurz: auf dem iPad antippen, dann „Teilen“ → GoodNotes. Falls GoodNotes nicht angeboten wird: „In Dateien sichern“ und die Datei in der Dateien-App antippen.

## Text auf Papier

Auftrag als JSON-Datei schreiben, dann `node scripts/handschrift.js setzen auftrag.json`:

```json
{
  "titel": "Mathe Aufgabe 3",
  "papier": "karo",
  "text": "Aufgabe 3\nGegeben: a = 4 cm, b = 3 cm\nc = 5 cm"
}
```

- `papier`: `karo` (GoodNotes-Karopapier, Standard und am sichersten), `liniert` (A4 mit Linien) oder `blanko` (A4 leer).
- Zeilenumbrüche mit `\n`, leere Zeile mit `\n\n`. Lange Zeilen brechen automatisch um, lange Texte gehen auf weitere Seiten.
- Schreib so, wie ein Schüler es von Hand täte: knapp, klare Schritte, keine Markdown-Zeichen (`**`, `#`, `|`). Für Rechnungen eine Zeile je Schritt.

## Arbeitsblatt ausfüllen

1. Schreibstellen finden: `node scripts/handschrift.js erkennen <blatt.pdf oder foto.jpg>`. Angehängte Dateien liegen meist in `/mnt/user-data/uploads/`.
   - Ergebnis: `<name> - felder.json` und ein Übersichtsbild `<name> - felder.png`. Darauf sind die Felder blau mit Nummer markiert, Schreiblinien orange, am Rand steht ein roter Maßstab in pt.
   - Gefunden werden Linien und Lücken (auch gepunktet), mehrere Schreiblinien untereinander (ein Feld), leere Tabellenzellen und Kästen. Zellen mit vorgedrucktem Text und kleine Ankreuzkästchen werden ausgelassen.
2. Sieh dir das Übersichtsbild und das Blatt selbst an und lies die Aufgaben. Ordne jedem Feld seine Antwort zu.
3. Auftrag schreiben: `blatt` = Pfad zur Originaldatei, `felder` = die Liste aus `felder.json`, bei jedem Feld `text` ausgefüllt. Felder ohne Text bleiben leer.

```json
{
  "titel": "Arbeitsblatt Wasserkreislauf",
  "blatt": "/mnt/user-data/uploads/blatt.pdf",
  "felder": [
    { "nr": 1, "seite": 1, "art": "linien", "x": 92, "y": 78, "b": 208, "h": 27, "linien": [102], "text": "Theo" },
    { "nr": 8, "seite": 1, "art": "kasten", "x": 199, "y": 465, "b": 163, "h": 23, "text": "Eiswürfel" }
  ]
}
```

4. `node scripts/handschrift.js setzen auftrag.json`, dann die PNGs prüfen.

Felder selbst anlegen oder korrigieren (etwa wenn die Erkennung bei einem schiefen Foto etwas übersieht): Alle Maße sind in pt, gemessen von oben links (A4 = 595 × 842 pt). Den Maßstab im Übersichtsbild nutzen.
- `kasten`: `x`, `y`, `b` (Breite), `h` (Höhe). Der Text wird darin umgebrochen und bei Bedarf kleiner.
- `linien`: zusätzlich `linien` = y-Werte der Grundlinien. Der Text sitzt auf diesen Linien.
- Optional `groesse`: Faktor für die Schriftgröße in diesem Feld (z. B. `0.8`).
- `HINWEIS: Feld n läuft über` bedeutet: Text kürzen, `groesse` verringern oder das Feld größer machen.

## Stil anpassen

Optional `"stil": { … }` im Auftrag. Die Werte überschreiben die gespeicherten Einstellungen des Nutzers. Nur ändern, wenn der Nutzer es wünscht oder die Kontrolle es nötig macht:

| Schlüssel | Bedeutung |
|---|---|
| `penMm` | Stiftdicke in mm (fein 0.3, mittel 0.5, dick 0.9) |
| `color` | Tintenfarbe als Hex, z. B. `#1b1d22` schwarz, `#22379c` blau |
| `size` | x-Höhe relativ zum Zeilenabstand bei Papier (0.36 = 36 %) |
| `sheetXh` | x-Höhe in mm auf Arbeitsblättern (Standard 2.2) |
| `gnBoxes`, `gnFirst`, `gnLeft`, `gnRight` | Karopapier: Zeilenabstand, erste Zeile, Ränder in Kästchen |
| `lineMm` | Zeilenabstand in mm bei `liniert` und `blanko` |
| `letterSpace`, `wordSpace` | Abstände in x-Höhen |
| `slant` | Neigung in Grad |
| `jitter` | Unregelmäßigkeit 0 bis 1 |
| `seed` | andere Zahl = andere Variante derselben Schrift |

## Grenzen

- Es gibt nur die erfassten Zeichen. Fehlende Zeichen lässt das Skript als Lücke aus und meldet sie mit `ACHTUNG`. Dann umformulieren: `·` als `*`, `×` als `x` oder `*`, `÷` als `:`, `²` als „hoch 2“ (oder `^2`, falls `^` erfasst ist), `→` als `->` oder `=>`, `≈` als `~`. Bleiben Zeichen fehlend, sag dem Nutzer, welche er in der Web-App noch erfassen sollte.
- Formeln setzt der Skill als einfache Textzeile, ohne echten Bruchstrich und ohne Hochstellung.
- Gesetzt wird mit gespeicherten Varianten, nicht frei erfunden: Die Schrift wirkt echt, wiederholt sich aber bei langen Texten.
- Das GoodNotes-Format ist inoffiziell nachgebaut. Lässt sich eine Datei nicht öffnen, die PNGs anbieten (in GoodNotes als Bild einfügbar) und den Nutzer darum bitten, die Fehlermeldung zu nennen.

## Neue Schrift

Der Zeichensatz steckt in `assets/zeichensatz.json`. Will der Nutzer seine Schrift ändern, gibt es zwei Wege:
- Er hängt seine neue Sicherung (`handschrift-zeichensatz-*.json`, in der Web-App unter „Zeichensatz sichern“) an den Chat. Dann nutzt du sie mit `--zeichensatz`.
- Oder er lädt in der Web-App mit „Als Claude-Skill“ eine neue Skill-Datei herunter und ersetzt damit diesen Skill in den Claude-Einstellungen.
