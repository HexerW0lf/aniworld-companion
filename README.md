# AniWorld Companion ✦

Ein Handy-Tool für **aniworld.to**. Es liest deine **Watchlist**, deine **Abos** und deinen **Verlauf** aus.
Außerdem kannst du **nach Themen suchen** und bekommst **persönliche Vorschläge** zu dem, was du schon geguckt hast.

Das Tool läuft direkt im Browser auf AniWorld und nutzt dabei deinen normalen Login.
Ein Passwort wird nie eingegeben oder gespeichert.

![Vorschau](vorschau.png)

---

## Installation

### ⭐ Android-App (empfohlen)

Die App öffnet AniWorld mit allen Funktionen. Im Vergleich zum Browser kann sie mehr:
- Sie blockt Werbung **auch im Video-Player**, weil sie jede Anfrage selbst prüft.
- Sie stoppt Pop-ups und Weiterleitungen, auch Sprünge in den Play Store.
- Videos laufen im Vollbild und drehen sich automatisch ins Querformat.
- Sie meldet sich, wenn es ein Update gibt.

**So installierst du sie:**
1. Auf dem Handy diesen Link öffnen: **https://github.com/HexerW0lf/aniworld-companion/releases/latest/download/AniWorld-Companion.apk**
2. Die heruntergeladene Datei antippen. Beim ersten Mal fragt Android, ob dein Browser Apps installieren darf: **Einstellungen** → **Diese Quelle zulassen** → zurück → **Installieren**.
3. Kommt eine Warnung von Google Play Protect („Unbekannte App“), tippe auf **Mehr Details** → **Trotzdem installieren**. Die Warnung kommt, weil die App nicht aus dem Play Store stammt.
4. App öffnen, auf AniWorld einloggen und unten rechts auf **✦** tippen.

> Die App wird automatisch von GitHub gebaut (Ordner `android/`, Workflow unter `.github/workflows/android.yml`).
> Der Signaturschlüssel liegt öffentlich im Repo, damit jede neue Version die alte ersetzen kann.
> Installiere die APK deshalb nur über den Link oben, aus diesem Repo.

### Variante A: Firefox (startet automatisch)

1. **Firefox** aus dem Play Store installieren.
2. In Firefox: Menü **⋮** → **Erweiterungen** → **Violentmonkey** → **Hinzufügen**.
3. Diesen Link in Firefox öffnen und auf **Installieren** tippen:
   **https://raw.githubusercontent.com/HexerW0lf/aniworld-companion/main/aniworld-companion.user.js**
4. **aniworld.to** öffnen und einloggen. Unten rechts erscheint der lila **✦**-Button.

Updates kommen automatisch über Violentmonkey.

### Variante B: Samsung Internet / Chrome (Lesezeichen)

Hier startet das Tool nicht von selbst. Du tippst auf AniWorld einmal auf ein Lesezeichen.

1. Kopiere den kompletten Code aus [`lesezeichen.txt`](lesezeichen.txt). Er beginnt mit `javascript:`. Auf GitHub geht das mit dem Kopier-Knopf oben rechts in der Datei-Ansicht.
2. **Samsung Internet:** Öffne irgendeine Seite → **☆** (Lesezeichen hinzufügen). Dann unter Lesezeichen
   auf **Bearbeiten** tippen, den Namen auf `Companion` ändern und die **URL komplett durch den kopierten Code ersetzen**.
   Der Code enthält absichtlich keine Leerzeichen, weil Samsung Internet sonst „URLs dürfen keine Leerzeichen enthalten“ meldet.
3. Auf aniworld.to: **Lesezeichen** → **Companion** antippen.
   In **Chrome** gibst du stattdessen `Companion` in die Adressleiste ein und tippst den Lesezeichen-Vorschlag an.

> Falls nichts passiert, blockiert der Browser oder die Seite das Lesezeichen. Dann nimm Variante A.

---

## Funktionen

| Tab | Was er macht |
|---|---|
| **Sync** | Liest Watchlist, Abos und Verlauf. **Fortschritt scannen** zählt bei jeder Serie die abgehakten Folgen. |
| **Meine Liste** | Watchlist, Gesehen, Abonniert und Alle. Mit Filter, Sortierung und Fortschrittsbalken. |
| **Themen** | Suche nach Themen wie „Zeitreise Romantik“, „isekai rache“, „gemütlich“ oder „death game“. Es geht auf Deutsch oder Englisch. Gefundene Anime lassen sich direkt auf AniWorld öffnen. |
| **Vorschläge** | Erstellt ein Geschmacksprofil aus deinen gesehenen Anime und nutzt dazu Community-Empfehlungen. Gesehenes und optional deine Watchlist werden ausgeblendet. Bei jedem Vorschlag steht „Weil du X gesehen hast“. |

Tipps:
- Seiten, die du normal auf AniWorld öffnest, werden automatisch mitgelesen.
- Die Vorschläge brauchen beim ersten Mal 1–2 Minuten, weil AniList die Anfragen pro Minute begrenzt. Danach liegen die Daten im Cache.

## 🛡 Schutz vor Werbung & Weiterleitungen

Der Schutz ist eingebaut und standardmäßig an. Ein- und ausschalten kannst du ihn im Tab **Sync** unter **Schutz**.

- **Pop-ups auf fremde Seiten** werden blockiert.
- **Weiterleitungen**, egal ob per Klick oder automatisch, werden blockiert. Das gilt auch für Sprünge in den Play Store oder in andere Apps (`intent:`-Links).
  Unten erscheint dann kurz eine Meldung mit **„Trotzdem öffnen“**, falls du doch weiter willst.
- **Werbebanner** und **unsichtbare Klick-Fallen** über der Seite werden entfernt. Der Video-Player bleibt unangetastet.

**Grenzen:**
- Die Werbung *im Video-Player* (VOE, Vidoza usw.) läuft auf einer fremden Seite in einem eingebetteten Rahmen. Darauf hat kein Script Zugriff.
- In Samsung Internet wirkt der Schutz erst, nachdem du das Lesezeichen angetippt hast. Tippe es deshalb immer **zuerst** an.

Für Samsung Internet empfehle ich zusätzlich die eingebauten Schutzfunktionen (die genauen Menünamen können je nach Version leicht abweichen):
1. Menü **≡** → **Werbeblocker** (bzw. **Add-ons**) → z. B. **AdGuard** oder **Adblock Plus** installieren und aktivieren. Die blocken auch Werbung im Player.
2. Menü **≡** → **Einstellungen** → **Datenschutz und Sicherheit** → **Pop-ups blockieren** einschalten.
3. Dort auch **Unerwünschte Webseiten blockieren** einschalten. Das stoppt automatische Weiterleitungen.

In Firefox ist die Erweiterung **uBlock Origin** die beste Ergänzung.

## Datenschutz

- Alle Daten bleiben lokal in deinem Browser. „Alle Daten löschen“ im Sync-Tab entfernt sie.
- Für Themen und Vorschläge gehen nur **Anime-Titel** an die öffentliche [AniList-API](https://anilist.co).
  Account, Cookies und Verlauf verlassen dein Handy nicht.

## Probleme?

AniWorld hat am 01.12.2026 sein Layout geändert und ändert es ab und zu weiter.
Wenn etwas nicht mehr erkannt wird, öffne ein Issue und häng den Log aus dem Sync-Tab an.
