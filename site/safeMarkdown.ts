import { marked } from 'marked'
import DOMPurify from 'dompurify'

// Renders user-supplied markdown to HTML safe to inject via
// dangerouslySetInnerHTML. marked alone doesn't strip script/handler payloads,
// and notes/work summaries are arbitrary user text, so we always pass through
// DOMPurify before render.
//
// Keep this the single entry point for markdown → HTML.
//
// Pass { tabbableLinks: false } to keep the links out of the Tab order,
// e.g. in a note that isn't selected, so Tab moves from note to note.
//
// Lists re-render every visible note on selection/focus changes, and
// marked + DOMPurify is the expensive part of a row. Cache by exact
// input (bounded, and never for very large texts) so re-renders of
// unchanged notes are a Map hit instead of a re-parse.
const CACHE_LIMIT = 250
const CACHE_MAX_INPUT = 20_000
const renderedCache = new Map<string, string>()

export function renderMarkdown(
  input: string | null | undefined,
  { tabbableLinks = true }: { tabbableLinks?: boolean } = {}
): string {
  if (!input) return ''
  const cacheable = input.length <= CACHE_MAX_INPUT
  const key = cacheable ? `${tabbableLinks ? '1' : '0'}\u0000${input}` : null
  if (key) {
    const hit = renderedCache.get(key)
    if (hit !== undefined) return hit
  }
  // Extractors emit linked images with blank lines inside the link
  // text, which marked renders as a literal bracket pair around
  // the image. Collapse to one line.
  const normalized = input.replace(
    /\[\s*!\[([^\]]*)\]\(([^)]+)\)\s*\]\(([^)]+)\)/g,
    "[![$1]($2)]($3)"
  )
  const raw = marked.parse(normalized, { async: false }) as string
  const html = DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true },
    // Block javascript:, data:, vbscript: URIs in href/src
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|ftp):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  })
  // DOMPurify's output is normalized, so every link opens with "<a ".
  const rendered = tabbableLinks ? html : html.replace(/<a(?=[\s>])/g, '<a tabindex="-1"')
  if (key) {
    if (renderedCache.size >= CACHE_LIMIT) {
      const oldest = renderedCache.keys().next().value
      if (oldest !== undefined) renderedCache.delete(oldest)
    }
    renderedCache.set(key, rendered)
  }
  return rendered
}
