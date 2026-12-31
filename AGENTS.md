<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Nuggets Project Rules & Architectural Invariants

> **Full architectural reference:** Read the relevant sections of `CLAUDE.md` before modifying Tiptap/marking, W3C text-quote anchors, reading themes, nginx/proxy routes, Google Drive/Python tools, or ChatBrain features. Roadmaps live in `docs/chatbrain-plan.md` and `PLAN.md`.

## Stack
Next.js 16 (App Router) · React 19 · TypeScript · Tailwind v4 · Prisma 7 + SQLite (`better-sqlite3`) · Tiptap 3 · Mermaid 11 · Python sidecar (`pymupdf4llm`, optional `mlx-whisper`) · Local LM Studio / Anthropic Claude / Google Gemini.

## Hard Security & Repository Rules
- **Public repository — Secrets boundary:** NEVER read, print, log, or commit `.env`, `DEV_TIPS.md`, API keys, passwords, tokens, or real server/Tailscale addresses.
- **Never `git push`** without explicit user instruction (pushing to `main` triggers production deployment).
- **Access model:** Public reads are intentional for the core reading app, while ALL writes and private/paid endpoints are strictly owner-gated (`lib/auth.ts` + `proxy.ts`):
  - Protected pages: `/add`, `/edit/*`, `/admin`, `/tools`, `/brain`.
  - Protected read/private APIs (exceptions to public-read): `/api/google/*`, `/api/tools/*`, `/api/llm/status`, `/api/llm/local/load`, `/api/inbox*`, `/api/worker/*`.
  - Protected paid/private write APIs: `/api/ask`, `/api/brain/chat`, `/api/brain/transcribe`, `/api/rework`, `/api/rework/document`, `/api/nuggets/[id]/analyze`, `/api/inbox/[id]/apply`, plus all standard `POST`/`PATCH`/`DELETE` routes.
  - **Worker auth:** `Authorization: Bearer <WORKER_API_TOKEN>` (`lib/workerAuth.ts`) is ONLY valid on `/api/inbox*` and `/api/worker/*` — never broaden it.

## Core Architectural Invariants (Do Not Break)
1. **Prisma only:** Never write raw SQL. JSON-backed fields (`tags`, `markScheme`, `dossierMeta`, `refs`, `payload`) must be parsed defensively.
2. **`contentHtml` is canonical & overlays are non-destructive:**
   - Bookmarks, `Annotation`s, `?bm=` deeplinks, glossary tooltips, Bible-ref links, and concept links MUST NOT mutate `contentHtml` or DOM text nodes inside the reading view.
   - All CSS Custom Highlight API rules (`::highlight(...)`) live inline in `app/layout.tsx`, NOT in `app/globals.css` (Tailwind v4 / Lightning CSS rejects `::highlight()`).
   - Every consumer of document markings must use the shared `MARK_SELECTOR` (`'mark, u[data-color]'`) from `lib/marking.ts`.
   - Keep `VerseMarker` (`sup[data-verse]`), `CssVarHighlight`, `CssVarUnderline` (with StarterKit `underline: false`), and `MermaidCodeBlock` (with StarterKit `codeBlock: false`) registered in `NuggetEditor`.
3. **Reading themes (`Weiß` / `Sepia` / `Dunkel`):**
   - Use CSS variables in `app/globals.css` (no hardcoded hex colors in components).
   - Every new color variable MUST define values for all 3 themes inside `@media screen` so print/PDF stays on the light palette.
   - Horizontal overflow clipping (`overflow-x: clip`, never `hidden`) lives on `.app-content-shell` in `app/layout.tsx` rather than `html, body` (keeps `position: fixed` bottom bars pinned on iOS WebKit while preserving `position: sticky` and `window.scrollY`). Do not re-add `viewport.themeColor` (`readingThemeBootScript` owns it).
4. **Language convention:** Code, identifiers, and code comments in **English**; all UI copy and user-facing error messages in **German**.
5. **Behind nginx:** Never rely on `req.nextUrl.origin` or `x-forwarded-proto` for self-redirects — use `siteOrigin(req)` (`lib/googleDrive.ts`). Remember nginx defaults (`client_max_body_size` 1 MB, `proxy_read_timeout` 60 s) when adding upload or slow LLM routes.
6. **LLM & Anthropic rules (`lib/llm.ts`, `lib/anthropic.ts`):**
   - 3-tier Anthropic models: `CLAUDE_MODEL` (`claude-sonnet-5-6`), `CLAUDE_STUDY_MODEL` (`claude-opus-5-6`), `CLAUDE_FAST_MODEL` (`claude-haiku-5-5`).
   - **Never pass `temperature` or forced `tool_choice` (`type: 'tool'` / `'any'`) to Claude 5.x models** (both return HTTP 400). Use native `output_config: { format: { type: 'json_schema', schema } }` (with `additionalProperties: false` on every object) and `parseStructuredOutput()` from `lib/anthropic.ts`.
   - Local LM Studio (`LLM_PROVIDER=auto` → local → anthropic → gemini): never auto-swap large models on 36 GB RAM; default `reasoning_effort` to `'none'` with 55 s interactive failover so reasoning models don't cause nginx 504s.
   - `/api/llm/status` must never expose API keys, tokens, or private Tailscale/LAN hostnames.

## Local Runtime Verification (synced from `.claude/skills/verify/SKILL.md`)
- Kill any existing `next dev` first (`pkill -f "next dev"` — Next 16 refuses a second instance in this dir).
- Start with a throwaway secret so you NEVER touch `.env`:
  ```bash
  SESSION_SECRET=verify-throwaway npm run dev
  ```
- In the browser, authenticate owner actions via:
  ```js
  document.cookie = 'session=verify-throwaway; path=/'
  ```
  then reload. (Without it, reads work but `PATCH` calls silently 401.)
- Note for ProseMirror / Tiptap selection tests: synthetic drag selections do not register reliably — double-click a word instead; wait ~2 s after marking for the 800 ms debounced save to persist.
- Stop `next dev` (`pkill -f "next dev"`) after verification.
