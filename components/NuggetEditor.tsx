'use client'

import { useEditor, EditorContent, type Editor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import { TableKit } from '@tiptap/extension-table'
import { selectionCell, findTable, TableMap } from '@tiptap/pm/tables'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bold, Italic, MessageSquarePlus, Sparkles, Link2, Share2, Check, ArrowLeft, Radar,
  Table2, Rows3, Columns3, TableCellsMerge, Trash2,
  AlignLeft, AlignCenter, AlignRight,
} from 'lucide-react'
import { marked } from 'marked'
import { normalizeToHtml, sanitizeHtml } from '@/lib/content'
import CssVarHighlight from './CssVarHighlight'
import CssVarUnderline from './CssVarUnderline'
import VerseMarker from './VerseMarker'
import MermaidCodeBlock from './MermaidCodeBlock'
import AiReworkPopup from './AiReworkPopup'
import {
  HIGHLIGHT_PALETTE, UNDERLINE_PALETTE,
  markLabel, hasMarkLabel, defaultShortMarkLabel,
  type MarkKind, type MarkScheme,
} from '@/lib/marking'
import { findQuoteOffsetInSelection } from '@/lib/markCoach'

/** Payload passed to the reading-view AI "Markier-Coach" when the user selects a passage. */
export interface MarkCoachTarget {
  selectedText: string
  surroundingText: string
  from: number
  to: number
  /** Programmatically apply a suggested Highlight or Underline inside the captured selection range. */
  applyMark: (quote: string, kind: MarkKind, color: string) => boolean
}

interface NuggetEditorProps {
  /** Current content as HTML (canonical format). */
  value: string
  /** Called with the new HTML whenever the document changes (omit for read-only). */
  onChange?: (html: string) => void
  /**
   * Called once with the editor's own serialization of the initial `value`, as soon
   * as the editor is created. Lets callers establish a save baseline that accounts for
   * Tiptap's HTML normalization (the re-serialized form differs from the stored HTML).
   */
  onReady?: (html: string) => void
  /** Placeholder shown while the editor is empty. */
  placeholder?: string
  /** Whether the content can be edited. Defaults to true. */
  editable?: boolean
  /** Opt-in: show a "rework with AI" action in the selection menu (edit view). */
  enableAiRework?: boolean
  /**
   * Opt-in: show a "comment" action in the selection menu (reading view). The
   * handler reads the live DOM selection itself (the single view tracks it via
   * selectionchange); afterwards the editor selection is collapsed so the menu
   * closes.
   */
  onComment?: () => void
  /**
   * Opt-in: show a "Naheliegendes" action in the selection menu (reading
   * view) — Spinnennetz Stufe 2. Reads the caller's own tracked selection,
   * same pattern as onComment. Placed in ROW 1 (highlight swatches), not row
   * 2 (underline swatches) — row 2 already sits at ~337px/375px with
   * Kommentar+Link, no headroom left; row 1 carries no action buttons yet.
   */
  onNearby?: () => void
  /**
   * Opt-in: show a contextual "✨ Markier-Coach" action below the swatch rows
   * (owner reading view only) for Training-on-the-Job colour/style advice with
   * 1-click application back into ProseMirror.
   */
  onMarkCoach?: (target: MarkCoachTarget) => void
  /**
   * false hides BOTH swatch rows — used by Peek-Tabs (Spinnennetz Stufe 2),
   * which are read + reference-jump only, no marking/highlighting a nugget
   * you only opened to look something up. Default true, no behavior change
   * for any existing call site.
   */
  enableMarking?: boolean
  /**
   * Opt-in: show a "copy link to this spot" action in the selection menu
   * (reading view). Both handlers read the live DOM selection themselves (same
   * pattern as onComment); passing either one turns the link button on, and the
   * button opens a labelled chooser for the two flavours — which one is right
   * depends on where the link is going, and the icons alone can't say that:
   *   internal — pasted into another nugget, to branch one note off another.
   *   external — shared outside the app (Reminders, Kalender, chat, mail).
   *
   * Unlike onComment, the selection is NOT collapsed afterward — there's no
   * sheet to open as confirmation, so `linkCopiedKind` flips the chosen entry
   * to a check mark in place while the menu stays open.
   */
  onCopyInternalLink?: () => void
  onCopyExternalLink?: () => void
  /** Which flavour was just copied, if any (see above). */
  linkCopiedKind?: 'internal' | 'external' | null
  /**
   * Per-nugget colour meanings (lib/marking.ts). Named colours show their name
   * as a mini label under the swatch (iOS has no hover tooltips).
   */
  markScheme?: MarkScheme
  /**
   * Opt-in: render ```mermaid code blocks as diagrams (single reading view).
   * Off by default so the edit view and card previews keep the editable code.
   */
  renderMermaid?: boolean
}

/**
 * Convert the AI's result into editor content for insertion. A single block
 * stays inline (so replacing mid-sentence doesn't split the paragraph);
 * blank-line-separated blocks become paragraphs. Each block is parsed as
 * INLINE Markdown (marked.parseInline, not the full block parser — a block
 * parse would wrap even a single-sentence replacement in its own <p>,
 * splitting the surrounding paragraph) so the model's bold/italic/link
 * Markdown renders instead of showing as literal syntax, then sanitized since
 * marked itself does no sanitizing. Single newlines become <br>.
 */
function reworkToContent(text: string): string {
  const parseInline = (s: string) =>
    sanitizeHtml(marked.parseInline(s, { breaks: true, async: false }) as string)
  const blocks = text.split(/\n{2,}/).map(b => b.trim()).filter(Boolean)
  if (blocks.length <= 1) return parseInline(blocks[0] ?? '')
  return blocks.map(b => `<p>${parseInline(b)}</p>`).join('')
}

/**
 * A GFM table delimiter row (e.g. `|---|:--:|--:|` or `---|---`) — the line
 * of dashes/colons under a table's header row. Requires at least one `|`
 * between two dash segments so a plain `---` horizontal rule / setext
 * heading underline is never mistaken for one; this is the most specific
 * signal a pasted table has, since (unlike the header/body rows) prose
 * essentially never produces a line shaped like this by accident. It's what
 * `marked` itself requires to recognize a table, so this alone predicts
 * whether normalizeToHtml would actually render one — no separate check
 * for a leading `|` on other rows is needed, and it also catches the GFM
 * variant without outer pipes (`Col A | Col B` header, no leading `|`).
 */
const TABLE_DELIMITER_RE = /^[ \t]{0,3}\|?[ \t]*:?-+:?[ \t]*\|[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/m

/**
 * Heuristic: does pasted plain text look like block-level Markdown?
 * Inline-only markdown (**bold**, *italic*) is left to Tiptap's built-in
 * bold/italic paste rules; we only take over when block syntax (headings,
 * blockquotes, lists, code fences, tables) would otherwise land as literal
 * text. Requires a multi-line paste so a fragment like "5. Mose" pasted into
 * a sentence is never mistaken for an ordered list.
 */
function looksLikeMarkdownBlocks(text: string): boolean {
  if (!text.includes('\n')) return false
  return /^\s{0,3}(#{1,6}\s|>\s|[-*+]\s|\d+[.)]\s|```)/m.test(text) || TABLE_DELIMITER_RE.test(text)
}

/**
 * Shared Tiptap rich-text editor for nuggets.
 *
 * The canonical content format is HTML (stored in `contentHtml`); Markdown is only
 * derived server-side as a projection for the AI. This component reads and emits HTML.
 * Multi-color highlights live as a Highlight mark in the same document model, so the
 * editing view and the read-only reading view (`editable={false}`) render them identically.
 */
export default function NuggetEditor({
  value,
  onChange,
  onReady,
  placeholder,
  editable = true,
  enableAiRework = false,
  onComment,
  onNearby,
  onMarkCoach,
  enableMarking = true,
  onCopyInternalLink,
  onCopyExternalLink,
  linkCopiedKind = null,
  markScheme = {},
  renderMermaid = false,
}: NuggetEditorProps) {
  // The selected passage handed to the AI rework popup (null = popup closed).
  const [reworkText, setReworkText] = useState<string | null>(null)
  // The document range the popup's result will replace. Captured when the popup
  // opens, because focusing the popup's inputs drops the visible DOM selection —
  // ProseMirror keeps its state, but we replace by explicit range to be safe.
  const reworkRange = useRef<{ from: number; to: number } | null>(null)
  // Selection menu showing the internal/external link chooser instead of its
  // swatch rows (reading view only — see the render for why it is a swap).
  const [linkMenuOpen, setLinkMenuOpen] = useState(false)
  // Lets handlePaste (captured once by useEditor) reach the live editor instance.
  const editorRef = useRef<Editor | null>(null)
  const editor = useEditor({
    // Avoid SSR hydration mismatch in the Next.js App Router.
    immediatelyRender: false,
    // Tiptap v3 only rerenders this component on document-changing transactions
    // by default. The table toolbar (isActive('table')) and column-alignment
    // buttons (activeColumnAlign) depend on the SELECTION, not the document —
    // without this, clicking into an already-existing table doesn't update
    // them (only typing does, since that's a content change that happens to
    // trigger onUpdate). New tables looked fine only because inserting one is
    // itself a content change.
    shouldRerenderOnTransaction: true,
    editable,
    extensions: [
      // StarterKit (v3) already bundles the Link extension — configure it here
      // instead of adding a second one (that caused a "duplicate extension" warn
      // and made link behaviour ambiguous). openOnClick is off so the reading
      // view can intercept clicks itself; linkOnPaste/autolink turn a pasted
      // bookmark/highlight deep-link URL into a clickable <a>.
      StarterKit.configure({
        link: { openOnClick: false, linkOnPaste: true, autolink: true },
        // StarterKit (v3) also bundles Underline — disabled because our
        // CssVarUnderline (colour via data-color) replaces it; two copies of
        // the same mark would trigger the duplicate-extension warning.
        underline: false,
        // Same pattern for CodeBlock: replaced by MermaidCodeBlock below
        // (identical document model, adds diagram rendering in the reading view).
        codeBlock: false,
      }),
      MermaidCodeBlock.configure({ renderDiagram: renderMermaid }),
      // Bundles Table/TableRow/TableHeader/TableCell in one extension. Column
      // drag-resize (edit view only in practice — the reading view is never
      // editable, so no resize handles render there); the resulting per-column
      // width lives in a <colgroup>, which survives the sanitize/Markdown
      // round-trip untouched (dropped only by the GFM table rule, which
      // doesn't model column widths).
      TableKit.configure({ table: { resizable: true } }),
      CssVarHighlight.configure({ multicolor: true }),
      CssVarUnderline,
      // Bible verse markers — MUST stay registered: Tiptap's schema is an
      // allowlist, and even the read-only reader re-serializes for the
      // highlight save, which would erase unregistered <sup data-verse> atoms.
      VerseMarker,
      Placeholder.configure({ placeholder: placeholder ?? 'Schreibe dein Nugget…' }),
    ],
    content: value,
    editorProps: {
      // Markdown pasted as plain text (e.g. via a chat app's copy button) used
      // to land literally: Tiptap only parses HTML on paste, and its built-in
      // bold/italic paste rules made the result look half-converted. Route
      // block-level markdown through the same marked+sanitize pipeline the
      // add form uses. Clipboard HTML keeps native handling untouched.
      handlePaste: (_view, event) => {
        const clipboard = event.clipboardData
        if (!clipboard || clipboard.getData('text/html').trim()) return false
        const text = clipboard.getData('text/plain')
        if (!text || !looksLikeMarkdownBlocks(text)) return false
        editorRef.current?.chain().focus().insertContent(normalizeToHtml(text)).run()
        return true
      },
    },
    // Report the normalized baseline so callers can detect real edits vs. mount-time
    // re-serialization (see NuggetCard's no-op-save suppression).
    onCreate: ({ editor }) => onReady?.(editor.getHTML()),
    onUpdate: ({ editor }) => onChange?.(editor.getHTML()),
  })

  // Keep the paste handler's editor reference current.
  useEffect(() => {
    editorRef.current = editor
  }, [editor])

  // Keep the editor in sync when the value is replaced from the outside
  // (e.g. after the nugget finishes loading), without clobbering user typing.
  useEffect(() => {
    if (!editor) return
    if (value !== editor.getHTML()) {
      editor.commands.setContent(value, { emitUpdate: false })
    }
  }, [value, editor])

  // Reflect prop changes to the editable state.
  useEffect(() => {
    editor?.setEditable(editable)
  }, [editable, editor])

  /**
   * Apply a highlight colour to the current selection. In the read-only reading
   * view we skip `.focus()` so the browser's text selection isn't dropped before
   * the mark is applied.
   */
  const applyHighlight = (colorName: string) => {
    if (!editor) return
    const chain = editor.chain()
    if (editor.isEditable) chain.focus()
    chain.setHighlight({ color: colorName }).run()
  }

  /**
   * Apply a coloured underline to the current selection. Same focus rule as
   * applyHighlight. Uses setMark directly because the stock setUnderline
   * command takes no attributes.
   */
  const applyUnderline = (colorName: string) => {
    if (!editor) return
    const chain = editor.chain()
    if (editor.isEditable) chain.focus()
    chain.setMark('underline', { color: colorName }).run()
  }

  /** Remove both marking styles (highlight + underline) from the selection. */
  const removeMarks = () => {
    if (!editor) return
    const chain = editor.chain()
    if (editor.isEditable) chain.focus()
    chain.unsetHighlight().unsetUnderline().run()
  }

  /**
   * Toggle bold/italic on the selection. Edit-view only — unlike the colour
   * marks these change the document structure itself, and there's no
   * keyboard shortcut fallback on iOS (no Cmd+B without a physical keyboard).
   */
  const toggleBold = () => editor?.chain().focus().toggleBold().run()
  const toggleItalic = () => editor?.chain().focus().toggleItalic().run()

  /**
   * Hand the current selection to the comment handler (reading view only),
   * then collapse the editor selection so the BubbleMenu closes. The DOM
   * selection is cleared too — the caller has already captured it.
   */
  const commentSelection = () => {
    if (!editor || !onComment) return
    const { to } = editor.state.selection
    onComment()
    editor.chain().setTextSelection(to).run()
    window.getSelection()?.removeAllRanges()
  }

  /**
   * Hand the current selection to the "Naheliegendes" handler (reading view
   * only, Spinnennetz Stufe 2), then collapse — same shape as commentSelection,
   * the search has been triggered and the view is about to switch to the
   * results tab, so nothing is served by leaving the BubbleMenu open.
   */
  const triggerNearby = () => {
    if (!editor || !onNearby) return
    const { to } = editor.state.selection
    onNearby()
    editor.chain().setTextSelection(to).run()
    window.getSelection()?.removeAllRanges()
  }

  /**
   * Launch the contextual "Markier-Coach" for the current selection. Captures
   * the ProseMirror range `{ from, to }` plus surrounding context and supplies
   * a safe `applyMark(quote, kind, color)` closure that maps any exact substring
   * back to ProseMirror positions (handling `<sup data-verse>` atoms cleanly).
   */
  const triggerMarkCoach = () => {
    if (!editor || !onMarkCoach) return
    const { from, to } = editor.state.selection
    if (from === to) return
    const doc = editor.state.doc
    const selectedText = doc.textBetween(from, to, ' ').trim()
    if (!selectedText) return
    const ctxFrom = Math.max(1, from - 260)
    const ctxTo = Math.min(doc.content.size, to + 260)
    const surroundingText = doc.textBetween(ctxFrom, ctxTo, ' ').trim()

    const applyMark = (quote: string, kind: MarkKind, color: string): boolean => {
      const liveEditor = editorRef.current
      if (!liveEditor) return false
      const liveDoc = liveEditor.state.doc
      const safeFrom = Math.max(0, Math.min(from, liveDoc.content.size))
      const safeTo = Math.max(safeFrom, Math.min(to, liveDoc.content.size))

      // Build a char-to-ProseMirror-position map over every text node inside [safeFrom, safeTo]
      const chars: string[] = []
      const pmPositions: number[] = []
      let lastBlockParent: unknown = null
      liveDoc.nodesBetween(safeFrom, safeTo, (node, pos, parent) => {
        if (!node.isText || !node.text) return
        if (lastBlockParent !== null && parent !== lastBlockParent && chars.length > 0 && chars[chars.length - 1] !== ' ') {
          chars.push(' ')
          pmPositions.push(pos)
        }
        lastBlockParent = parent
        const startOffset = Math.max(0, safeFrom - pos)
        const endOffset = Math.min(node.text.length, safeTo - pos)
        for (let i = startOffset; i < endOffset; i++) {
          chars.push(node.text[i])
          pmPositions.push(pos + i)
        }
      })

      const rangeText = chars.join('')
      const found = findQuoteOffsetInSelection(rangeText, quote)
      if (!found || found.end <= found.start) return false
      const pmFrom = pmPositions[found.start]
      const pmLast = pmPositions[found.end - 1]
      if (pmFrom === undefined || pmLast === undefined) return false
      const pmTo = pmLast + 1

      const chain = liveEditor.chain().setTextSelection({ from: pmFrom, to: pmTo })
      if (kind === 'hl') {
        chain.setHighlight({ color })
      } else {
        chain.setMark('underline', { color })
      }
      chain.setTextSelection(pmTo).run()
      return true
    }

    onMarkCoach({ selectedText, surroundingText, from, to, applyMark })
    editor.chain().setTextSelection(to).run()
    window.getSelection()?.removeAllRanges()
  }

  /** Whether the selection menu offers deep links at all (reading view). */
  const hasLinkActions = Boolean(onCopyInternalLink || onCopyExternalLink)

  // A new selection always starts the menu back on its swatch rows: a chooser
  // left open from the previous selection would copy a link for whatever is
  // selected NOW, which is not what the open panel appears to promise.
  useEffect(() => {
    if (!editor) return
    const reset = () => setLinkMenuOpen(false)
    editor.on('selectionUpdate', reset)
    return () => { editor.off('selectionUpdate', reset) }
  }, [editor])

  /** Open the AI rework popup for the current selection (edit view only). */
  const openRework = () => {
    if (!editor) return
    const { from, to } = editor.state.selection
    if (from === to) return
    const text = editor.state.doc.textBetween(from, to, '\n').trim()
    if (!text) return
    reworkRange.current = { from, to }
    setReworkText(text)
  }

  /** Accept the AI result: replace the captured range with it, then close. */
  const applyRework = (newText: string) => {
    const range = reworkRange.current
    if (editor && range) {
      editor.chain().focus().insertContentAt(range, reworkToContent(newText)).run()
    }
    reworkRange.current = null
    setReworkText(null)
  }

  /**
   * Table structure toolbar (edit view only, always visible above the editor —
   * unlike the marking/comment actions above, these aren't selection-bound: an
   * empty cursor position is enough to insert a table or grow the current one).
   * Nested tables aren't in the schema, so "insert" only shows outside a table;
   * once the cursor is inside one, row/column/delete actions take its place.
   */
  const insertTable = () => editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
  const addColumn = () => editor?.chain().focus().addColumnAfter().run()
  const deleteColumn = () => editor?.chain().focus().deleteColumn().run()
  const addRow = () => editor?.chain().focus().addRowAfter().run()
  const deleteRow = () => editor?.chain().focus().deleteRow().run()
  const mergeOrSplitCells = () => editor?.chain().focus().mergeOrSplit().run()
  const deleteTable = () => editor?.chain().focus().deleteTable().run()

  /**
   * Align a whole column (not just the active cell) — matches the GFM mental
   * model of column alignment. Builds a CellSelection spanning the current
   * column's top-to-bottom cells, then setCellAttribute applies to every cell
   * in that selection (prosemirror-tables' setCellAttr loops a CellSelection).
   * Collapses back to a normal cursor afterwards so the CellSelection wash
   * doesn't linger and typing resumes normally.
   */
  const alignColumn = (align: 'left' | 'center' | 'right') => {
    if (!editor) return
    const { state } = editor
    const table = findTable(state.selection.$from)
    if (!table) return
    const map = TableMap.get(table.node)
    const col = map.colCount(selectionCell(state).pos - table.start)
    const anchorCell = table.start + map.map[col]
    const headCell = table.start + map.map[(map.height - 1) * map.width + col]
    editor.chain().focus()
      .setCellSelection({ anchorCell, headCell })
      .setCellAttribute('align', align)
      .setTextSelection(anchorCell + 1)
      .run()
  }

  // Active cell can be a header or a regular cell — read whichever is active
  // to highlight the matching alignment button.
  const activeColumnAlign = editor?.isActive('tableHeader')
    ? editor.getAttributes('tableHeader').align
    : editor?.getAttributes('tableCell').align

  /**
   * BubbleMenu re-dispatches a transaction whenever appendTo/getReferencedVirtualElement/
   * options/shouldShow change identity (see its updateOptions effect). With
   * shouldRerenderOnTransaction (needed so the table toolbar reacts to plain
   * cursor moves, not just content edits), a fresh inline object/function on
   * every render fed straight back into another transaction — an infinite
   * render loop ("Maximum update depth exceeded"). These must stay referentially
   * stable across renders.
   */
  const bubbleMenuAppendTo = useCallback(() => document.body, [])
  const bubbleMenuVirtualElement = useCallback(() => {
    // Spinnennetz Stufe 2 added a SECOND sticky bar (TabBar, above the
    // page's own action bar whenever it's visible) — `querySelector('.sticky')`
    // used to grab whichever one happened to be first in the DOM (TabBar,
    // since it's rendered by app/layout.tsx before the page content), pinning
    // the menu too high and letting the action bar visually cover it. Taking
    // the LOWEST bottom edge among every `.sticky` element is correct
    // regardless of how many are currently stacked (0, 1, or 2).
    let top = 8
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.sticky').forEach(bar => {
        const bottom = bar.getBoundingClientRect().bottom
        if (bottom > top) top = bottom
      })
    }
    const x = (typeof window !== 'undefined' ? window.innerWidth : 360) / 2
    return { getBoundingClientRect: () => new DOMRect(x, top, 0, 0) }
  }, [])
  const bubbleMenuOptions = useMemo(
    () => ({ placement: 'bottom' as const, offset: 8, flip: false, shift: true }),
    []
  )
  const bubbleMenuShouldShow = useCallback(
    ({ from, to }: { from: number; to: number }) => from !== to,
    []
  )

  return (
    <div className={`tiptap-editor nugget-content${editable ? '' : ' tiptap-readonly'}`}>
      {editor && (
        <BubbleMenu
          editor={editor}
          // Append to document.body instead of Tiptap's default (a sibling of
          // the ProseMirror DOM, i.e. INSIDE contentRef in the reading view).
          // The single view's anchor-context builders (bookmarks/comments/
          // external links) walk a Range bounded by contentRef's end — with
          // the default placement, an open menu's own text (e.g. the "✕"
          // remove button) could leak into a quote's captured prefix/suffix.
          appendTo={bubbleMenuAppendTo}
          // Pin the menu just UNDER the sticky top bar instead of next to the
          // selection. iOS's native selection callout hugs the selection (and
          // can't be read — it's a UIKit overlay, not in the DOM), so anchoring
          // ours to a fixed spot at the top keeps the two from ever colliding,
          // wherever the selection is. The reference is a zero-size virtual point
          // at the bottom edge of the sticky header (`.sticky`, present in the
          // read + edit views; fallback near the top otherwise).
          getReferencedVirtualElement={bubbleMenuVirtualElement}
          options={bubbleMenuOptions}
          // Show on any non-empty selection — highlighting works in the read-only
          // reading view too (programmatic mark commands run even when editable=false).
          shouldShow={bubbleMenuShouldShow}
        >
          <div className="highlight-menu">
            {linkMenuOpen ? (
              /* The chooser REPLACES the swatch rows instead of adding a third
                 action button: the underline row already measures ~337px of a
                 375px iPhone (see the budget comment on .swatch-label in
                 globals.css), and only full-width labelled entries can say which
                 link is which — as icons the two are indistinguishable. Safe as
                 a content swap because the menu is pinned to a fixed point under
                 the sticky bar rather than to the selection, so nothing shifts
                 under the finger. */
              <>
                {onCopyInternalLink && (
                  <button type="button" className="link-choice" onClick={onCopyInternalLink}>
                    {linkCopiedKind === 'internal' ? <Check size={18} /> : <Link2 size={18} />}
                    <span>In ein Nugget einfügen</span>
                  </button>
                )}
                {onCopyExternalLink && (
                  <button type="button" className="link-choice" onClick={onCopyExternalLink}>
                    {linkCopiedKind === 'external' ? <Check size={18} /> : <Share2 size={18} />}
                    <span>Extern teilen (Kurzlink)</span>
                  </button>
                )}
                <button
                  type="button"
                  className="link-choice is-back"
                  onClick={() => setLinkMenuOpen(false)}
                >
                  <ArrowLeft size={18} />
                  <span>Zurück</span>
                </button>
              </>
            ) : (<>
            {/* Bold/Italic toggle — edit view only. No colour-mark keyboard-shortcut
                fallback exists on iOS (no Cmd+B without a physical keyboard), so this
                is the only way to remove bold/italic there. */}
            {editor.isEditable && (
              <div className="highlight-menu-row">
                <button
                  type="button"
                  className={`format-toggle${editor.isActive('bold') ? ' is-active' : ''}`}
                  aria-label="Fett"
                  aria-pressed={editor.isActive('bold')}
                  title="Fett"
                  onClick={toggleBold}
                >
                  <Bold size={16} />
                </button>
                <button
                  type="button"
                  className={`format-toggle${editor.isActive('italic') ? ' is-active' : ''}`}
                  aria-label="Kursiv"
                  aria-pressed={editor.isActive('italic')}
                  title="Kursiv"
                  onClick={toggleItalic}
                >
                  <Italic size={16} />
                </button>
              </div>
            )}
            {/* Custom colour names show as a mini label under the swatch. When a
                row has at least one name, EVERY cell in it gets a label slot
                (blank if unnamed) so all swatches keep the same baseline. */}
            {/* Row 1: highlight (background) colours + remove-both, PLUS the
                "Naheliegendes" action (Spinnennetz Stufe 2) — placed here
                rather than row 2 because row 2 already sits at ~337px/375px
                with Kommentar+Link (see globals.css), no headroom left; row 1
                had none of that. enableMarking=false (Peek-Tabs) hides the
                colour swatches but NOT this action — a peek tab can still
                chain into a fresh search. */}
            <div className="highlight-menu-row">
              {enableMarking && HIGHLIGHT_PALETTE.map((color) => {
                const named = hasMarkLabel(markScheme, 'hl', color.name)
                const shortLabel = named
                  ? markLabel(markScheme, 'hl', color.name)
                  : defaultShortMarkLabel('hl', color.name)
                return (
                  <div key={color.name} className="swatch-cell">
                    <button
                      type="button"
                      className="highlight-swatch"
                      style={{ background: color.cssVar }}
                      aria-label={`Markieren: ${shortLabel}`}
                      title={shortLabel}
                      onClick={() => applyHighlight(color.name)}
                    />
                    <span className="swatch-label">{shortLabel}</span>
                  </div>
                )
              })}
              {enableMarking && (
                <div className="swatch-cell">
                  <button
                    type="button"
                    className="highlight-remove"
                    aria-label="Markierung entfernen"
                    title="Markierung entfernen"
                    onClick={removeMarks}
                  >
                    ✕
                  </button>
                  <span className="swatch-label">{'\u00a0'}</span>
                </div>
              )}
              {onNearby && (
                <div className="swatch-cell">
                  <button
                    type="button"
                    className="highlight-ai"
                    aria-label="Naheliegendes"
                    title="Naheliegendes"
                    onClick={triggerNearby}
                  >
                    <Radar size={22} />
                  </button>
                  <span className="swatch-label">{'\u00a0'}</span>
                </div>
              )}
            </div>
            {/* Row 2: underline colours (swatch = thick colour bar at the base). */}
            <div className="highlight-menu-row">
              {enableMarking && UNDERLINE_PALETTE.map((color) => {
                const named = hasMarkLabel(markScheme, 'ul', color.name)
                const shortLabel = named
                  ? markLabel(markScheme, 'ul', color.name)
                  : defaultShortMarkLabel('ul', color.name)
                return (
                  <div key={color.name} className="swatch-cell">
                    <button
                      type="button"
                      className="underline-swatch"
                      style={{ boxShadow: `inset 0 -0.34rem 0 ${color.cssVar}` }}
                      aria-label={`Unterstreichen: ${shortLabel}`}
                      title={shortLabel}
                      onClick={() => applyUnderline(color.name)}
                    />
                    <span className="swatch-label">{shortLabel}</span>
                  </div>
                )
              })}
              {/* Reading view only: attach a margin comment to the selection. */}
              {onComment && (
                <div className="swatch-cell">
                  <button
                    type="button"
                    className="highlight-ai"
                    aria-label="Kommentar hinzufügen"
                    title="Kommentar hinzufügen"
                    onClick={commentSelection}
                  >
                    <MessageSquarePlus size={22} />
                  </button>
                  <span className="swatch-label">{'\u00a0'}</span>
                </div>
              )}
              {/* Reading view only: copy a link to the selected spot. Works on
                  ANY selection — no highlight or bookmark needed first, which is
                  what makes branching one nugget off another cheap. */}
              {hasLinkActions && (
                <div className="swatch-cell">
                  <button
                    type="button"
                    className="highlight-ai"
                    aria-label="Link zu dieser Stelle kopieren"
                    title="Link zu dieser Stelle kopieren"
                    onClick={() => setLinkMenuOpen(true)}
                  >
                    {linkCopiedKind ? <Check size={22} /> : <Link2 size={22} />}
                  </button>
                  <span className="swatch-label">{'\u00a0'}</span>
                </div>
              )}
              {/* Edit view only: rework the selected passage with the AI. */}
              {enableAiRework && editor.isEditable && (
                <div className="swatch-cell">
                  <button
                    type="button"
                    className="highlight-ai"
                    aria-label="Mit KI überarbeiten"
                    title="Mit KI überarbeiten"
                    onClick={openRework}
                  >
                    <Sparkles size={22} />
                  </button>
                  <span className="swatch-label">{'\u00a0'}</span>
                </div>
              )}
            </div>
            {/* Slim full-width footer row (owner reading view): contextual AI Markier-Coach.
                Lives on its own row so the 375px horizontal budget of rows 1 & 2 is untouched. */}
            {enableMarking && onMarkCoach && !editor.isEditable && (
              <button
                type="button"
                className="highlight-coach-btn"
                onClick={triggerMarkCoach}
              >
                <Sparkles size={13} />
                <span>Markier-Coach · KI-Vorschlag für diese Stelle</span>
              </button>
            )}
            </>)}
          </div>
        </BubbleMenu>
      )}
      {editable && editor && (
        <div className="flex flex-wrap items-center gap-1.5 px-1 pb-2">
          {editor.isActive('table') ? (
            <>
              <button
                type="button"
                onClick={addColumn}
                title="Spalte danach einfügen"
                className="flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                <Columns3 size={13} /> Spalte +
              </button>
              <button
                type="button"
                onClick={deleteColumn}
                title="Spalte löschen"
                className="flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                <Columns3 size={13} /> Spalte −
              </button>
              <button
                type="button"
                onClick={addRow}
                title="Zeile danach einfügen"
                className="flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                <Rows3 size={13} /> Zeile +
              </button>
              <button
                type="button"
                onClick={deleteRow}
                title="Zeile löschen"
                className="flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                <Rows3 size={13} /> Zeile −
              </button>
              <button
                type="button"
                onClick={mergeOrSplitCells}
                title="Zellen verbinden / teilen"
                className="flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                <TableCellsMerge size={13} /> Verb./Teilen
              </button>
              <button
                type="button"
                onClick={() => alignColumn('left')}
                title="Spalte linksbündig ausrichten"
                className="flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                style={activeColumnAlign === 'left'
                  ? { color: 'var(--accent)', border: '1px solid var(--accent)' }
                  : { color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                <AlignLeft size={13} /> Links
              </button>
              <button
                type="button"
                onClick={() => alignColumn('center')}
                title="Spalte zentrieren"
                className="flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                style={activeColumnAlign === 'center'
                  ? { color: 'var(--accent)', border: '1px solid var(--accent)' }
                  : { color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                <AlignCenter size={13} /> Mitte
              </button>
              <button
                type="button"
                onClick={() => alignColumn('right')}
                title="Spalte rechtsbündig ausrichten"
                className="flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                style={activeColumnAlign === 'right'
                  ? { color: 'var(--accent)', border: '1px solid var(--accent)' }
                  : { color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                <AlignRight size={13} /> Rechts
              </button>
              <button
                type="button"
                onClick={deleteTable}
                title="Tabelle löschen"
                className="flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                style={{ color: 'var(--act-delete)', border: '1px solid var(--act-delete)' }}
              >
                <Trash2 size={13} /> Tabelle
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={insertTable}
              title="Tabelle einfügen"
              className="flex items-center gap-1 text-xs px-2 py-1 rounded-full"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
            >
              <Table2 size={13} /> Tabelle einfügen
            </button>
          )}
        </div>
      )}
      <EditorContent editor={editor} />
      {reworkText !== null && (
        <AiReworkPopup
          selectedText={reworkText}
          onClose={() => { reworkRange.current = null; setReworkText(null) }}
          onReplace={applyRework}
        />
      )}
    </div>
  )
}
