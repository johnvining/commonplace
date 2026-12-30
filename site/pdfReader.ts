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

// Reading position syncs through the server so another device
// resumes in place. This browser keeps a stamped copy in
// localStorage: the fallback when the server write fails, and the
// seed pushed up on first open for positions saved before sync
// existed. Those legacy entries carry no stamp, which reads as
// updatedAt 0 — age unknown, loses to any stamped position.
// Latest stamp wins; the reader never polls, so a position saved
// on another device never yanks this one mid-session — it takes
// effect on next open.
export interface ReadingPosition {
  page: number
  // Epoch milliseconds; 0 = age unknown (pre-sync local entry).
  updatedAt: number
  // Exact spot within the page (0-1 of page height below the
  // toolbar line), local only: refresh lands mid-page where he
  // was, not at the page top. The server keeps the page.
  fraction?: number
}

export function parseStoredPosition(
  raw: string | null,
  pageCount: number,
): ReadingPosition | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw)
    const page = typeof value === 'number' ? value : value?.page
    if (!Number.isFinite(Number(page))) return null
    const updatedAt = Number(value?.updatedAt)
    const fraction = Number(value?.fraction)
    return {
      page: clampPage(Number(page) || 1, pageCount),
      updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0,
      ...(Number.isFinite(fraction)
        ? { fraction: Math.min(1, Math.max(0, fraction)) }
        : {}),
    }
  } catch {
    const page = Number(raw)
    return Number.isFinite(page) && page >= 1
      ? { page: clampPage(page, pageCount), updatedAt: 0 }
      : null
  }
}

export function parsePosition(raw: string | null, pageCount: number): number {
  return parseStoredPosition(raw, pageCount)?.page ?? 1
}

export function serializePosition(
  page: number,
  updatedAt: number = Date.now(),
  fraction?: number,
): string {
  return JSON.stringify({
    page: Math.max(1, Math.round(page)),
    updatedAt,
    ...(fraction != null && Number.isFinite(fraction)
      ? { fraction: Math.min(1, Math.max(0, fraction)) }
      : {}),
  })
}

// The server's copy as it arrives on the PDF record (ISO stamp).
export interface ServerReadingPosition {
  page: number
  updatedAt: string | number
}

export interface ResumeChoice {
  page: number
  updatedAt: number
  fraction?: number
  source: 'local' | 'server' | 'none'
  // The local copy is the winner and the server does not have it
  // yet (or has an older one): send it up with its own stamp.
  pushLocal: boolean
}

export function chooseResumePosition(
  local: ReadingPosition | null,
  server: ServerReadingPosition | null | undefined,
  pageCount: number,
): ResumeChoice {
  const serverMs = server
    ? typeof server.updatedAt === 'number'
      ? server.updatedAt
      : Date.parse(server.updatedAt)
    : NaN
  const serverPosition: ReadingPosition | null =
    server && Number.isFinite(Number(server.page))
      ? {
          page: clampPage(Number(server.page) || 1, pageCount),
          updatedAt: Number.isFinite(serverMs) && serverMs > 0 ? serverMs : 0,
        }
      : null
  if (!local && !serverPosition) {
    return { page: 1, updatedAt: 0, source: 'none', pushLocal: false }
  }
  if (!serverPosition) {
    return {
      page: local!.page,
      updatedAt: local!.updatedAt,
      fraction: local!.fraction,
      source: 'local',
      // A legacy page-1 entry is not worth a write.
      pushLocal: local!.page > 1 || local!.updatedAt > 0,
    }
  }
  if (local && local.updatedAt > serverPosition.updatedAt) {
    return {
      page: local.page,
      updatedAt: local.updatedAt,
      fraction: local.fraction,
      source: 'local',
      pushLocal: true,
    }
  }
  return {
    page: serverPosition.page,
    updatedAt: serverPosition.updatedAt,
    // Same activity (this browser's save landed): the local
    // within-page fraction is still the exact refresh spot.
    fraction:
      local && local.page === serverPosition.page
        ? local.fraction
        : undefined,
    source: 'server',
    pushLocal: false,
  }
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
