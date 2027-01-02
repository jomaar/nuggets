/**
 * Structured content & route-context definitions for the interactive
 * "Wissensnetz-Kompass" (`components/KnowledgeCompass.tsx`).
 *
 * Designed for high scan-speed (zero walls of text): every view gets 3–4
 * sharp action cards with optional live DOM spotlight selectors so the user
 * can highlight the exact control on their current screen with one tap.
 */

export type CompassRouteKey =
  | 'nugget'
  | 'edit'
  | 'add'
  | 'brain'
  | 'graph'
  | 'concepts'
  | 'all'
  | 'denkspuren'
  | 'home'
  | 'tools'
  | 'admin'
  | 'bible'
  | 'search'

export interface CompassActionCard {
  id: string
  badge: string
  title: string
  summary: string
  /** Concrete 1-line gesture or trigger hint (e.g. "Text markieren → 🟡"). */
  how: string
  /** Optional CSS selector on the current page to spotlight live when tapped. */
  spotlightSelector?: string
  /** Short hint shown in the floating banner during spotlight. */
  spotlightHint?: string
  /** Optional in-app navigation target or special action. */
  action?: {
    label: string
    href?: string
    trigger?: 'quick-search'
  }
}

export interface CompassRouteGuide {
  key: CompassRouteKey
  label: string
  headline: string
  tagline: string
  cards: CompassActionCard[]
}

export interface CycleStage {
  id: 'capture' | 'structure' | 'study' | 'connect' | 'think'
  step: number
  title: string
  short: string
  when: string
  creates: string[]
  tips: string[]
  tryHref?: string
  tryLabel?: string
  tryAction?: 'quick-search'
}

export interface PlaybookOptionalSection {
  title: string
  intro: string
  steps: string[]
  note?: string
  copyTemplates?: { label: string; path: string }[]
}

export interface PlaybookWorkflow {
  id: string
  badge: string
  title: string
  goal: string
  steps: { label: string; detail: string; href?: string; trigger?: 'quick-search' }[]
  optionalSection?: PlaybookOptionalSection
}

/** Map any Next.js pathname to its contextual guide key. */
export function resolveCompassRoute(pathname: string): CompassRouteKey {
  if (pathname.startsWith('/nugget/')) return 'nugget'
  if (pathname.startsWith('/edit/')) return 'edit'
  if (pathname.startsWith('/add')) return 'add'
  if (pathname.startsWith('/brain')) return 'brain'
  if (pathname.startsWith('/graph')) return 'graph'
  if (pathname.startsWith('/concepts')) return 'concepts'
  if (pathname.startsWith('/denkspuren')) return 'denkspuren'
  if (pathname.startsWith('/all')) return 'all'
  if (pathname.startsWith('/tools')) return 'tools'
  if (pathname.startsWith('/admin')) return 'admin'
  if (pathname.startsWith('/bible')) return 'bible'
  if (pathname.startsWith('/search')) return 'search'
  return 'home'
}

export const ROUTE_GUIDES: Record<CompassRouteKey, CompassRouteGuide> = {
  nugget: {
    key: 'nugget',
    label: 'Lese- & Studienansicht',
    headline: 'Hier arbeitest du am Text',
    tagline: 'Markieren, kommentieren, nachfragen & querverbinden — alles ohne den Text kaputtzumachen.',
    cards: [
      {
        id: 'toc-ai',
        badge: 'Struktur & Bibel-Sprung',
        title: 'Inhaltsverzeichnis, Bibel-Navigator & ✨ Abschnitt-KI',
        summary: 'Bei Dossiers (≥ 2 H2/H3) erscheinen automatisch Inhaltsverzeichnis & ✨ Abschnitt-KI. Bei Bibelbüchern zeigt die Leiste oben leise Kap./Vers & öffnet das 2-Tap-Sprung-Pop-up (inkl. parallelem NA28-Griechisch, falls vorhanden).',
        how: 'Leiste oben antippen → Kapitel/Vers wählen oder ✨ Abschnitt-KI fragen (Fließtext bleibt rein).',
        spotlightSelector: '[aria-label="Kapitel und Vers wählen"], .dossier-section-ask-btn, [aria-label="Inhaltsverzeichnis öffnen"], .dossier-toc-sidebar',
        spotlightHint: 'Hier springst du zu Kapiteln/Versen oder startest die Abschnitt-KI',
      },
      {
        id: 'mark-select',
        badge: 'Text markieren',
        title: 'Farbsystem, ✨ Markier-Coach & Kommentar',
        summary: 'Markiere eine Stelle: Jede Farbe zeigt jetzt direkt ihr Kurz-Etikett (Highlight = Aussage, Linie = Wortlaut). Unsicher? Tippe unten im Auswahlmenü auf ✨ Markier-Coach für einen konkreten Vorschlag mit Begründung & 1-Klick-Anwenden.',
        how: 'Text markieren → Farbe wählen oder ✨ Markier-Coach für Training on the Job antippen.',
        spotlightSelector: '[aria-label="Markierungen"]',
        spotlightHint: 'Alle Markierungen, Vorlagen & Farblegende dieses Nuggets',
      },
      {
        id: 'overlays',
        badge: 'Lese-Overlays',
        title: 'Bibelstellen, Griechisch-Glossar & Konzepte im Text',
        summary: 'Gepunktete/feine Unterstreichungen im Fließtext sind klickbare Live-Overlays: Bibelverse (aus deinen Bibel-Nuggets), Griechisch-Begriffe und erste Konzept-Erwähnungen.',
        how: 'Unterstrichenes Wort antippen/hovern → Popover oder direkt im Peek-Tab öffnen.',
        spotlightSelector: '[aria-label="Einstellungen & Aktionen"]',
        spotlightHint: 'Unter Einstellungen steuerst du „Nur Text“, Themes, Schrift & Overlays',
      },
      {
        id: 'structure-missing',
        badge: 'Altes Nugget?',
        title: 'Noch kein Inhaltsverzeichnis?',
        summary: 'Fehlt Struktur, öffne Bearbeiten (✏️) und setze 2–3 Überschriften (## / ###) — oder lass Roh-Text in /brain zu einem Dossier verdichten.',
        how: '✏️ Bearbeiten → Überschriften setzen → sofort aktivieren sich TOC & Abschnitt-KI.',
        spotlightSelector: '[aria-label="Bearbeiten"]',
        spotlightHint: 'Hier wechselst du in den Editor, um Überschriften (## / ###) zu setzen',
      },
    ],
  },

  edit: {
    key: 'edit',
    label: 'Bearbeiten-Modus',
    headline: 'Struktur geben, ohne Anker zu verlieren',
    tagline: 'Hier gliederst du Texte mit Überschriften, Tabellen und selektiver KI-Überarbeitung.',
    cards: [
      {
        id: 'add-headings',
        badge: 'TOC freischalten',
        title: 'Mit ## / ### Inhaltsverzeichnis & Abschnitt-KI aktivieren',
        summary: 'Tippe am Zeilenanfang „## “ oder „### “ für Kapitel-Überschriften. Ab 2 Überschriften erzeugt die Leseansicht automatisch das Inhaltsverzeichnis und die ✨-Abschnitt-KI.',
        how: 'Im Text „## Thema“ eintippen → Speichern → zurück in die Leseansicht.',
      },
      {
        id: 'ai-rework',
        badge: 'Selektions-KI',
        title: 'Einzelne Absätze gezielt umschreiben',
        summary: 'Markiere einen unruhigen Absatz und tippe im Auswahlmenü auf ✨ KI — nur diese Stelle wird überarbeitet, alle anderen Markierungen bleiben heil.',
        how: 'Absatz markieren → ✨ KI → z. B. „Klarer strukturieren & kürzen“.',
      },
      {
        id: 'focus-save',
        badge: 'Flüssig arbeiten',
        title: 'Speichern bleibt im Editor · Schließen springt zurück',
        summary: '„Speichern“ sichert sofort ohne Seitenwechsel; „Schließen“ bringt dich an exakt dieselbe Scroll-Position in der Leseansicht zurück.',
        how: 'Das Vollbild-Icon blendet Metadaten aus, damit der Text den ganzen Bildschirm füllt.',
      },
    ],
  },

  add: {
    key: 'add',
    label: 'Neues Nugget erfassen',
    headline: 'Vom Roh-Gedanken zum strukturierten Knoten',
    tagline: 'Du entscheidest beim Anlegen, ob die KI sofort gliedert & verknüpft — oder erst später.',
    cards: [
      {
        id: 'ai-revise',
        badge: 'Automatische Struktur',
        title: '✨ KI-Überarbeitung AN = sofort mit Überschriften',
        summary: 'Wenn „KI-Überarbeitung“ aktiv ist, baut Claude aus unstrukturierten Notizen saubere Abschnitte (##/###), Listen und verknüpft automatisch Konzepte.',
        how: 'Rohtext einfügen → KI-Überarbeitung „An“ lassen → im Dialog ggf. KI-Hinweis geben.',
      },
      {
        id: 'frontmatter',
        badge: 'Dossier-Import',
        title: 'Markdown-Dossiers mit YAML-Frontmatter laden',
        summary: 'Dateien mit --- Frontmatter (title, tags, corpus_scope, personal_anchors) werden automatisch erkannt; die KI-Überarbeitung schaltet sich zum Strukturschutz aus.',
        how: '„↑ Datei laden“ oder Markdown direkt einfügen → „Übernehmen“.',
      },
      {
        id: 'sammelmodus',
        badge: 'Sammelmodus',
        title: 'Erst sammeln, später analysieren',
        summary: 'Willst du ein Nugget über Tage wachsen lassen, schalte im Speichern-Dialog „KI-Analyse jetzt ausführen“ auf Aus und starte sie später unter Info → Konzepte.',
        how: 'Speichern → „KI-Analyse jetzt ausführen: Aus“ → später 1 Klick auf „Analysieren“.',
      },
      {
        id: 'raw-to-dossier',
        badge: 'Lange Chat-Logs',
        title: 'Roh-Gespräche? Lieber über die Fäden-Inbox verdichten',
        summary: 'Für sehr lange, chaotische Chat-Protokolle oder Sprach-Monologe ist /brain → Fäden-Inbox besser: dein Mac verdichtet sie kostenlos zu fertigen Dossiers.',
        how: 'In /brain → Fäden-Inbox → „Roh-Text einreichen“.',
        action: { label: 'Zur Fäden-Inbox', href: '/brain' },
      },
    ],
  },

  brain: {
    key: 'brain',
    label: 'ChatBrain & Fäden-Inbox',
    headline: 'Mit deinem gesamten Wissensnetz sprechen',
    tagline: 'Stelle Fragen quer über alle Nuggets oder lass den Mac-Worker im Hintergrund Fäden weben.',
    cards: [
      {
        id: 'rag-chat',
        badge: 'Frag dein Brain',
        title: 'Antworten mit anklickbaren Quellen [1], [2]',
        summary: 'Deine Frage durchsucht Embeddings, Volltext, Konzepte, Anker, Kommentare & Denkanstöße und zitiert exakte Stellen mit ?bm=-Sprunglink.',
        how: 'Frage tippen oder Mikrofon drücken → Quellen-Chips unter der Antwort anklicken.',
      },
      {
        id: 'voice-first',
        badge: 'Voice-First',
        title: 'Einfach drauflosreden',
        summary: 'Das Mikrofon diktiert live im Browser; der Audio-Memo-Button nimmt frei auf und transkribiert (mit mlx-whisper lokal inkl. Fachbegriffen).',
        how: 'Mikrofon-Button antippen → Gedanken einsprechen → fragen oder als Roh-Entwurf parken.',
      },
      {
        id: 'inbox',
        badge: 'Fäden-Inbox',
        title: 'Vorschläge & Dossier-Entwürfe per 1-Klick übernehmen',
        summary: 'Dein MacBook-Worker verdichtet Roh-Protokolle und entdeckt neue Querverbindungen/Spannungen — alles landet sicher hier zum Prüfen vor der Übernahme.',
        how: 'Tab „Fäden-Inbox“ öffnen → prüfen → „Übernehmen“ oder „Verwerfen“.',
      },
    ],
  },

  graph: {
    key: 'graph',
    label: 'Ego-Wissensnetz',
    headline: 'Von Knoten zu Knoten springen',
    tagline: 'Ein Fokus in der Mitte, direkte Nachbarn im Ring — ideal zum assoziativen Stöbern.',
    cards: [
      {
        id: 'hop',
        badge: 'Navigieren',
        title: 'Antippen = nächster Sprung (Hop)',
        summary: 'Jeder Klick auf einen Ring-Knoten gleitet ihn in die Mitte und zeigt seine Nachbarn. Mit Zurück-Wischen gehst du deinen Pfad Schritt für Schritt rückwärts.',
        how: 'Ring-Knoten kurz tippen → Netz gleitet weiter.',
      },
      {
        id: 'inspect-edge',
        badge: 'Warum verbunden?',
        title: 'Mitte, Kante oder langes Drücken öffnet die These',
        summary: 'Eine Verbindung zeigt nicht nur „hängt zusammen“, sondern die konkrete Kanten-These (was DIESES Nugget zu diesem Konzept behauptet).',
        how: 'Zentrum / Linie tippen oder Ring-Knoten 0,5 s halten → Details & „Öffnen“.',
      },
      {
        id: 'quick-jump',
        badge: 'Schnelleinstieg',
        title: 'Mit ⌘K sofort zu jedem Konzept oder Zitat',
        summary: 'Wenn du gezielt nach einem Begriff, einer Bibelstelle oder einem Anker suchst, bringt dich die hybride Schnellsuche direkt hin.',
        how: '⌘K drücken (oder Such-Button) → Ergebnis direkt öffnen.',
        action: { label: '⌘K jetzt öffnen', trigger: 'quick-search' },
      },
    ],
  },

  concepts: {
    key: 'concepts',
    label: 'Konzepte & Denkanstöße',
    headline: 'Abstrakte Ideen & automatische Reibung',
    tagline: 'Konzepte sind wiederverwendbare Knoten; Denkanstöße suchen Spannungen, Fragen, Brücken & Themen.',
    cards: [
      {
        id: 'nodes-vs-edges',
        badge: 'Das Grundprinzip',
        title: 'Knoten = abstrakter Begriff · Kante = deine These',
        summary: '„Glaube“ oder „Gesetz“ ist der Knoten; was ein konkretes Nugget darüber behauptet, steht an der Kante. Erst dadurch erkennt die KI echte Widersprüche.',
        how: 'Beliebiges Konzept öffnen → alle Kanten-Thesen deiner Nuggets auf einen Blick.',
      },
      {
        id: 'insights',
        badge: '4 Denkanstoß-Motoren',
        title: 'Spannungen · Offene Fragen · Brücken · Themen',
        summary: 'Auf jeder Konzeptseite kannst du gezielt Spannungen zwischen Nuggets, offene Fragen oder fehlende Brücken berechnen lassen (gecacht → 0 Tokens bei Wiederholung).',
        how: 'Konzept öffnen → unten auf ⚡ Spannungen / ❓ Fragen / 🔗 Brücken klicken.',
      },
      {
        id: 'copy-prompt',
        badge: 'Weiterdenken',
        title: '„Kopieren“ packt den gesamten Kontext ein',
        summary: 'Jede Denkanstoß-Karte hat einen Kopieren-Button, der Konzeptdefinition, Thesen und Volltexte der beteiligten Nuggets sauber als Prompt zusammenstellt.',
        how: 'Auf einer Denkanstoß-Karte „Kopieren“ antippen → direkt weiterarbeiten.',
      },
    ],
  },

  all: {
    key: 'all',
    label: 'Alle Nuggets',
    headline: 'Suchen, filtern & Spuren bündeln',
    tagline: 'Dein Gesamtüberblick nach Domains, Bibelbüchern, Denkspuren und hybrider Schnellsuche.',
    cards: [
      {
        id: 'cmd-k',
        badge: 'Schnellsuche',
        title: '⌘K findet Ideen — nicht nur exakte Wörter',
        summary: 'Kombiniert semantische Embeddings, Volltext, Konzepte, persönliche Anker, Kommentare und Bibelstellen in einem Fenster.',
        how: 'Oben auf das Such-Icon / ⌘K tippen → Treffer springt exakt an die Textstelle.',
        spotlightSelector: '[aria-label="Hybride Schnellsuche öffnen (Cmd+K)"]',
        spotlightHint: 'Hier öffnest du die hybride Schnellsuche (⌘K)',
        action: { label: '⌘K jetzt öffnen', trigger: 'quick-search' },
      },
      {
        id: 'denkspuren',
        badge: 'Markierungen bündeln',
        title: 'Denkspuren: Alle Markierungen & Kommentare quer über Nuggets',
        summary: 'Statt Markierungen pro Nugget einzeln zu suchen, bündelt „Denkspuren“ alles nach den 6 Farb-Dimensionen (Kern, Grund, Gegen, Folge, Aufbau, Ich) und Kommentaren.',
        how: 'Oben auf „Denkspuren“ tippen → nach Dimension filtern → direkt zur Stelle springen.',
        action: { label: 'Zu Denkspuren', href: '/denkspuren' },
      },
      {
        id: 'brain-entry',
        badge: 'KI-Zentrale',
        title: 'Direkt ins ChatBrain wechseln',
        summary: 'Wenn du eine übergreifende Frage an deinen Bestand hast oder neue Vorschläge aus dem Mac-Worker prüfen willst.',
        how: 'Oben auf „✨ Brain“ tippen.',
        action: { label: 'Brain öffnen', href: '/brain' },
      },
    ],
  },

  denkspuren: {
    key: 'denkspuren',
    label: 'Denkspuren',
    headline: 'Muster in deinen eigenen Markierungen sehen',
    tagline: 'Alle Highlights, Unterstreichungen und Kommentare domainübergreifend nach Dimension gebündelt.',
    cards: [
      {
        id: 'dimensions',
        badge: '6 Dimensionen',
        title: 'Farbe = Dimension · Stil = Ebene',
        summary: 'Gelb (Kern), Orange (Grund), Pink (Gegen), Grün (Folge), Blau (Aufbau), Lila (Ich). Highlight markiert Aussagen, Unterstreichung markiert Sprache/Wortlaut.',
        how: 'Oben nach Dimension filtern → jeder Eintrag springt per ?bm= an die genaue Stelle.',
      },
      {
        id: 'comments-tab',
        badge: 'Kommentar-Reiter',
        title: 'Alle Randnotizen & angehefteten KI-Antworten',
        summary: 'Auch Antworten, die du per 1-Klick aus der Abschnitt-KI als Kommentar angeheftet hast, landen hier durchsuchbar in deiner Chronologie.',
        how: 'Reiter „Kommentare“ wählen → frei durchsuchen.',
      },
    ],
  },

  home: {
    key: 'home',
    label: 'Lesezeichen & Start',
    headline: 'Nahtlos weiterlesen, wo du aufgehört hast',
    tagline: 'Zuletzt geöffnete Nuggets merken sich deine Scroll-Position; Lesezeichen springen per Textanker.',
    cards: [
      {
        id: 'recent-bm',
        badge: 'Anker statt Scroll-Offset',
        title: 'Lesezeichen überleben jede Textänderung',
        summary: 'Statt einer brüchigen Pixelposition speichert Nuggets ein Textzitat mit Kontext (W3C-Anker) — und per 🔗 kannst du jede Stelle in ein anderes Nugget verlinken.',
        how: 'Auf einer Zeile 🔗 tippen → in einem anderen Nugget einfügen = klickbarer Querverweis.',
      },
      {
        id: 'home-search',
        badge: 'Sofort loslegen',
        title: 'Mit ⌘K suchen oder im Brain weiterdenken',
        summary: 'Von hier startest du in 1 Sekunde entweder die hybride Schnellsuche über alle Ebenen oder ein Gespräch mit deinem gesamten Wissensbestand.',
        how: 'Oben auf „Suche / ⌘K“ oder „✨ Brain“ tippen.',
        action: { label: '⌘K jetzt öffnen', trigger: 'quick-search' },
      },
    ],
  },

  tools: {
    key: 'tools',
    label: 'Werkzeuge',
    headline: 'Rohmaterial sauber ins Wissensnetz bringen',
    tagline: 'PDFs werden strukturiert zu Markdown (inkl. Tabellen & Überschriften) konvertiert.',
    cards: [
      {
        id: 'pdf-md',
        badge: 'PDF → Markdown',
        title: 'Strukturierte Übernahme statt Copy-Paste-Chaos',
        summary: 'Überschriften, Listen und Tabellen bleiben beim Import erhalten — und landen per „Als Nugget übernehmen“ direkt im Neu-Formular.',
        how: 'PDF auswählen → konvertieren → „Als Nugget übernehmen“.',
      },
    ],
  },

  admin: {
    key: 'admin',
    label: 'Verwaltung',
    headline: 'KI-Backends & Prompts steuern',
    tagline: 'Hier siehst du live, ob dein MacBook Max (LM Studio) erreichbar ist oder Claude übernimmt.',
    cards: [
      {
        id: 'llm-status',
        badge: 'LLM-Backends',
        title: 'MacBook Max (0 €) + automatisches Claude-Fallback',
        summary: 'Solange LM Studio auf dem Mac über Tailscale erreichbar ist, rechnet ChatBrain lokal. Ist der Mac zu, springt automatisch Claude Opus 5.6 ein.',
        how: 'In der Karte „ChatBrain LLM-Backends“ siehst du jederzeit den Live-Status.',
      },
    ],
  },

  bible: {
    key: 'bible',
    label: 'Bibel-Direktsprung',
    headline: 'Per Link oder Share Sheet direkt zum Vers',
    tagline: 'Versteht deutsche/englische Kürzel, Komma & Doppelpunkt, DE/NA28-Wahl und Bibel-App-Links.',
    cards: [
      {
        id: 'bible-url-syntax',
        badge: 'URL-Parameter',
        title: 'DE (Standard), NA28 (&lang=el) oder Auswahl (&lang=ask)',
        summary: 'Mit /bible?ref=Joh+3,16 landest du direkt bei Vers 3,16 im deutschen Text (Fallback NA28). Hänge &lang=el für Griechisch (NA28) oder &lang=ask für die Vergleichs-Auswahl an.',
        how: 'Vorlage auf der Seite kopieren oder im Reiter „Workflows → Deep-Links“ nachschlagen.',
      },
      {
        id: 'bible-fallback',
        badge: 'Fallback & Suche',
        title: 'Fehlendes Buch? Studien-Nuggets & Wissenssuche bleiben erreichbar',
        summary: 'Ist ein Bibelbuch noch nicht importiert, zeigt die Fallback-Seite passende Studien-Nuggets — und über /search?q=… kannst du beliebigen Text direkt in deinem gesamten Bestand suchen.',
        how: 'Im Reiter „Workflows → Deep-Links“ findest du alle Vorlagen inkl. Apple-Kurzbefehl.',
        action: { label: 'Wissenssuche (/search)', href: '/search' },
      },
    ],
  },

  search: {
    key: 'search',
    label: 'Wissenssuche (/search)',
    headline: 'Beliebigen Text per URL oder Share Sheet durchsuchen',
    tagline: 'Startet direkt die hybride Suche über Semantik, Konzepte, Kommentare, Markierungen, Bibelstellen & Volltext.',
    cards: [
      {
        id: 'search-url',
        badge: 'Share-Sheet-Suche',
        title: 'Funktioniert für einzelne Begriffe UND ganze Sätze',
        summary: 'Mit /search?q=<Text> sucht Nuggets sofort semantisch und im Volltext — auch wenn du aus einer anderen App einen ganzen Absatz oder ein Zitat teilst.',
        how: 'Optional mit &filter=bible|concept|comment|mark|text eingrenzen.',
      },
      {
        id: 'search-bible-bridge',
        badge: 'Bibel-Brücke',
        title: 'Erkannte Bibelstellen direkt in DE oder NA28 öffnen',
        summary: 'Enthält der Suchtext eine Bibelstelle, bietet /search oben zusätzlich den 1-Klick-Sprung in die deutsche Ausgabe oder NA28 an.',
        how: 'Alle Shortcut-Vorlagen stehen im Reiter „Workflows → Deep-Links“.',
        action: { label: 'Bibel-Direktsprung', href: '/bible' },
      },
    ],
  },
}

export const CYCLE_STAGES: CycleStage[] = [
  {
    id: 'capture',
    step: 1,
    title: 'Erfassen',
    short: 'Input rein',
    when: 'Du hast einen Gedanken, ein Video, ein PDF, ein Google Doc, ein Sprach-Memo oder ein Chat-Protokoll.',
    creates: ['Roh-Nugget', 'Dossier-Import', 'Sprach-Memo'],
    tips: [
      'Kurze Notiz/Link/PDF → /add (mit ✨ KI-Überarbeitung AN für automatische Struktur).',
      'Fertiges Dossier mit YAML-Frontmatter → /add → „↑ Datei laden“.',
      'Langes, wirres Chat-Protokoll oder Monolog → /brain → Fäden-Inbox → „Roh-Text verdichten“.',
    ],
    tryHref: '/add',
    tryLabel: 'Neues Nugget anlegen',
  },
  {
    id: 'structure',
    step: 2,
    title: 'Strukturieren',
    short: 'H2/H3 & Anker',
    when: 'Ein Nugget ist länger oder älter und hat noch kein Inhaltsverzeichnis.',
    creates: ['Inhaltsverzeichnis (TOC)', 'Abschnitt-KI-Anker (✨)', 'Tabellen & Glossar'],
    tips: [
      'Die Regel ist simpel: Ab 2 Überschriften (## / ###) entstehen Inhaltsverzeichnis & ✨ Abschnitt-KI automatisch!',
      'Bei alten Nuggets: ✏️ Bearbeiten → 2–3 „## Überschriften“ setzen → Speichern → fertig.',
      'Oder Roh-Text in /brain verdichten lassen → ergibt ein strukturiertes Dossier, das Original bleibt heil.',
    ],
    tryHref: '/all',
    tryLabel: 'Nugget zum Strukturieren wählen',
  },
  {
    id: 'study',
    step: 3,
    title: 'Durcharbeiten',
    short: 'Lesen & Markieren',
    when: 'Du liest tief in einem Nugget oder Dossier und willst Wesentliches festhalten.',
    creates: ['12er-Markierungen', 'Randkommentare', 'Lesezeichen (?bm=)', 'Glossar & Bibel-Popovers'],
    tips: [
      'Farbe = Dimension (Kern/Grund/Gegen/Folge/Aufbau/Ich) · Highlight = Aussage · Unterstreichung = Wortlaut.',
      'Klick auf ✨ neben einer Überschrift → Rückfrage an die KI → 1-Klick „Als Kommentar anheften“.',
      'Tabellen lassen sich live filtern & auf dem iPhone als Karten anzeigen; unterstrichene Begriffe zeigen Glossar/Bibelverse.',
    ],
    tryHref: '/denkspuren',
    tryLabel: 'Alle Markierungen (Denkspuren)',
  },
  {
    id: 'connect',
    step: 4,
    title: 'Vernetzen',
    short: 'Netz & Peek-Tabs',
    when: 'Du spürst „Das hängt doch mit einem anderen Text zusammen!“ und willst Fäden ziehen.',
    creates: ['Konzept-Kanten', 'Naheliegendes (Embeddings)', 'Peek-Tabs', 'Deep-Links (?bm=)'],
    tips: [
      'Textstelle markieren → Radar-Icon („Naheliegendes“) → semantisch verwandte Passagen in Peek-Tabs daneben öffnen!',
      'Mit 🔗 einen exakten Textstellen-Link kopieren und in ein anderes Nugget oder einen Kommentar kleben.',
      'Im Ego-Netz (/graph) von Konzept zu Konzept springen und die Thesen an jeder Kante lesen.',
    ],
    tryHref: '/graph',
    tryLabel: 'Ins Wissensnetz (/graph)',
  },
  {
    id: 'think',
    step: 5,
    title: 'Weiterdenken',
    short: 'Brain & Denkanstöße',
    when: 'Du willst neue Fragen, Spannungen und Synthesen aus deinem gesamten Bestand heben.',
    creates: ['Denkanstöße (4 Typen)', 'Brain-RAG-Antworten', 'Fäden-Inbox-Vorschläge'],
    tips: [
      'Unter /concepts/[id] sucht die KI automatisch Spannungen, offene Fragen, Brücken und Themen-Cluster.',
      'In /brain fragst du quer über alle Nuggets (Text oder Sprache) — mit klickbaren [1]-Quellenchips.',
      'Dein MacBook-Fäden-Weber arbeitet im Hintergrund kostenlos weiter und legt Vorschläge in die Fäden-Inbox.',
    ],
    tryHref: '/brain',
    tryLabel: 'Frag dein Brain öffnen',
  },
]

export const PLAYBOOKS: PlaybookWorkflow[] = [
  {
    id: 'old-nuggets',
    badge: 'Deine aktuelle Frage',
    title: 'Alte, unstrukturierte Nuggets fit machen',
    goal: 'Inhaltsverzeichnis + Abschnitt-KI + Konzepte aktivieren, ohne bestehende Lesezeichen zu riskieren.',
    steps: [
      {
        label: '1. Schnell-Weg (30 Sek.)',
        detail: 'Nugget öffnen → ✏️ Bearbeiten → 2–4 Überschriften mit „## “ einfügen → Speichern. Sofort erscheinen Inhaltsverzeichnis & ✨ Abschnitt-KI!',
        href: '/all',
      },
      {
        label: '2. Tiefen-Weg (für lange Roh-Texte)',
        detail: 'Text kopieren → /brain → Fäden-Inbox → „Roh-Text verdichten“. Dein Mac macht daraus ein komplettes Dossier mit Frontmatter, Modulen & Tabellen.',
        href: '/brain',
      },
      {
        label: '3. Konzepte nachziehen',
        detail: 'Im Nugget oben auf ⓘ Info → Konzepte → „Analysieren“ (oder manuell +). Jetzt hängt es sauber im Wissensnetz.',
      },
    ],
  },
  {
    id: 'new-nugget',
    badge: 'Neuer Input',
    title: 'Neues Nugget anlegen — welche Option wann?',
    goal: 'Direkt beim Speichern die richtige Struktur für späteres Durcharbeiten setzen.',
    steps: [
      {
        label: 'Normale Notiz / Artikel / YouTube',
        detail: '/add → ✨ KI-Überarbeitung „An“ lassen → Claude gliedert automatisch mit Überschriften (→ sofort TOC!) und verknüpft Konzepte.',
        href: '/add',
      },
      {
        label: 'Fertiges Markdown-Dossier',
        detail: '/add → „↑ Datei laden“ → YAML-Frontmatter wird automatisch getrennt, Titel/Tags/Anker übernommen, Struktur geschützt.',
        href: '/add',
      },
      {
        label: 'Wachsende Sammlung (Sammelmodus)',
        detail: 'Beim Speichern „KI-Analyse jetzt ausführen: Aus“ → erst sammeln, später unter ⓘ Info → „Analysieren“ starten.',
      },
    ],
  },
  {
    id: 'juggle-web',
    badge: 'Jonglieren im Netz',
    title: 'Zwischen 3 Stellen gleichzeitig arbeiten',
    goal: 'Querverbindungen lesen, vergleichen und dauerhaft verknüpfen — ohne den Faden zu verlieren.',
    steps: [
      {
        label: '1. Semantisch abtauchen',
        detail: 'Im Nugget einen spannenden Satz markieren → im Menü aufs Radar-Icon („Naheliegendes“) tippen.',
      },
      {
        label: '2. Peek-Tabs nutzen',
        detail: 'Treffer als Peek-Tab öffnen → oben in der Tab-Leiste blitzschnell zwischen „Haupt“ und bis zu 3 Vergleichs-Nuggets wechseln.',
      },
      {
        label: '3. Exakte Stelle verankern',
        detail: 'Im Vergleichs-Nugget 🔗 (Link für anderes Nugget) kopieren → als Kommentar oder im Text verlinken → klickbarer Sprung per ?bm=!',
      },
    ],
  },
  {
    id: 'deep-ai',
    badge: 'KI-Studienloop',
    title: 'Mit der KI graben & Erkenntnisse sichern',
    goal: 'KI-Antworten nicht im Chat verlieren, sondern fest im Wissensnetz verankern.',
    steps: [
      {
        label: 'Im Dossier nachbohren',
        detail: 'Neben einer H2/H3-Überschrift auf ✨ tippen → Frage stellen → gute Antwort mit 1 Klick „Als Kommentar anheften“.',
      },
      {
        label: 'Über den gesamten Bestand fragen',
        detail: 'In /brain per Text oder Sprache fragen → Quellen [1], [2] prüfen → Antwort als neues Nugget speichern.',
        href: '/brain',
      },
      {
        label: 'Später sofort wiederfinden',
        detail: 'Mit ⌘K findest du jeden angehefteten Kommentar, jedes Zitat und jeden Anker in unter einer Sekunde wieder.',
        trigger: 'quick-search',
      },
    ],
  },
  {
    id: 'consistent-marks',
    badge: 'Konsistent markieren',
    title: 'In 3 Gewohnheiten zu einem konsistenten Wissensnetz',
    goal: 'Markierungen so setzen, dass Denkspuren quer über Bibelbücher und Dossiers sauber zusammenpassen.',
    steps: [
      {
        label: '1. Nur 4 Kernfarben nutzen',
        detail: 'Gelb (Kern/Wort), Grün (Zusage/Gebot), Pink (Gegen/Warnung) und Blau (Aufbau/Logik) decken ~90 % aller Stellen ab. Orange nur für Beleg/Zitat, Lila nur für offene Fragen.',
      },
      {
        label: '2. Pro Abschnitt max. 1 Highlight + 1–2 Linien',
        detail: 'Highlight (Fläche) nur für die tragende Aussage; Unterstreichung (Linie) für einzelne Signalwörter („denn“, „darum“, „nicht … sondern“, Imperative, Leitwörter).',
      },
      {
        label: '3. Bei Unsicherheit den ✨ Markier-Coach fragen',
        detail: 'Stelle im Bibelbuch markieren → unten im Menü „✨ Markier-Coach“ antippen → Begründung lesen, lernen und Vorschlag mit 1 Klick übernehmen.',
      },
    ],
  },
  {
    id: 'bible-deeplink',
    badge: 'Deep-Links',
    title: 'Bibelstellen & beliebige Texte per URL oder Share Sheet öffnen',
    goal: 'Von überall (iPhone, iPad, Mac, Notizen, Bibel-Apps) direkt an den exakten Vers springen oder den gesamten Bestand durchsuchen.',
    steps: [
      {
        label: '1. Bibelstelle aufschlagen (DE, NA28 oder Auswahl)',
        detail: '/bible?ref=Joh+3,16 (Standard = Deutsch, Fallback NA28) · &lang=el springt direkt in NA28 (Griechisch) · &lang=ask öffnet die DE/NA28-Auswahl mit Versvorschau. Versteht Komma/Doppelpunkt, Kapitel-only (Joh 3), BibleServer-/YouVersion-Links und ganze Absätze.',
        href: '/bible',
      },
      {
        label: '2. Beliebigen Text in Nuggets suchen',
        detail: '/search?q=Rechtfertigung startet sofort die hybride Wissenssuche (Semantik, Konzepte, Kommentare, Markierungen, Bibelstellen & Volltext) — funktioniert sowohl für einzelne Wörter als auch für ganze kopierte Sätze.',
        href: '/search',
      },
      {
        label: '3. Direkt in der Gesamtliste filtern',
        detail: 'Mit /all?q=Begriff öffnest du alternativ direkt die Nugget-Liste mit vorausgefülltem Filter; fehlende Bibelbücher auf /bible leiten per Klick ebenfalls in die Wissenssuche weiter.',
        href: '/all',
      },
    ],
    optionalSection: {
      title: 'Optional: Apple-Kurzbefehle fürs Share Sheet (iPhone, iPad & Mac)',
      intro: 'Da iOS Web-Apps kein eigenes nuggets://-Schema erlaubt, erledigen kleine 3-Aktionen-Kurzbefehle den Share-Sheet-Sprung (synchronisieren automatisch über iCloud — z. B. einen für Bibelstellen und einen für „In Nuggets suchen“):',
      steps: [
        'App „Kurzbefehle“ öffnen → „+“ für neuen Kurzbefehl (z. B. „In Nuggets suchen“ oder „Bibelstelle in Nuggets“).',
        'Auf ⓘ (Details) tippen → „Im Share-Sheet anzeigen“ aktivieren (Eingabe: Text und URLs; auf dem Mac zusätzlich „Schnellaktionen“).',
        'Aktion „URL-kodieren“ hinzufügen → Eingabe: „Kurzbefehleingabe“.',
        'Aktion „URL öffnen“ hinzufügen → gewünschte Vorlage unten kopieren, einfügen und direkt dahinter die Variable „URL-kodierter Text“ anhängen.',
      ],
      note: 'Hinweis: Auf iPhone/iPad öffnet der Link in Safari (nicht im Home-Screen-Fenster). Lesen & Suchen funktionieren sofort ohne Login; für Markierungen reicht ein einmaliger Login in Safari.',
      copyTemplates: [
        { label: 'Suche (beliebiger Text)', path: '/search?q=' },
        { label: 'Bibel (Standard DE)', path: '/bible?ref=' },
        { label: 'Bibel (NA28)', path: '/bible?lang=el&ref=' },
        { label: 'Bibel (DE / NA28 wählen)', path: '/bible?lang=ask&ref=' },
      ],
    },
  },
]

export interface MarkDecisionGuideItem {
  color: 'yellow' | 'green' | 'pink' | 'blue' | 'orange' | 'purple'
  tier: 'core' | 'extra'
  question: string
  dimName: string
  bibleLabelHl: string
  bibleLabelUl: string
  hlWhen: string
  ulWhen: string
  exampleRef: string
  exampleText: string
  exampleWhy: string
  watchOut: string
}

/**
 * Interactive "Was hast du vor dir?" decision guide for the Knowledge Compass
 * ("Farbsystem" tab). Ordered with the 4 high-frequency core colours first so
 * readers start simple instead of getting paralyzed by 12 slots.
 */
export const MARK_DECISION_GUIDE: MarkDecisionGuideItem[] = [
  {
    color: 'yellow',
    tier: 'core',
    question: 'Kernaussage oder Leitwort?',
    dimName: 'Kern',
    bibleLabelHl: 'Kern',
    bibleLabelUl: 'Wort',
    hlWhen: 'Der eine tragende Hauptsatz, ohne den der Abschnitt zusammenfällt.',
    ulWhen: 'Das zentrale Schlüssel- oder Leitwort (z. B. ἀγάπη, πίστις, Gnade).',
    exampleRef: '1. Tim 1,5',
    exampleText: 'Das Ziel der Unterweisung aber ist Liebe aus reinem Herzen.',
    exampleWhy: 'Den Kernsatz gelb highlighten — oder noch sparsamer nur „Liebe“ gelb unterstreichen, wenn du das Leitwort verfolgst.',
    watchOut: 'Nicht ganze Absätze gelb einfärben — sonst verliert „Kern“ in Denkspuren seinen Fokus.',
  },
  {
    color: 'green',
    tier: 'core',
    question: 'Zusage (Indikativ) oder Gebot (Imperativ)?',
    dimName: 'Folge',
    bibleLabelHl: 'Zusage',
    bibleLabelUl: 'Gebot',
    hlWhen: 'Was in Christus gilt, zugesagt oder bejaht wird (Heilszusage, Indikativ, Positiv-Pol).',
    ulWhen: 'Was daraus folgt: ein konkreter Imperativ, eine Mahnung oder Handlungsaufforderung.',
    exampleRef: '1. Tim 1,15 · 6,12',
    exampleText: 'Christus Jesus ist in die Welt gekommen, die Sünder zu retten … Kämpfe den guten Kampf des Glaubens!',
    exampleWhy: 'Highlight = Indikativ (was gilt), Linie = Imperativ (was folgt). So siehst du das paulinische Gefälle auf einen Blick!',
    watchOut: 'Wenn eine Aussage primär das Hauptthema trägt (nicht speziell Zusage/Folge), nimm lieber Gelb.',
  },
  {
    color: 'pink',
    tier: 'core',
    question: 'Kontrast, Abgrenzung oder Warnung?',
    dimName: 'Gegen',
    bibleLabelHl: 'Warnung',
    bibleLabelUl: 'Nicht',
    hlWhen: 'Wogegen der Text steht: Irrlehre, Warnung, falscher Weg oder Gegenposition.',
    ulWhen: 'Das sprachliche Kontrastsignal: „nicht … sondern“, „aber“, οὐ, μή, ἀλλά.',
    exampleRef: '1. Tim 1,9',
    exampleText: '… dass das Gesetz nicht für den Gerechten bestimmt ist, sondern für Gesetzlose.',
    exampleWhy: 'Ganze Abgrenzung pink highlighten — oder gezielt „nicht … sondern“ pink unterstreichen, um den Kontrast zu sehen.',
    watchOut: 'Pink heißt nicht automatisch „böse“ — es markiert schlicht die Gegenfolie, vor der der Text argumentiert.',
  },
  {
    color: 'blue',
    tier: 'core',
    question: 'Gedankengang, Struktur oder Konnektor?',
    dimName: 'Aufbau',
    bibleLabelHl: 'Aufbau',
    bibleLabelUl: 'Logik',
    hlWhen: 'Ein Wendepunkt, Übergang oder eine klare Gliederungsaussage im Argument.',
    ulWhen: 'Ein logisches Scharnierwort: „denn“ (γάρ), „darum“ (οὖν), „wenn“, „damit“, „deshalb“.',
    exampleRef: '1. Tim 2,1',
    exampleText: 'So ermahne ich nun vor allen Dingen, dass man Bitten … darbringe.',
    exampleWhy: 'Ein blau unterstrichenes „nun“ (οὖν) zeigt sofort: Hier schaltet Paulus von Diagnose auf Konsequenz um.',
    watchOut: 'Bei „denn“/„darum“ reicht fast immer die blaue Unterstreichung — nur selten braucht es ein blaues Highlight.',
  },
  {
    color: 'orange',
    tier: 'extra',
    question: 'Begründung, Schriftzitat oder Beleg?',
    dimName: 'Grund',
    bibleLabelHl: 'Grund',
    bibleLabelUl: 'Zitat',
    hlWhen: 'Womit eine Aussage begründet wird: AT-Schriftbezug, Zeugenbeleg oder Wortbedeutung.',
    ulWhen: 'Die Einleitungsformel: „denn es steht geschrieben“, „die Schrift sagt“, „glaubwürdig ist das Wort“.',
    exampleRef: '1. Tim 5,18',
    exampleText: 'Denn die Schrift sagt: „Du sollst dem Ochsen, der da drischt, das Maul nicht verbinden.“',
    exampleWhy: '„Denn die Schrift sagt“ orange unterstreichen, das eigentliche AT-Zitat orange highlighten.',
    watchOut: 'Nur bei echtem Beleg/Zitat einsetzen — für normale „denn“-Logik genügt Blau.',
  },
  {
    color: 'purple',
    tier: 'extra',
    question: 'Offene Frage oder eigener Gedanke?',
    dimName: 'Ich',
    bibleLabelHl: 'Ich',
    bibleLabelUl: 'Frage',
    hlWhen: 'In eigenen Notizen/Dossiers: deine persönliche Hypothese oder Bewertung.',
    ulWhen: 'In Bibel- & Fremdtexten: ein rätselhaftes Wort, eine Spannung, etwas zum Nachprüfen.',
    exampleRef: '1. Tim 2,15',
    exampleText: 'Sie wird aber gerettet werden durch das Kindergebären …',
    exampleWhy: 'Hier lila unterstreichen (= „Offene Frage / prüfen“) und deine Gedanken als Kommentar anheften.',
    watchOut: 'In Bibelbüchern deine eigenen Gedanken lieber als Kommentar (💬) festhalten statt als lila Highlight!',
  },
]
