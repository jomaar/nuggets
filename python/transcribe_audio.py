#!/usr/bin/env python3
"""
Local Apple-Silicon speech-to-text helper for Nuggets Voice-First ("Einfach
drauflosreden"), using `mlx_whisper` when installed.

Follows the project's python/ tool contract (see CLAUDE.md):
  - Exactly ONE JSON object on stdout
  - Diagnostics on stderr
  - Exit 0 even on handled errors (`{"ok": false, "error": "..."}`)

Usage:
  python3 python/transcribe_audio.py <audio-file-path> [model-repo]
"""
import json
import os
import sys

DEFAULT_MODEL = os.environ.get(
    "MLX_WHISPER_MODEL",
    "mlx-community/whisper-large-v3-turbo",
)

# Domain-specific vocabulary hint so theological and Greek-transliterated terms
# transcribe accurately on the first pass.
INITIAL_PROMPT = (
    "Paulus, Korinther, Thessalonicher, Galater, Römerbrief, Philemon, "
    "Parusie, Hermeneutik, Verbalinspiration, Exegese, Septuaginta, "
    "N. T. Wright, dikaiosyne theou, theopneustos, koinonia, hilasmos, "
    "paidagogos, Neue Schöpfung, Rechtfertigung, Bibelversmechanik."
)


def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Kein Audio-Dateipfad angegeben."}))
        return

    audio_path = sys.argv[1]
    model = sys.argv[2] if len(sys.argv) >= 3 and sys.argv[2].strip() else DEFAULT_MODEL

    if not os.path.isfile(audio_path):
        print(json.dumps({"ok": False, "error": "Audiodatei nicht gefunden."}))
        return

    try:
        import mlx_whisper  # type: ignore
    except ImportError:
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": (
                        "Lokales mlx-whisper ist auf diesem Host nicht installiert. "
                        "Nutze im Browser die direkte Live-Spracheingabe oder konfiguriere WHISPER_API_URL."
                    ),
                }
            )
        )
        return

    try:
        result = mlx_whisper.transcribe(
            audio_path,
            path_or_hf_repo=model,
            language="de",
            initial_prompt=INITIAL_PROMPT,
        )
        text = (result.get("text") or "").strip()
        if not text:
            print(json.dumps({"ok": False, "error": "Keine Sprache in der Aufnahme erkannt."}))
            return
        print(json.dumps({"ok": True, "text": text, "engine": f"mlx-whisper ({model})"}))
    except Exception as exc:  # pragma: no cover - runtime safety net
        print(f"[transcribe_audio] error: {exc}", file=sys.stderr)
        print(json.dumps({"ok": False, "error": f"Transkription fehlgeschlagen: {exc}"}))


if __name__ == "__main__":
    main()
