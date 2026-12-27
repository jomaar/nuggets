import { NextRequest, NextResponse } from 'next/server'
import { getReadingOverlays } from '@/lib/globalOverlays'

/**
 * GET /api/reading-overlays?nuggetId=… — corpus metadata powering the
 * non-destructive inline reading overlays (Phase B):
 *   - Bible book index (for inline reference linking)
 *   - Corpus concepts (for subtle first-mention concept links + edge notes)
 *   - Global glossary (union of all dossier glossary tables + el/he ConceptLabels)
 *
 * Public read endpoint (cached in memory; no contentHtml mutated or leaked).
 */
export async function GET(req: NextRequest) {
  const nuggetId = req.nextUrl.searchParams.get('nuggetId')?.trim() || null
  const payload = await getReadingOverlays(nuggetId)
  return NextResponse.json(payload)
}
