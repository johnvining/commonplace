import type { PdfRect } from './pdfStorage.js'

// Pure helpers for importing highlight annotations already baked
// into a PDF (made in another reader) as Commonplace anchors +
// Notes. The original file is only ever read; nothing here writes
// annotations back into it. Geometry/quote assembly is kept free
// of PDF.js and Mongo so it can be unit-tested directly.

export const MARKUP_SUBTYPES = [
  'Highlight',
  'Underline',
  'StrikeOut',
  'Squiggly',
] as const

export interface ViewportPoint {
  x: number
  y: number
}

// Convert one annotation's quadPoints (8 numbers per line quad, PDF
// user space) to normalized top-left rects. `convert` maps a PDF
// point to viewport points (page.getViewport().convertToViewportPoint
// in the caller, so rotation/cropbox are handled there); width and
// height are the viewport size at scale 1.
export function quadPointsToRects(
  quadPoints: ArrayLike<number> | null | undefined,
  convert: (x: number, y: number) => [number, number],
  width: number,
  height: number
): PdfRect[] {
  if (!quadPoints || width <= 0 || height <= 0) return []
  const q = Array.from(quadPoints as ArrayLike<number>)
  const rects: PdfRect[] = []
  for (let i = 0; i + 7 < q.length; i += 8) {
    const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]]
    const ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]]
    if (![...xs, ...ys].every((n) => Number.isFinite(n))) continue
    const [vx1, vy1] = convert(Math.min(...xs), Math.max(...ys))
    const [vx2, vy2] = convert(Math.max(...xs), Math.min(...ys))
    const x = Math.min(vx1, vx2) / width
    const y = Math.min(vy1, vy2) / height
    const w = Math.abs(vx2 - vx1) / width
    const h = Math.abs(vy2 - vy1) / height
    // Some producers draw quads past the page edge; clamp into the
    // page so anchor validation accepts them.
    const cx = Math.min(1, Math.max(0, x))
    const cy = Math.min(1, Math.max(0, y))
    const cw = Math.min(1 - cx, w - Math.max(0, cx - x))
    const ch = Math.min(1 - cy, h - Math.max(0, cy - y))
    if (cw > 0.001 && ch > 0.001) rects.push({ x: cx, y: cy, w: cw, h: ch })
  }
  return rects
}

// A text-layer item in normalized page coordinates (top-left).
export interface TextItemBox {
  str: string
  x: number
  y: number
  w: number
  h: number
}

// Assemble the quote under a highlight's line rects from text-layer
// items. An item belongs to a line when it starts inside the rect
// horizontally and its vertical center falls in the rect (with a
// little slack: OCR layers sit loosely on the scan). Each item is
// used once, lines join in rect order, hyphenated breaks rejoin.
export function quoteUnderRects(
  rects: PdfRect[],
  items: TextItemBox[]
): string {
  const used = new Set<number>()
  const lines: string[] = []
  for (const r of rects) {
    const inRect = items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item, idx }) => {
        if (used.has(idx) || !item.str.trim()) return false
        const cy = item.y + item.h / 2
        return (
          item.x >= r.x - 0.015 &&
          item.x <= r.x + r.w - 0.002 &&
          cy >= r.y - r.h * 0.35 &&
          cy <= r.y + r.h * 1.35
        )
      })
      .sort((a, b) => a.item.x - b.item.x)
    inRect.forEach(({ idx }) => used.add(idx))
    if (inRect.length) {
      lines.push(inRect.map(({ item }) => item.str.trim()).join(' '))
    }
  }
  return lines
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/(\w)- (\w)/g, '$1$2')
    .replace(/\s+([,.;:!?%])/g, '$1')
    .trim()
}

const NAMED_COLORS: Array<[string, [number, number, number]]> = [
  ['yellow', [255, 214, 64]],
  ['orange', [255, 170, 80]],
  ['pink', [255, 160, 200]],
  ['red', [255, 110, 110]],
  ['green', [150, 225, 150]],
  ['blue', [140, 190, 255]],
  ['purple', [200, 170, 255]],
]

// Annotation /C color (0-255 rgb, array or index-keyed object as
// PDF.js returns it) to the nearest stored color name.
export function colorName(color: unknown): string {
  let rgb: number[] | null = null
  if (Array.isArray(color) && color.length >= 3) rgb = color.slice(0, 3)
  else if (color && typeof color === 'object') {
    const c = color as Record<string, unknown>
    if ([c[0], c[1], c[2]].every((n) => typeof n === 'number')) {
      rgb = [c[0] as number, c[1] as number, c[2] as number]
    }
  }
  if (!rgb) return 'yellow'
  // PDF /C is 0-1 in the file; PDF.js scales to 0-255. Accept both.
  const scaled = rgb.every((n) => n <= 1) ? rgb.map((n) => n * 255) : rgb
  let best = 'yellow'
  let bestDist = Infinity
  for (const [name, ref] of NAMED_COLORS) {
    const d =
      (scaled[0] - ref[0]) ** 2 +
      (scaled[1] - ref[1]) ** 2 +
      (scaled[2] - ref[2]) ** 2
    if (d < bestDist) {
      bestDist = d
      best = name
    }
  }
  return best
}

// Same page and near-identical rects = already imported (or the
// same passage highlighted natively), whatever the quote says.
export function rectsNearIdentical(a: PdfRect[], b: PdfRect[]): boolean {
  if (a.length !== b.length || a.length === 0) return false
  return a.every((r, i) => {
    const s = b[i]
    return (
      Math.abs(r.x - s.x) < 0.01 &&
      Math.abs(r.y - s.y) < 0.01 &&
      Math.abs(r.w - s.w) < 0.02 &&
      Math.abs(r.h - s.h) < 0.01
    )
  })
}
