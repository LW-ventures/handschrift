# Handschrift

Web-App, die getippten Text in der eigenen Handschrift setzt.

- **Buchstaben:** Jedes Zeichen mehrmals in die Schreibfelder schreiben. Die Varianten bleiben nur im Browser gespeichert (IndexedDB), Sicherung als Datei möglich.
- **Text:** Text eingeben, Schriftgröße, Abstände, Stiftdicke, Neigung und Seite einstellen.
- **Export:** PNG mit durchsichtigem Hintergrund oder als `.goodnotes`-Datei auf GoodNotes-Karopapier (radierbare Striche).

Ohne Framework und ohne Server: `index.html`, `app.css`, `app.js` und `goodnotes.js`.
Das GoodNotes-Format ist inoffiziell nachgebaut; die Vorlage dafür liegt in `goodnotes/`.

Schriften: Geist und Geist Mono (SIL Open Font License), Symbole: Phosphor Icons (MIT).
