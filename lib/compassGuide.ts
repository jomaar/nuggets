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

export interface PlaybookWorkflow {
  id: string
  badge: string
  title: string
  goal: string
  steps: { label: string; detail: string; href?: string; trigger?: 'quick-search' }[]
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
        title: '12er-Farbsystem, Kommentar & Naheliegendes',
        summary: 'Markiere ein Wort oder einen Satz: Oben färbst du Aussagen (Highlight), unten Sprache/Wortlaut (Unterstreichung) — plus Kommentar, Deep-Link oder „Naheliegendes“.',
        how: 'Wort doppeltippen/markieren → Farbe, Sprechblase, Radar (Naheliegendes) oder 🔗 Link wählen.',
        spotlightSelector: '[aria-label="Markierungen"]',
        spotlightHint: 'Alle Markierungen & Farblegende dieses Nuggets',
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
]
