# Download Manager – Web-App

Ein Download-Manager als Web-App (Single Page, Vanilla JavaScript, keine Abhängigkeiten, kein Build-Schritt).

## Funktionen

- **Downloads per URL starten** – mit automatischer Kategorie-Erkennung (Bild, Video, Audio, Dokument, Archiv, Programm)
- **Gestückeltes Herunterladen** – bis zu 16 parallele Teile pro Download über HTTP-Range-Requests
- **Bis zu 5 gleichzeitige Downloads** (einstellbar)
- **Pause/Fortsetzen** – auch nach Seiten-Reload, da Teilstücke in IndexedDB liegen
- **Smarte Fehlerbehandlung** – automatische Wiederholungen pro Teilstück, Neustart, wenn ein Server keine Fortsetzung unterstützt
- **Fortschritt, Geschwindigkeit und ETA** pro Download und gesamt
- **Geschwindigkeitslimit** (KB/s, global)
- **Import/Export** von Download-Links (Textfeld, Datei, Zwischenablage)
- **Suchen, filtern und sortieren** nach Name, Größe und Datum
- **Speichern/Öffnen** fertiger Dateien sowie **SHA-256-Prüfsumme** pro Datei
- **Dunkles und helles Theme**
- **Benachrichtigungen** bei abgeschlossenen Downloads (optional)
- **Automatischer Proxy-Fallback** für URLs ohne `Access-Control-Allow-Origin`: direkter Zugriff → eigener Proxy → mitgelieferter Same-Origin-Proxy (`/proxy`) → öffentliche CORS-Proxies (in den Einstellungen abschaltbar)
- **Integrierter Proxy-Server** (`server.js`, null Abhängigkeiten) mit Range-Unterstützung für Pause/Fortsetzen und Multi-Part-Downloads

## Starten

```bash
cd download-manager-webapp
npm start          # = node server.js, Port via PORT=8080 änderbar
```

Danach http://localhost:8080 öffnen. Bei diesem Start löst der integrierte
Same-Origin-Proxy (`/proxy?url=…`) CORS-Probleme automatisch, ohne Dritte.

Alternativ reicht jeder statische Server (z. B. `python3 -m http.server 8080`);
dann greift automatisch der Fallback auf öffentliche CORS-Proxies.

> Hinweis: Die App benötigt einen HTTP-Server (kein `file://`), da sie ES-Module und IndexedDB verwendet.

## Technische Hinweise

- **CORS**: Browser dürfen nur Antworten von Servern lesen, die `Access-Control-Allow-Origin` senden (z. B. `raw.githubusercontent.com`). Für alle anderen URLs probiert die Engine automatisch der Reihe nach: eigener Proxy (Einstellungen) → direkter Zugriff → mitgelieferter Same-Origin-Proxy → öffentliche CORS-Proxies. Die gefundene Route wird pro Download gespeichert (auch für Pause/Fortsetzen). Öffentliche Proxies können in den Einstellungen deaktiviert werden.
- **Speicherung**: Laufende Downloads (Teilstücke), fertige Dateien, Verlauf und Einstellungen liegen in IndexedDB und überleben einen Reload.
- **Pausierte Downloads** werden beim Laden der Seite als pausiert markiert und können per „Alle starten“ fortgesetzt werden.

## Fehlerbehebung

**„Nicht erreichbar – alle X Wege fehlgeschlagen (…)“** – die Engine listet
jetzt in der Klammer, welcher Weg warum scheiterte (z. B. `corsproxy.io: GET
403 · direkt: Failed to fetch`). Daraus lässt sich ablesen:

- `direkt: Failed to fetch` ist normal (CORS) – die Proxy-Fallbacks sind entscheidend.
- Scheitern alle Proxies mit `403`/`429`: öffentlicher Proxy blockiert oder
  Rate-Limit erreicht – eigenen Proxy eintragen oder später erneut versuchen
  („▶ Start“ probiert alle Wege erneut).
- `Zeitüberschreitung`: der Weg hat zu lange nicht geantwortet (Standard: 15 s
  pro Sondierung, 120 s pro Teilstück) und wird übersprungen.
- URL offline/ungültig: alle Wege scheitern mit Netzwerkfehlern.

Empfehlung: App mit `npm start` starten – der mitgelieferte Same-Origin-Proxy
löst CORS lokal und zuverlässig, ohne öffentliche Mittmänner.

## Tests

Die Download-Engine wird mit Node und `fake-indexeddb` gegen einen lokalen
Testserver (Range-Support, gedrosselter Endpunkt, Server ohne Range-Support)
geprüft:

```bash
npm install
npm test
```

Geprüft werden: Multi-Part-Download, Single-Part-Download, Pause/Fortsetzen,
Persistenz über Engine-Neustart (simulierter Reload) und Neustart bei Servern
ohne Range-Unterstützung – jeweils mit SHA-256-Verifikation der assembled Datei.

## Struktur

```
server.js           – Entwicklungsserver mit integriertem CORS-Proxy (/proxy)
index.html          – Benutzeroberfläche
css/style.css       – Styling (dunkel/hell)
js/db.js            – IndexedDB-Zugriffsschicht
js/downloader.js    – Download-Engine (Range-Requests, Teile, Pause/Fortsetzen, Proxy-Fallback)
js/app.js           – UI-Logik
test/server.js      – Testserver (Range-Support, langsamer Endpunkt)
test/engine.mjs     – Engine-Tests mit SHA-256-Verifikation
```
