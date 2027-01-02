import Link from 'next/link'
import { redirect } from 'next/navigation'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  FileText,
  Languages,
  Plus,
} from 'lucide-react'
import {
  parseBibleDeepLinkInput,
  parseBibleLangParam,
} from '@/lib/bibleRefs'
import {
  listAvailableBibleBooks,
  resolveBibleReference,
  type BibleResolveResult,
} from '@/lib/bibleResolve'
import BibleDeepLinkForm from '@/components/BibleDeepLinkForm'

export const dynamic = 'force-dynamic'

function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ''
  return value ?? ''
}

export default async function BibleDeepLinkPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const rawRef = (firstParam(params.ref) || firstParam(params.q) || firstParam(params.v)).trim()
  const chooseRaw = firstParam(params.choose).trim().toLowerCase()
  const langParam =
    chooseRaw === '1' || chooseRaw === 'true'
      ? 'ask'
      : parseBibleLangParam(firstParam(params.lang))

  const parsed = rawRef ? parseBibleDeepLinkInput(rawRef) : null

  // Fast auto-redirect when a concrete reference was passed and we are not in
  // explicit DE/NA28 chooser mode (`lang=ask` / `choose=1`).
  // Uses a strictly relative path so nginx / public origin is always preserved.
  if (parsed && langParam !== 'ask') {
    const fastResolved = await resolveBibleReference(parsed, langParam, { includeRelated: false })
    if (fastResolved.bestMatch && fastResolved.bestMatch.hasExactVerse) {
      redirect(`/nugget/${fastResolved.bestMatch.nuggetId}?verse=${encodeURIComponent(parsed.verseMarker)}`)
    }
  }

  // Chooser / Fallback / Interactive Hub view
  const [resolved, availableBooks]: [BibleResolveResult | null, Awaited<ReturnType<typeof listAvailableBibleBooks>>] =
    await Promise.all([
      parsed
        ? resolveBibleReference(parsed, langParam, { includeRelated: true })
        : Promise.resolve(null),
      listAvailableBibleBooks(),
    ])

  const exactEditions = resolved?.editions.filter(e => e.hasExactVerse) ?? []
  const bookOnlyEditions = resolved?.editions.filter(e => !e.hasExactVerse) ?? []

  return (
    <main className="py-5 flex flex-col gap-5">
      {/* Header */}
      <header className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <Link
            href="/all"
            aria-label="Zurück zu allen Nuggets"
            className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 transition-opacity hover:opacity-80"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--ink)' }}
          >
            <ArrowLeft size={16} />
          </Link>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight" style={{ color: 'var(--ink)' }}>
              Bibel-Direktsprung
            </h1>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              Stellen in Deutsch &amp; Griechisch (NA28) direkt per Link oder Share Sheet öffnen
            </p>
          </div>
        </div>
      </header>

      {/* Interactive lookup form + copyable templates */}
      <BibleDeepLinkForm initialRef={rawRef} initialLang={langParam} />

      {/* Case A: Reference input could not be parsed */}
      {rawRef && !parsed && (
        <section
          className="rounded-2xl p-4 flex flex-col gap-3"
          style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle size={18} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
                Bibelstelle nicht erkannt
              </h2>
              <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--muted)' }}>
                In der Eingabe <strong style={{ color: 'var(--ink)' }}>„{rawRef.slice(0, 140)}{rawRef.length > 140 ? '…' : ''}“</strong>{' '}
                wurde keine eindeutige Bibelstelle gefunden. Beispiele: <code style={{ color: 'var(--ink)' }}>Joh 3,16</code>,{' '}
                <code style={{ color: 'var(--ink)' }}>JOH 3:16</code>, <code style={{ color: 'var(--ink)' }}>1 Kor 13,4</code> oder{' '}
                <code style={{ color: 'var(--ink)' }}>Röm 8</code>.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href={`/search?q=${encodeURIComponent(rawRef)}`}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl"
              style={{ background: 'var(--accent)', color: '#fff' }}
            >
              In Wissenssuche suchen
              <ArrowRight size={13} />
            </Link>
            <Link
              href="/all"
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl"
              style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
            >
              Alle Nuggets
              <ArrowRight size={13} />
            </Link>
          </div>
        </section>
      )}

      {/* Case B: DE / NA28 Chooser (exact editions found when lang=ask) */}
      {parsed && exactEditions.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--ink)' }}>
              <Languages size={15} style={{ color: 'var(--accent)' }} />
              Ausgabe für {parsed.display} wählen
            </h2>
            <span className="text-xs" style={{ color: 'var(--muted)' }}>
              {exactEditions.length} {exactEditions.length === 1 ? 'Ausgabe' : 'Ausgaben'} verfügbar
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2.5">
            {exactEditions.map(ed => (
              <Link
                key={ed.nuggetId}
                href={`/nugget/${ed.nuggetId}?verse=${encodeURIComponent(parsed.verseMarker)}`}
                className="rounded-2xl p-4 flex flex-col gap-2 transition-opacity hover:opacity-90"
                style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full flex-shrink-0"
                      style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                    >
                      {ed.language === 'el' ? 'NA28 · Griechisch' : 'Deutsch'}
                    </span>
                    <span className="text-sm font-semibold truncate" style={{ color: 'var(--ink)' }}>
                      {ed.title}
                    </span>
                    {ed.sourceLabel && (
                      <span className="text-xs flex-shrink-0" style={{ color: 'var(--muted)' }}>
                        ({ed.sourceLabel})
                      </span>
                    )}
                  </div>
                  <span
                    className="inline-flex items-center gap-1 text-xs font-medium flex-shrink-0"
                    style={{ color: 'var(--accent)' }}
                  >
                    Vers öffnen
                    <ArrowRight size={13} />
                  </span>
                </div>
                {ed.verseText && (
                  <p
                    className="text-sm leading-relaxed line-clamp-3"
                    style={{
                      color: 'var(--ink)',
                      fontFamily: ed.language === 'el' ? 'var(--font-greek), serif' : undefined,
                    }}
                  >
                    {ed.verseText}
                  </p>
                )}
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Case C: Fallback when book or exact verse is missing */}
      {parsed && exactEditions.length === 0 && (
        <section
          className="rounded-2xl p-4 flex flex-col gap-3"
          style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
        >
          <div className="flex items-start gap-2.5">
            <BookOpen size={18} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
                {bookOnlyEditions.length > 0
                  ? `${parsed.display} nicht im vorhandenen Auszug gefunden`
                  : `${parsed.bookName} ist noch nicht als Bibeltext-Nugget hinterlegt`}
              </h2>
              <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--muted)' }}>
                {bookOnlyEditions.length > 0
                  ? `Für ${parsed.bookName} gibt es zwar ein Bibel-Nugget, aber Vers ${parsed.chapter},${parsed.verse} kommt darin nicht vor (evtl. nur ein Teilauszug oder andere Verszählung).`
                  : `Du kannst das Buch ${parsed.bookName} (z. B. Elberfelder oder NA28) über „Neu“ importieren — danach springt /bible?ref=${parsed.display} direkt an die exakte Stelle.`}
              </p>
            </div>
          </div>

          {bookOnlyEditions.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {bookOnlyEditions.map(ed => (
                <Link
                  key={ed.nuggetId}
                  href={`/nugget/${ed.nuggetId}`}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl"
                  style={{ background: 'var(--bg)', color: 'var(--ink)', border: '1px solid var(--border)' }}
                >
                  <span>{ed.language === 'el' ? 'NA28' : 'DE'}</span>
                  <span>· {ed.title} trotzdem öffnen</span>
                  <ArrowRight size={13} />
                </Link>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            <Link
              href={`/search?q=${encodeURIComponent(parsed.display)}`}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl"
              style={{ background: 'var(--accent)', color: '#fff' }}
            >
              In Wissenssuche suchen
              <ArrowRight size={13} />
            </Link>
            <Link
              href="/add"
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl"
              style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
            >
              <Plus size={13} />
              Bibeltext importieren
            </Link>
          </div>
        </section>
      )}

      {/* Related study nuggets mentioning this passage (shown in chooser & fallback modes) */}
      {resolved && resolved.relatedStudyNuggets.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--ink)' }}>
            <FileText size={15} style={{ color: 'var(--accent)' }} />
            Studien-Nuggets zu {parsed?.display}
          </h2>
          <div className="flex flex-col gap-2">
            {resolved.relatedStudyNuggets.map(hit => (
              <Link
                key={hit.id}
                href={`/nugget/${hit.id}`}
                className="rounded-2xl p-3.5 flex flex-col gap-1 transition-opacity hover:opacity-85"
                style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium truncate" style={{ color: 'var(--ink)' }}>
                    {hit.title}
                  </span>
                  <span
                    className="text-[10px] font-semibold px-2 py-0.5 rounded-full flex-shrink-0"
                    style={
                      hit.exactVerseMatch
                        ? { background: 'var(--accent-tint)', color: 'var(--accent)' }
                        : { background: 'var(--bg)', color: 'var(--muted)', border: '1px solid var(--border)' }
                    }
                  >
                    {hit.exactVerseMatch ? 'Exakte Stelle' : 'Selbes Kapitel'}
                  </span>
                </div>
                {hit.snippet && (
                  <p className="text-xs leading-relaxed line-clamp-2" style={{ color: 'var(--muted)' }}>
                    {hit.snippet}
                  </p>
                )}
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Available Bible books inventory (DE & NA28 quick links) */}
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
            Verfügbare Bibelbücher ({availableBooks.length})
          </h2>
          <span className="text-xs" style={{ color: 'var(--muted)' }}>
            DE · NA28
          </span>
        </div>

        {availableBooks.length === 0 ? (
          <div
            className="rounded-2xl p-4 text-xs"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--muted)' }}
          >
            Noch keine Bibeltext-Nuggets mit Versmarkern vorhanden. Importiere ein Buch über{' '}
            <Link href="/add" className="underline" style={{ color: 'var(--accent)' }}>
              Neu
            </Link>
            .
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {availableBooks.map(book => {
              const isHighlighted = parsed?.bookKey === book.bookKey
              return (
                <div
                  key={book.bookKey}
                  className="rounded-xl px-3 py-2.5 flex items-center justify-between gap-2"
                  style={{
                    background: 'var(--surface)',
                    border: isHighlighted ? '1px solid var(--accent)' : '1px solid var(--border)',
                  }}
                >
                  <span className="text-sm font-medium truncate" style={{ color: 'var(--ink)' }}>
                    {book.bookName}
                  </span>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {book.de && (
                      <Link
                        href={`/nugget/${book.de.id}`}
                        title={book.de.title}
                        className="text-[11px] font-semibold px-2.5 py-1 rounded-lg transition-opacity hover:opacity-80"
                        style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                      >
                        DE
                      </Link>
                    )}
                    {book.el && (
                      <Link
                        href={`/nugget/${book.el.id}`}
                        title={book.el.title}
                        className="text-[11px] font-semibold px-2.5 py-1 rounded-lg transition-opacity hover:opacity-80"
                        style={{ background: 'var(--bg)', color: 'var(--ink)', border: '1px solid var(--border)' }}
                      >
                        NA28
                      </Link>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </main>
  )
}
