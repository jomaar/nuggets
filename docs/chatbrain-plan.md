# ChatBrain × Nuggets — Master-Umsetzungsplan (`feat/chatbrain-dossier`)

> **Ziel:** Nuggets wird schrittweise zu einem lebendigen, reibungsarmen **Studien- & Chat-Brain** ausgebaut. Alle Stärken von Nuggets (Tiptap, 12er-Markierungssystem + Denkspuren, W3C-Text-Quote-Anker `?bm=`, Bibel-Versmarker, Mermaid-Lightbox, Themes Weiß/Sepia/Dunkel, Concept-Graph + Denkanstöße, Spinnennetz-Embeddings `KnowledgeUnit` + Peek-Tabs) bleiben unangetastet.

## Verbindliche Rahmenbedingungen & Invarianten

1. **Branch & Sicherheit:**
   - Entwicklung ausschließlich auf Branch `feat/chatbrain-dossier` (lokale Dev-DB, niemals Prod anfassen, kein `git push` ohne ausdrücklichen Auftrag).
   - **Secrets-Grenze:** `.env`, `DEV_TIPS.md`, API-Keys, Passwörter oder reale Server-/Tailscale-Adressen niemals lesen, ausgeben oder committen (Repo ist öffentlich).
2. **Nuggets-Architektur-Invarianten (siehe `CLAUDE.md`):**
   - `contentHtml` bleibt kanonisch; **Annotationen, Overlays, Tooltips und Inline-Verlinkungen mutieren `contentHtml` niemals**, damit alle W3C-Text-Quote-Anker (`Bookmark`, `Annotation`, `?bm=`) und Markierungs-Indizes (`MARK_SELECTOR`) 100 % stabil bleiben.
   - Alle neuen Farben ausschließlich über CSS-Variablen in `app/globals.css` — mit Werten für alle drei Themes (`Weiß`, `Sepia`, `Dunkel`) innerhalb `@media screen`.
   - Kein Raw SQL — ausschließlich Prisma.
   - Code und Code-Kommentare auf Englisch; UI-Texte auf Deutsch.
   - Lesen bleibt öffentlich, Schreiben + kostenpflichtige/private KI-Endpunkte bleiben owner-gegated (`lib/auth.ts`).

---

## Starter-Material (im Branch bereitgelegt)

- `content/dossiers/01-paulus-und-schriftverstaendnis.md` — Konsolidiertes Bibelstudien-Dossier mit YAML-Frontmatter (`id`, `title`, `date`, `corpus_scope`, `tags`, `personal_anchors`), 5 Modulen, polytonischen Griechisch-Blockquotes (`*wörtlich:*` / `*sinngemäß:*`), Vergleichstabellen, Mermaid-Diagramm und Griechisch-Glossar-Tabelle.
- `content/dossiers/01-paulus-und-schriftverstaendnis_raw.md` — Zugehöriges Roh-Gesprächsprotokoll (Referenz für spätere Stufe-4-Konsolidierung via lokalem LLM).

---

## Festgelegte Reihenfolge (Option B zuerst)

### Phase A (entspricht Stufe 2) — Dossier-Studienmodus & Abschnitt-KI-Dialog ★ START HIER

1. **YAML-Frontmatter-Import (erweitert `app/add` & `lib/content.ts`):**
   - Beim Laden oder Einfügen von Markdown-Dateien mit YAML-Frontmatter (`id`, `title`, `date`, `corpus_scope`, `tags`, `personal_anchors`):
     - Metadaten sauber vom Body trennen (Body ohne rohen YAML-Block in `contentHtml`).
     - `title` und `tags` automatisch befüllen; `corpus_scope` und `personal_anchors` strukturiert am Nugget speichern (entweder als neues optionales JSON-Feld `dossierMeta` im Prisma-Schema oder als eigenes Feld — Schema-Migration lokal via `npx prisma migrate dev`).
     - Optionaler Ein-Klick-Import-Seed/Script, um `content/dossiers/01-paulus-und-schriftverstaendnis.md` direkt in die lokale Dev-DB zu importieren und durchzutesten.
2. **Automatische Kapitel-Navigation (TOC mit H2/H3 + Scroll-Spy) in der Einzelansicht (`app/nugget/[id]`):**
   - Erkennt H2/H3-Überschriften im gerenderten Dokument (nur angezeigt, wenn mindestens 2–3 Überschriften existieren, damit kurze Nuggets schlank bleiben).
   - **Desktop / breites iPad:** ruhige, einklappbare Sidebar links/rechts mit Scroll-Spy + Anzeige der `personal_anchors` und `corpus_scope`.
   - **iPhone / schmale Screens:** kompakter TOC-Drawer über die bestehende Toolbar (ohne die 10-Icon-Grenze auf 375 px zu sprengen!).
3. **Bibelzitat- & Griechisch-Typografie:**
   - Blockquotes mit griechischem Text + `*wörtlich:*` + `*sinngemäß:*` optisch sauber und ruhig hervorheben (klare, gut lesbare Typografie für polytonisches Griechisch in allen 3 Reading-Themes).
   - Prüfung aller bestehenden Renderings am Paulus-Dossier: Tabellen, Mermaid-Diagramm + Pan/Zoom-Lightbox, Griechisch-Diakritika, Dark/Sepia/Weiß.
4. **Interaktive Vergleichstabellen:**
   - Tabellen in der Leseansicht (z. B. *Luther vs. N. T. Wright*, *6 Deutungsmodelle des Todes Jesu*, *Chronologie*) erhalten optional eine kompakte Such-/Filterzeile sowie auf schmalen Displays eine sauber lesbare Ansicht (ohne horizontales Layout-Sprengen).
5. **Griechisch-Glossar-Tooltips (nicht-destruktives Lese-Overlay):**
   - Extrahiert Glossar-Einträge automatisch aus Glossar-Tabellen im Dossier (z. B. `Modul 5: Griechisch-Glossar`) und ergänzt sie perspektivisch aus `ConceptLabel` (`language: "el" | "he"`).
   - Macht griechische Schlüsselbegriffe im Fließtext hover-/antippbar (zeigt Griechisch, Transliteration, Bedeutung, Kontext/Beleg) — **ohne `contentHtml` zu verändern** (DOM-Overlay / Popover-Layer).
6. **Kontextbezogener KI-Assistent pro Abschnitt („Nachfragen zu diesem Abschnitt“):**
   - Neuer Endpunkt `POST /api/ask` (owner-only), gebaut auf einer neuen **provider-unabhängigen LLM-Schicht (`lib/llm.ts`)** (siehe LLM-Architektur unten).
   - Dezenter Button pro H2/H3-Abschnitt öffnet ein schlankes Seitenpanel/Sheet:
     - Sendet den aktuellen Abschnitt-Kontext + Dossier-Titel + Nutzerfrage an das konfigurierte LLM (System-Prompt: sachlich, historisch-philologisch, Übersetzungspflicht für Griechisch).
     - Gute KI-Antworten lassen sich mit **1 Klick als Kommentar (`Annotation`)** an diesen Abschnitt anheften (nutzt das bestehende W3C-Anker-System!).

---

### Phase B (entspricht Stufe 1) — Sofortiger Wissenszugang & automatische Vernetzung

1. **Hybride Schnellsuche (`Cmd+K` / Such-Modal):**
   - Kombiniert die bereits vorhandenen `KnowledgeUnit`-Embeddings (`lib/nearbyIndex.ts` + `lib/embeddings.ts`) mit Volltext-, Konzept-, Tag-, `personal_anchors`- und Bibelstellen-Suche.
   - Treffer zeigen Typ (Absatz-Gedanke, Markierung, Kommentar, Konzept, Anker), Kontext und springen per `?bm=` direkt an die exakte Textstelle (oder öffnen im Peek-Tab).
2. **Automatische Inline-Lese-Overlays (nicht-destruktiv):**
   - **Bibelstellen-Verlinkung:** Erkennt Stellenangaben (`1 Thess 5,27`, `Röm 3,25`, `Gal 3,24–25`) im Fließtext und verlinkt sie direkt in die eigenen Bibel-Nuggets (an den exakten `sup[data-verse]`-Vers) bzw. zeigt eine Vorschau im Peek-Tab.
   - **Dezente Konzept-Links:** Erste Erwähnung existierender Konzepte im Text optional klickbar (zeigt Kanten-Lesart + verwandte Nuggets direkt im Peek-Panel).
   - **Globales Glossar:** Vereinigt Dossier-Glossare + `ConceptLabel` (`el`/`he`) über alle Nuggets hinweg.

---

### Phase C (entspricht Stufe 3 + 4) — Voice-First „Frag dein Brain“ & MacBook Max (LM Studio + Tailscale)

#### LLM-Architektur (`lib/llm.ts`) — abgestimmt auf den Bestand des Nutzers
- **Lokales LLM auf MacBook Max (36 GB Unified Memory) über LM Studio:**
  - OpenAI-kompatible API (`base_url`, standardmäßig `http://127.0.0.1:1234/v1` lokal bzw. verschlüsselt über Tailscale HTTPS `https://<mac>.<tailnet>.ts.net:<port>/v1`, optional mit `LM_API_TOKEN`).
  - Installierte Modelle in LM Studio:
    - **`qwen/qwen3.8-27b`** (4-bit, 16.1 GB — Vision, Tool-Use, Reasoning → stark für tiefgehende Exegese, Synthese & Fäden-Zusammenführung)
    - **`gemma-4-26b-a4b-it-qat-mlx`** (4-bit, 15.6 GB — MoE, sehr schnell → ideal für interaktive Q&A und schnelle Extraktion; `json_schema_modus = "prompt"` bevorzugen, wie in `jafinorg` bewährt)
    - **`qwen3.6-35b-a3b-optiq`** (4-bit, 24.7 GB — schnelles MoE)
  - **Wichtige Praxisregel (aus `jafinorg` übernommen):** Kein automatisches Umschalten zwischen zwei großen lokalen Modellen auf 36 GB RAM (verhindert 16-GB-Model-Thrashing). Ein aktives lokales Modell pro Betrieb + sauberer Fallback auf Cloud bei Nichterreichbarkeit (z. B. Mac zugeklappt).
- **Cloud-Fallback (konfigurierbar über `.env` / Admin-Settings):**
  - **Anthropic Claude** (wie bisher in Nuggets, `ANTHROPIC_API_KEY`)
  - **Google Gemini** (`GEMINI_API_KEY`, z. B. `gemini-2.5-flash` / `gemini-2.5-pro`)
  - *Kein OpenAI erforderlich.*
- **Tailscale-Kopplung Netcup ↔ MacBook Max:**
  - Bewährtes Muster aus `jafinorg`/`famfind`: Tailscale ist auf Mac, Netcup und iPhone bereits aktiv.
  - Live-Zugriff: `tailscale serve` auf dem Mac exponiert LM Studio (`127.0.0.1:1234`) strikt nur im eigenen Tailnet per HTTPS (niemals `0.0.0.0`).
  - Offline-Resilienz: Kurzer Health-/Connect-Timeout beim lokalen Endpunkt → automatischer Fallback auf Claude oder Gemini (oder Queue für den Mac-Worker).

#### Interaktives Voice-First Brain & lokaler „Fäden-Weber“-Worker
1. **Globales „Frag dein Brain“-Gespräch (RAG über das gesamte Corpus):**
   - Kombiniert `KnowledgeUnit`-Embeddings (Absätze, Markierungen, Kommentare) + `Concept`/`NuggetConcept.note` + `Insight`s.
   - Antworten enthalten klickbare Quellen-Chips direkt an die exakten Textstellen (`?bm=`) + 1-Klick-Speichern als Annotation, Nugget oder Konzept-Kante.
2. **Voice-First-Eingabe („Einfach drauflosreden“):**
   - Im Browser/iPhone direkte Spracheingabe / Audio-Memo-Aufnahme (auf Mac zusätzlich lokales `mlx-whisper` für datenschutzfreundliche Transkription mit theologischen Fachbegriffen).
3. **Lokaler Mac-„Fäden-Weber“-Worker (Pull-Prinzip via `launchd`):**
   - Holt neue Roh-Transkripte (wie `*_raw.md`), Sprach-Memos und geänderte Nuggets über Tailscale/Owner-API vom Server.
   - Rödelt kostenlos lokal mit LM Studio (`qwen/qwen3.8-27b` / `gemma-4-26b-a4b-it-qat-mlx`) darüber:
     - Verdichtet Roh-Chats und Sprach-Monologe zu strukturierten Dossiers/Nuggets.
     - Findet neue Querverweise, Spannungen, fehlende Brücken und Themen-Synthesen über den gesamten Wissensbestand.
     - Legt konkrete Vorschläge in einer **„Fäden-Inbox“** zum 1-Klick-Übernehmen ab.
