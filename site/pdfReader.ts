// Pure reader logic for the PDF viewer: paging, search matching,
// outline flattening, and the saved reading position. Kept apart
// from Pdf.tsx so it is unit-testable without PDF.js or the DOM.
import type { PdfRect } from './Database'

export function clampPage(page: number, pageCount: number): number {
  if (!Number.isFinite(page)) return 1
  return Math.min(Math.max(1, Math.round(page)), Math.max(1, pageCount))
}

// Typed page box: accepts "12", " 12 ", "p. 12"; rejects junk.
export function parsePageInput(text: string, pageCount: number): number | null {
  const match = String(text).trim().match(/^(?:p\.?\s*)?(\d+)$/i)
  if (!match) return null
  return clampPage(Number(match[1]), pageCount)
}

export function positionKey(pdfId: string): string {
  return `commonplace-pdf-position:${pdfId}`
}

export function parsePosition(raw: string | null, pageCount: number): number {
  if (!raw) return 1
  try {
    const value = JSON.parse(raw)
    const page = typeof value === 'number' ? value : value?.page
    return clampPage(Number(page) || 1, pageCount)
  } catch {
    return clampPage(Number(raw) || 1, pageCount)
  }
}

export function serializePosition(page: number): string {
  return JSON.stringify({ page: Math.max(1, Math.round(page)) })
}

// One extracted text run with its normalized page rect (0-1).
export interface SearchItem {
  str: string
  rect: PdfRect
}

export interface SearchMatch {
  page: number
  rects: PdfRect[]
  snippet: string
}

// Join a page's runs into searchable text. Runs are separated by a
// space unless the run already ends with one; each character range
// remembers its run so a match can be drawn back on the page.
export function buildPageText(items: SearchItem[]): {
  text: string
  spans: Array<{ start: number; end: number; item: SearchItem }>
} {
  let text = ''
  const spans: Array<{ start: number; end: number; item: SearchItem }> = []
  for (const item of items) {
    if (!item.str) continue
    if (text && !text.endsWith(' ') && !item.str.startsWith(' ')) text += ' '
    const start = text.length
    text += item.str
    spans.push({ start, end: text.length, item })
  }
  return { text, spans }
}

// Case-insensitive substring matches on one page. A match spanning
// runs gets one rect per run, narrowed to the matched fraction of
// the run so the flash sits on the words, not the whole line.
export function findMatchesOnPage(
  page: number,
  items: SearchItem[],
  query: string,
): SearchMatch[] {
  const needle = query.trim().toLowerCase()
  if (needle.length < 2) return []
  const { text, spans } = buildPageText(items)
  const haystack = text.toLowerCase()
  const matches: SearchMatch[] = []
  let from = 0
  for (;;) {
    const at = haystack.indexOf(needle, from)
    if (at < 0) break
    const end = at + needle.length
    const rects: PdfRect[] = []
    for (const span of spans) {
      if (span.end <= at || span.start >= end) continue
      const len = Math.max(1, span.end - span.start)
      const x0 = Math.max(0, at - span.start) / len
      const x1 = Math.min(len, end - span.start) / len
      const r = span.item.rect
      rects.push({
        x: r.x + r.w * x0,
        y: r.y,
        w: Math.max(0.004, r.w * (x1 - x0)),
        h: r.h,
      })
    }
    const snippetStart = Math.max(0, at - 40)
    matches.push({
      page,
      rects,
      snippet:
        (snippetStart > 0 ? '…' : '') +
        text.slice(snippetStart, end + 40).trim() +
        (end + 40 < text.length ? '…' : ''),
    })
    from = end
  }
  return matches
}

export interface OutlineEntry {
  title: string
  depth: number
  dest: unknown
}

// PDF.js outlines nest via `items`; flatten for a simple list.
export function flattenOutline(
  items: Array<{ title?: string; dest?: unknown; items?: any[] }> | null,
  depth = 0,
): OutlineEntry[] {
  if (!Array.isArray(items)) return []
  const out: OutlineEntry[] = []
  for (const item of items) {
    if (item?.title) {
      out.push({ title: item.title, depth, dest: item.dest ?? null })
    }
    out.push(...flattenOutline(item?.items ?? null, depth + 1))
  }
  return out
}
