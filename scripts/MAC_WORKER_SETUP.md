# MacBook Max × Netcup Kopplung (LM Studio + Tailscale + Fäden-Weber)

Diese Anleitung verbindet deinen lokalen Mac (LM Studio + optional `mlx-whisper`) sicher über Tailscale mit deiner Nuggets-Instanz auf Netcup — ohne offene Ports ins Internet (`0.0.0.0` bleibt tabu).

## 1. Live-Zugriff von Netcup auf lokales LM Studio (Tailscale HTTPS)

1. Starte **LM Studio** auf dem Mac und lade **genau ein** Modell (z. B. `gemma-4-26b-a4b-it-qat-mlx` für schnelle Q&A oder `qwen/qwen3.8-27b` für tiefe Exegese; kein automatisches Wechseln zwischen zwei großen Modellen auf 36 GB RAM).
2. Exponiere `127.0.0.1:1234` strikt nur innerhalb deines eigenen Tailnets:
   ```bash
   tailscale serve --bg --https=8443 http://127.0.0.1:1234
   ```
3. Ergänze auf dem Netcup-Server in `.env` (niemals committen!):
   ```env
   LLM_PROVIDER=auto
   LLM_LOCAL_BASE_URL=https://<mac>.<tailnet>.ts.net:8443/v1
   # Optional: falls ein Bearer-Token in LM Studio gesetzt ist
   # LM_API_TOKEN=...
   # Fallback-Keys (greifen automatisch nach ~2 s Timeout, wenn der Mac schläft):
   ANTHROPIC_API_KEY=...
   # Optional zusätzlich:
   # GEMINI_API_KEY=...
   ```
4. Prüfe die Live-Verbindung unter `/admin` → **„ChatBrain LLM-Backends“**.

## 2. Lokaler „Fäden-Weber“-Worker (Pull-Prinzip via `launchd`)

1. Erzeuge einen zufälligen Shared Token (`openssl rand -hex 32`) und setze ihn als `WORKER_API_TOKEN` in der Netcup-`.env` (und starte `pm2 restart nuggets --update-env`).
2. Teste den Worker lokal auf dem Mac:
   ```bash
   # Trockenlauf gegen ein Roh-Protokoll:
   npx tsx scripts/faeden-weber.ts --raw=content/dossiers/01-paulus-und-schriftverstaendnis_raw.md --dry

   # Einmaliger Durchlauf (Warteschlange verdichten + neue Fäden weben):
   NUGGETS_BASE_URL=https://nuggets.jomaar.de \
   WORKER_API_TOKEN=<token> \
   npx tsx scripts/faeden-weber.ts --weave
   ```
3. Für automatischen Hintergrundbetrieb: `scripts/faeden-weber.plist.example` nach `~/Library/LaunchAgents/de.nuggets.faeden-weber.plist` kopieren, Pfade & `WORKER_API_TOKEN` eintragen und mit `launchctl load ~/Library/LaunchAgents/de.nuggets.faeden-weber.plist` aktivieren.

## 3. Optional: Lokales `mlx-whisper` für Audio-Memos

Für datenschutzfreundliche Transkription mit theologischem Fachvokabular auf Apple Silicon:
```bash
/opt/nuggets-python/venv/bin/pip install mlx-whisper
```
`POST /api/brain/transcribe` ruft dann automatisch `python/transcribe_audio.py` auf (alternativ über `WHISPER_API_URL` an einen lokalen Whisper-HTTP-Server im Tailnet). Im Browser funktioniert die direkte Live-Spracheingabe (Mikrofon-Button in `/brain`) jederzeit auch ohne `mlx-whisper`.
