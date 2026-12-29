/**
 * Shared action presets for whole-nugget AI reworking (`POST /api/rework/document`
 * and `components/WholeNuggetReworkSheet.tsx`).
 *
 * Actions can be freely combined, except actions sharing the same `exclusiveGroup`
 * (e.g. `shorten_50` vs. `summarize_25`) so the combined prompt never contradicts
 * itself.
 */

export type DocumentReworkActionId =
  | 'dedupe'
  | 'structure'
  | 'format'
  | 'shorten_50'
  | 'summarize_25'

export interface DocumentReworkAction {
  id: DocumentReworkActionId
  label: string
  hint: string
  instruction: string
  exclusiveGroup?: 'length'
}

export const DOCUMENT_REWORK_ACTIONS: DocumentReworkAction[] = [
  {
    id: 'dedupe',
    label: 'Doppeltes entfernen',
    hint: 'Redundanzen streichen, Nuancen behalten',
    instruction: 'Entferne Wiederholungen, Redundanzen und doppelte Gedankengänge, ohne inhaltliche Aussagen, Belege oder Nuancen zu verlieren.',
  },
  {
    id: 'structure',
    label: 'Aufbau glätten',
    hint: 'Argumentationskette logisch ordnen',
    instruction: 'Sortiere Absätze und Gedankengänge zu einer klaren, logischen Argumentationskette mit ruhigen, stimmigen Übergängen.',
  },
  {
    id: 'format',
    label: 'Neu formatieren',
    hint: 'Überschriften, Listen & Struktur',
    instruction: 'Gliedere den Text übersichtlich mit klaren Markdown-Überschriften (## / ###), sauberen Absätzen, Listen und gezielten Hervorhebungen.',
  },
  {
    id: 'shorten_50',
    label: 'Auf ~50 % kürzen',
    hint: 'Verdichten ohne Kernverlust',
    instruction: 'Kürze und verdichte den Text spürbar auf ungefähr 50 % seiner ursprünglichen Länge; behalte alle zentralen Thesen, Belege und Fachbegriffe.',
    exclusiveGroup: 'length',
  },
  {
    id: 'summarize_25',
    label: 'Zusammenfassen (~25 %)',
    hint: 'Kompakte Essenz der Hauptthesen',
    instruction: 'Fasse den Text auf etwa 25 % seiner ursprünglichen Länge als kompakte Essenz der Hauptthesen, Argumente und wichtigsten Schlussfolgerungen zusammen.',
    exclusiveGroup: 'length',
  },
]

const ACTION_BY_ID = new Map<string, DocumentReworkAction>(
  DOCUMENT_REWORK_ACTIONS.map(a => [a.id, a]),
)

/** Build the ordered German instruction block from selected preset IDs + optional free text. */
export function buildDocumentReworkInstruction(
  actionIds: string[],
  customPrompt: string,
): string {
  const instructions: string[] = []
  const seen = new Set<string>()
  for (const id of actionIds) {
    if (seen.has(id)) continue
    const action = ACTION_BY_ID.get(id)
    if (action) {
      seen.add(id)
      instructions.push(`- ${action.instruction}`)
    }
  }
  const trimmed = customPrompt.trim()
  if (trimmed) {
    instructions.push(`- Zusätzliche Anweisung: ${trimmed}`)
  }
  if (instructions.length === 0) {
    return '- Verbessere Struktur, Klarheit und Lesefluss, entferne unnötige Redundanz und lasse den inhaltlichen Gehalt unverändert.'
  }
  return instructions.join('\n')
}
