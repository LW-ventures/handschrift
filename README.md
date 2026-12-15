# Handschrift

Web-App, die getippten Text in der eigenen Handschrift setzt.

- **Buchstaben:** Jedes Zeichen mehrmals in die Schreibfelder schreiben. Die Varianten bleiben nur im Browser gespeichert (IndexedDB), Sicherung als Datei möglich.
- **Text:** Text eingeben, Schriftgröße, Abstände, Stiftdicke, Neigung und Seite einstellen.
- **Blatt:** Arbeitsblatt als PDF oder Foto laden. Linien, Lücken (auch gepunktet) und leere Tabellenzellen werden als Schreibfelder erkannt, eigene Felder lassen sich aufziehen. Text pro Feld eintippen, er wird in der eigenen Schrift hineingesetzt.
- **Export:** PNG mit durchsichtigem Hintergrund oder als `.goodnotes`-Datei auf GoodNotes-Karopapier (radierbare Striche).

Ohne Framework und ohne Server: `index.html`, `app.css`, `app.js`, `blatt.js` und `goodnotes.js`.
Das GoodNotes-Format ist inoffiziell nachgebaut; die Vorlage dafür liegt in `goodnotes/`.

Schriften: Geist und Geist Mono (SIL Open Font License), Symbole: Phosphor Icons (MIT), PDF-Darstellung: pdf.js von Mozilla (Apache 2.0).
