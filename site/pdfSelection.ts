// Selection geometry for the PDF viewer, kept pure for unit tests.
//
// A highlight anchor is one normalized rectangle per line of the
// selection (0-1 page coordinates). The browser gives one client
// rect per text run; this module normalizes them against the page
// element and merges runs that sit on the same line.

import type { PdfHighlight, PdfPoint, PdfRect, PdfStroke } from './Database'

export interface ClientRectLike {
  left: number
  top: number
  width: number
  height: number
}

// Rects smaller than this (in page fractions) are selection dust:
// caret slivers, stray line-break boxes.
const MIN_W = 0.002
const MIN_H = 0.002

export function normalizeRects(
  clientRects: ClientRectLike[],
  pageRect: ClientRectLike,
): PdfRect[] {
  if (pageRect.width <= 0 || pageRect.height <= 0) return []
  const normalized: PdfRect[] = []
  for (const rect of clientRects) {
    const x = (rect.left - pageRect.left) / pageRect.width
    const y = (rect.top - pageRect.top) / pageRect.height
    const w = rect.width / pageRect.width
    const h = rect.height / pageRect.height
    // Keep only rects whose center is on this page: a selection that
    // runs onto the next page contributes only its on-page part.
    const cx = x + w / 2
    const cy = y + h / 2
    if (cx < 0 || cx > 1 || cy < 0 || cy > 1) continue
    const clamped = {
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
      w: Math.min(1 - Math.min(1, Math.max(0, x)), w),
      h: Math.min(1 - Math.min(1, Math.max(0, y)), h),
    }
    if (clamped.w < MIN_W || clamped.h < MIN_H) continue
    normalized.push(clamped)
  }
  return mergeLineRects(dropStrayRects(normalized))
}

// Range.getClientRects() sometimes includes a stray block rect (the
// whole text-layer container or a full-width line box) alongside the
// real line rects, plus exact duplicates when spans nest. Duplicates
// merge harmlessly, but a block rect paints a giant mark. Drop
// near-duplicates, and drop rects far taller than the median line
// when real line rects exist.
export function dropStrayRects(rects: PdfRect[]): PdfRect[] {
  const deduped: PdfRect[] = []
  for (const rect of rects) {
    const dupe = deduped.some(
      r =>
        Math.abs(r.x - rect.x) < 0.002 &&
        Math.abs(r.y - rect.y) < 0.002 &&
        Math.abs(r.w - rect.w) < 0.002 &&
        Math.abs(r.h - rect.h) < 0.002,
    )
    if (!dupe) deduped.push(rect)
  }
  if (deduped.length < 2) return deduped
  const heights = deduped.map(r => r.h).sort((a, b) => a - b)
  const median = heights[Math.floor(heights.length / 2)]
  const kept = deduped.filter(
    r => r.h <= Math.max(median * 2.5, 0.06),
  )
  return kept.length ? kept : deduped
}

// Merge rects that overlap vertically by more than half the smaller
// height: they are runs on one line. The horizontal gap must also be
// word-sized: two columns share a baseline, and merging across the
// gutter would paint one mark over both columns and the gap between.
// Result is in reading order (top to bottom, then left to right).
export function mergeLineRects(rects: PdfRect[]): PdfRect[] {
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x)
  const lines: PdfRect[] = []
  for (const rect of sorted) {
    // A rect can belong to an earlier line, not only the last one:
    // column text arrives interleaved by baseline.
    let merged = false
    for (const line of lines) {
      const overlap =
        Math.min(line.y + line.h, rect.y + rect.h) - Math.max(line.y, rect.y)
      if (overlap <= Math.min(line.h, rect.h) / 2) continue
      const gap = Math.max(
        rect.x - (line.x + line.w),
        line.x - (rect.x + rect.w),
      )
      const maxGap = Math.max(0.04, Math.min(line.h, rect.h) * 3)
      if (gap > maxGap) continue
      const x = Math.min(line.x, rect.x)
      const y = Math.min(line.y, rect.y)
      line.w = Math.max(line.x + line.w, rect.x + rect.w) - x
      line.h = Math.max(line.y + line.h, rect.y + rect.h) - y
      line.x = x
      line.y = y
      merged = true
      break
    }
    if (!merged) lines.push({ ...rect })
  }
  return lines.sort((a, b) => a.y - b.y || a.x - b.x)
}

// --- Freehand ink ----------------------------------------------------
// A stroke is normalized points plus a width (fraction of page
// width). The anchor's rects hold the strokes' bounding box for
// panel/chip code, but painting and hit-testing use the strokes
// themselves: a box hit area would swallow clicks meant for the
// text under a big scribble.

export const INK_STROKE_WIDTH = 0.006

// Pointer events fire far denser than a mark needs. Keep the first
// and last point and any point at least minDistance (page fraction)
// from the last kept one.
export function simplifyStroke(
  points: PdfPoint[],
  minDistance = 0.0015,
): PdfPoint[] {
  if (points.length <= 2) return [...points]
  const kept: PdfPoint[] = [points[0]]
  for (let i = 1; i < points.length - 1; i++) {
    const last = kept[kept.length - 1]
    if (Math.hypot(points[i].x - last.x, points[i].y - last.y) >= minDistance) {
      kept.push(points[i])
    }
  }
  kept.push(points[points.length - 1])
  return kept
}

export function strokeLength(points: PdfPoint[]): number {
  let length = 0
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  }
  return length
}

// Bounding box, padded by half the widest stroke. Mirrors the
// server's derivation so the optimistic mark matches the saved one.
export function strokeBoundsRect(strokes: PdfStroke[]): PdfRect {
  let minX = 1
  let minY = 1
  let maxX = 0
  let maxY = 0
  let pad = 0
  for (const stroke of strokes) {
    pad = Math.max(pad, stroke.width / 2)
    for (const point of stroke.points) {
      minX = Math.min(minX, point.x)
      minY = Math.min(minY, point.y)
      maxX = Math.max(maxX, point.x)
      maxY = Math.max(maxY, point.y)
    }
  }
  const x = Math.max(0, minX - pad)
  const y = Math.max(0, minY - pad)
  return {
    x,
    y,
    w: Math.max(0.002, Math.min(1 - x, maxX + pad - x)),
    h: Math.max(0.002, Math.min(1 - y, maxY + pad - y)),
  }
}

function distanceToSegment(
  x: number,
  y: number,
  a: PdfPoint,
  b: PdfPoint,
): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSq = dx * dx + dy * dy
  const t =
    lengthSq === 0
      ? 0
      : Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / lengthSq))
  return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy))
}

// Is the point on (or near enough to tap) one of the strokes?
export function pointNearStrokes(
  strokes: PdfStroke[],
  x: number,
  y: number,
): boolean {
  for (const stroke of strokes) {
    // Generous tap target around a thin painted line.
    const threshold = Math.max(0.012, stroke.width)
    const points = stroke.points
    if (points.length === 1) {
      if (Math.hypot(x - points[0].x, y - points[0].y) <= threshold) return true
      continue
    }
    for (let i = 1; i < points.length; i++) {
      if (distanceToSegment(x, y, points[i - 1], points[i]) <= threshold) {
        return true
      }
    }
  }
  return false
}

// The highlight under a point (normalized page coordinates), or null.
// Later highlights win overlaps, matching draw order. Ink marks hit
// on their strokes, not their bounding box.
export function highlightAtPoint(
  highlights: PdfHighlight[],
  page: number,
  x: number,
  y: number,
): PdfHighlight | null {
  for (let i = highlights.length - 1; i >= 0; i--) {
    const highlight = highlights[i]
    if (highlight.page !== page) continue
    if (highlight.kind === 'ink' && highlight.strokes?.length) {
      if (pointNearStrokes(highlight.strokes, x, y)) return highlight
      continue
    }
    if (
      highlight.rects.some(
        r => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h,
      )
    ) {
      return highlight
    }
  }
  return null
}

const LIGATURES: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st',
}

// Words that legitimately follow a hyphen-space in compounds
// ("state- of-the-art" is a line break, but joining to "stateof"
// is worse than keeping the break visible as a space).
const HYPHEN_STOPWORDS = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'and', 'or', 'by',
  'for', 'with', 'at', 'as', 'is', 'it',
])

// PDF text layers carry hard line breaks, doubled spaces, ligature
// glyphs, soft hyphens, and words broken across lines with a hyphen.
// The Note quote should read as prose.
export function cleanQuote(text: string): string {
  let out = text
    .replace(/[\uFB00-\uFB06]/g, ch => LIGATURES[ch] || ch)
    .replace(/\u00AD/g, '') // soft hyphen
    .replace(/[\u200B-\u200D\uFEFF]/g, '') // zero-width dust
    .replace(/\u00A0/g, ' ')
  // Word broken at a line end: "river-\nbank" or, when the browser
  // flattened the break to a space, "river- bank". Join it back.
  out = out.replace(
    /(\p{L}{2,})-\s*\n\s*(\p{Ll})/gu,
    '$1$2',
  )
  out = out.replace(
    /(\p{L}{3,})- (\p{Ll}{2,})/gu,
    (match, before: string, after: string) =>
      HYPHEN_STOPWORDS.has(after.toLowerCase())
        ? match
        : before + after,
  )
  out = out
    .replace(/\s+/g, ' ')
    .replace(/ ([,.;:!?%])/g, '$1')
    .replace(/([(\u201C\u2018]) /g, '$1')
    .replace(/ ([\])\u201D\u2019])/g, '$1')
    .trim()
  return out
}

// Touch selections often grow after the finger lifts: the first
// settle creates a highlight, then a second, larger selection for
// the same passage arrives. Treat a same-page selection moments
// later whose quote contains (or is contained by) the last one and
// whose rects overlap it as the same act, not a second highlight.
export function isSelectionDuplicate(
  last: { page: number; quote: string; rects: PdfRect[]; at: number } | null,
  next: { page: number; quote: string; rects: PdfRect[] },
  now: number,
): boolean {
  if (!last || last.page !== next.page) return false
  if (now - last.at > 3000) return false
  const contained =
    next.quote.includes(last.quote) || last.quote.includes(next.quote)
  if (!contained) return false
  return next.rects.some(a =>
    last.rects.some(
      b =>
        a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h,
    ),
  )
}

// --- Pin-to-append ---------------------------------------------------
// A pinned Note collects pieces from any page/column: each selection
// or OCR capture appends its quote and adds its own mark, all linked
// to the one Note. The appended chunk is tracked exactly so undo can
// excise just that piece.

export interface PinPiece {
  highlightId: string
  page: number
  quote: string
  kind?: 'text' | 'ocr' | 'ink'
  // Exact text this piece added to the note (separator included).
  // Empty for the first piece, whose text is the note itself.
  appended: string
}

export function appendPieceText(
  current: string,
  quote: string,
  page: number,
  previousPage: number | null,
): { text: string; appended: string } {
  const clean = quote.trim()
  if (!current.trim()) return { text: clean, appended: '' }
  const marked =
    previousPage != null && page !== previousPage
      ? `p. ${page} — ${clean}`
      : clean
  const appended = `\n\n${marked}`
  return { text: current + appended, appended }
}

// Remove one piece's appended chunk. Exact suffix first (the common
// undo-last case), then first exact occurrence.
export function exciseAppended(text: string, appended: string): string {
  if (!appended) return text
  if (text.endsWith(appended)) return text.slice(0, -appended.length)
  const at = text.indexOf(appended)
  if (at >= 0) return text.slice(0, at) + text.slice(at + appended.length)
  return text
}

// Highlights panel grouping: one entry per Note, pieces in pin
// order (piece index, then creation). Single-mark notes are groups
// of one, unchanged.
export function groupHighlightsByNote(
  highlights: PdfHighlight[],
): Array<{ note: string; pieces: PdfHighlight[] }> {
  const byNote = new Map<string, PdfHighlight[]>()
  for (const highlight of highlights) {
    const key = String(highlight.note || highlight._id)
    const list = byNote.get(key) || []
    list.push(highlight)
    byNote.set(key, list)
  }
  const groups = [...byNote.entries()].map(([note, pieces]) => ({
    note,
    pieces: [...pieces].sort(
      (a, b) =>
        (a.piece ?? 0) - (b.piece ?? 0) ||
        String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
        a.page - b.page,
    ),
  }))
  return groups.sort(
    (a, b) =>
      a.pieces[0].page - b.pieces[0].page ||
      String(a.pieces[0].createdAt || '').localeCompare(
        String(b.pieces[0].createdAt || ''),
      ),
  )
}
