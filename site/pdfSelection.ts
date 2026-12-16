// Selection geometry for the PDF viewer, kept pure for unit tests.
//
// A highlight anchor is one normalized rectangle per line of the
// selection (0-1 page coordinates). The browser gives one client
// rect per text run; this module normalizes them against the page
// element and merges runs that sit on the same line.

import type { PdfHighlight, PdfRect } from './Database'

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
  return mergeLineRects(normalized)
}

// Merge rects that overlap vertically by more than half the smaller
// height: they are runs on one line. Result is in reading order
// (top to bottom, then left to right within the merged line box).
export function mergeLineRects(rects: PdfRect[]): PdfRect[] {
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x)
  const lines: PdfRect[] = []
  for (const rect of sorted) {
    const line = lines[lines.length - 1]
    if (line) {
      const overlap =
        Math.min(line.y + line.h, rect.y + rect.h) - Math.max(line.y, rect.y)
      if (overlap > Math.min(line.h, rect.h) / 2) {
        const x = Math.min(line.x, rect.x)
        const y = Math.min(line.y, rect.y)
        line.w = Math.max(line.x + line.w, rect.x + rect.w) - x
        line.h = Math.max(line.y + line.h, rect.y + rect.h) - y
        line.x = x
        line.y = y
        continue
      }
    }
    lines.push({ ...rect })
  }
  return lines
}

// The highlight under a point (normalized page coordinates), or null.
// Later highlights win overlaps, matching draw order.
export function highlightAtPoint(
  highlights: PdfHighlight[],
  page: number,
  x: number,
  y: number,
): PdfHighlight | null {
  for (let i = highlights.length - 1; i >= 0; i--) {
    const highlight = highlights[i]
    if (highlight.page !== page) continue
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

// PDF text layers carry hard line breaks and doubled spaces; the
// Note quote should read as prose.
export function cleanQuote(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}
