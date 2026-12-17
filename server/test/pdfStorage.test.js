import { describe, it, expect } from 'vitest'
import {
  countPdfPages,
  hasPdfMagic,
  isSameHighlight,
  isSha256,
  parseByteRange,
  pdfPathForHash,
  sha256OfBuffer,
  shouldApplyReadingPosition,
  strokeBoundsRect,
  validateHighlightInput,
  validateReadingPositionInput,
  validateRect,
  validateStrokes,
} from '../src/utils/pdfStorage.js'

// Pure: no setup.js, no database. Storage addressing, range parsing,
// and highlight-anchor validation only.
describe('pdf storage helpers', () => {
  it('recognizes PDF magic bytes', () => {
    expect(hasPdfMagic(Buffer.from('%PDF-1.7\n'))).toBe(true)
    expect(hasPdfMagic(Buffer.from('not a pdf'))).toBe(false)
    expect(hasPdfMagic(Buffer.from('%PD'))).toBe(false)
  })

  it('hashes content and shards the storage path by hash', () => {
    const hash = sha256OfBuffer(Buffer.from('%PDF-hello'))
    expect(isSha256(hash)).toBe(true)
    expect(pdfPathForHash('/data/files', hash)).toBe(
      `/data/files/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}.pdf`
    )
    // Same bytes, same address — the dedupe rule.
    expect(sha256OfBuffer(Buffer.from('%PDF-hello'))).toBe(hash)
  })

  it('refuses a malformed hash as a path', () => {
    expect(() => pdfPathForHash('/data', '../etc/passwd')).toThrow()
    expect(() => pdfPathForHash('/data', 'abc')).toThrow()
    expect(isSha256('Z'.repeat(64))).toBe(false)
  })

  it('counts pages in an uncompressed object table', () => {
    const pdf = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Pages/Count 2>>endobj\n' +
        '2 0 obj<</Type /Page/Parent 1 0 R>>endobj\n' +
        '3 0 obj<</Type/Page/Parent 1 0 R>>endobj\n'
    )
    expect(countPdfPages(pdf)).toBe(2)
    expect(countPdfPages(Buffer.from('%PDF-1.4 compressed'))).toBeNull()
    // Linearized: page objects duplicated, /Count is the truth.
    const linearized = Buffer.from(
      '%PDF-1.6 << /Type /Pages /Count 28 /Kids [] >> ' +
        '<< /Type /Page >> '.repeat(56),
    )
    expect(countPdfPages(linearized)).toBe(28)
  })
})

describe('pdf byte ranges', () => {
  it('parses open, closed, and suffix ranges', () => {
    expect(parseByteRange(undefined, 100)).toBeNull()
    expect(parseByteRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 })
    expect(parseByteRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 })
    expect(parseByteRange('bytes=90-999', 100)).toEqual({ start: 90, end: 99 })
    expect(parseByteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
    expect(parseByteRange('bytes=-999', 100)).toEqual({ start: 0, end: 99 })
  })

  it('rejects malformed and unsatisfiable ranges', () => {
    expect(parseByteRange('bytes=100-', 100)).toBe('invalid')
    expect(parseByteRange('bytes=50-40', 100)).toBe('invalid')
    expect(parseByteRange('bytes=-', 100)).toBe('invalid')
    expect(parseByteRange('bytes=-0', 100)).toBe('invalid')
    expect(parseByteRange('items=0-10', 100)).toBe('invalid')
    expect(parseByteRange('bytes=0-10,20-30', 100)).toBe('invalid')
  })
})

describe('pdf highlight anchor validation', () => {
  const good = {
    page: 3,
    quote: '  a quoted passage  ',
    rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.02 }],
  }

  it('accepts and cleans a good anchor', () => {
    const input = validateHighlightInput(good)
    expect(input.page).toBe(3)
    expect(input.quote).toBe('a quoted passage')
    expect(input.color).toBe('yellow')
    expect(input.rects).toHaveLength(1)
  })

  it('rejects bad pages, empty quotes, and missing rects', () => {
    expect(typeof validateHighlightInput({ ...good, page: 0 })).toBe('string')
    expect(typeof validateHighlightInput({ ...good, page: 1.5 })).toBe('string')
    expect(typeof validateHighlightInput({ ...good, quote: '  ' })).toBe('string')
    expect(typeof validateHighlightInput({ ...good, rects: [] })).toBe('string')
    expect(typeof validateHighlightInput(null)).toBe('string')
  })

  it('rejects rects outside the page, clamps float dust', () => {
    expect(validateRect({ x: 0.9, y: 0.1, w: 0.2, h: 0.02 })).toBeNull()
    expect(validateRect({ x: -0.1, y: 0.1, w: 0.2, h: 0.02 })).toBeNull()
    expect(validateRect({ x: 0.1, y: 0.1, w: 0, h: 0.02 })).toBeNull()
    expect(validateRect({ x: '0.1', y: 0.1, w: 0.2, h: 0.02 })).toBeNull()
    const dust = validateRect({ x: -0.0001, y: 0.5, w: 1.0001, h: 0.02 })
    expect(dust.x).toBe(0)
    expect(dust.x + dust.w).toBeLessThanOrEqual(1)
  })

  it('detects the same highlight selected twice', () => {
    const a = validateHighlightInput(good)
    const b = validateHighlightInput({
      ...good,
      rects: [{ x: 0.1005, y: 0.2004, w: 0.4996, h: 0.0201 }],
    })
    expect(isSameHighlight(a, b)).toBe(true)
    expect(isSameHighlight(a, { ...b, page: 4 })).toBe(false)
    expect(isSameHighlight(a, { ...b, quote: 'other' })).toBe(false)
  })

  it('allows an OCR anchor with no quote yet, defaults kind to text', () => {
    const ocr = validateHighlightInput({ ...good, kind: 'ocr', quote: '' })
    expect(ocr.kind).toBe('ocr')
    expect(ocr.quote).toBe('')
    expect(validateHighlightInput(good).kind).toBe('text')
    expect(validateHighlightInput({ ...good, kind: 'bogus' }).kind).toBe('text')
    const a = validateHighlightInput(good)
    expect(isSameHighlight(a, { ...a, kind: 'ocr' })).toBe(false)
    expect(validateHighlightInput({ ...good, piece: 2 }).piece).toBe(2)
    expect(validateHighlightInput({ ...good, piece: -1 }).piece).toBeUndefined()
    expect(validateHighlightInput(good).piece).toBeUndefined()
  })
})

describe('pdf reading position', () => {
  const now = 1_700_000_000_000

  it('accepts a page with a client stamp, ms or ISO', () => {
    const a = validateReadingPositionInput(
      { page: 37, updatedAt: now - 1000 },
      { pageCount: 240, now }
    )
    expect(a.page).toBe(37)
    expect(a.updatedAt.getTime()).toBe(now - 1000)
    const b = validateReadingPositionInput(
      { page: 37, updatedAt: new Date(now - 1000).toISOString() },
      { pageCount: 240, now }
    )
    expect(b.updatedAt.getTime()).toBe(now - 1000)
  })

  it('defaults the stamp to now and clamps page and future stamps', () => {
    const a = validateReadingPositionInput({ page: 999 }, { pageCount: 240, now })
    expect(a.page).toBe(240)
    expect(a.updatedAt.getTime()).toBe(now)
    const skewed = validateReadingPositionInput(
      { page: 5, updatedAt: now + 60_000 },
      { pageCount: 240, now }
    )
    expect(skewed.updatedAt.getTime()).toBe(now)
    // Unknown page count: no clamp beyond the sanity bound.
    expect(validateReadingPositionInput({ page: 999 }, { now }).page).toBe(999)
  })

  it('accepts updatedAt 0 (age unknown, pre-sync seed)', () => {
    const a = validateReadingPositionInput(
      { page: 37, updatedAt: 0 },
      { pageCount: 240, now }
    )
    expect(a.updatedAt.getTime()).toBe(0)
  })

  it('rejects junk', () => {
    expect(typeof validateReadingPositionInput(null, { now })).toBe('string')
    expect(typeof validateReadingPositionInput({ page: 0 }, { now })).toBe('string')
    expect(typeof validateReadingPositionInput({ page: 1.5 }, { now })).toBe('string')
    expect(typeof validateReadingPositionInput({ page: '37' }, { now })).toBe('string')
    expect(
      typeof validateReadingPositionInput({ page: 37, updatedAt: 'junk' }, { now })
    ).toBe('string')
    expect(
      typeof validateReadingPositionInput({ page: 37, updatedAt: -5 }, { now })
    ).toBe('string')
  })

  it('latest stamp wins; stale writes are refused', () => {
    const existing = { page: 50, updatedAt: new Date(now) }
    expect(
      shouldApplyReadingPosition(existing, { page: 30, updatedAt: new Date(now - 1) })
    ).toBe(false)
    expect(
      shouldApplyReadingPosition(existing, { page: 55, updatedAt: new Date(now + 1) })
    ).toBe(true)
    // Tie: the incoming write lands (same reader paging fast).
    expect(
      shouldApplyReadingPosition(existing, { page: 51, updatedAt: new Date(now) })
    ).toBe(true)
    // A pre-sync seed never outranks a stamped position, but fills
    // an empty one.
    expect(
      shouldApplyReadingPosition(existing, { page: 37, updatedAt: new Date(0) })
    ).toBe(false)
    expect(
      shouldApplyReadingPosition(null, { page: 37, updatedAt: new Date(0) })
    ).toBe(true)
    expect(shouldApplyReadingPosition(undefined, existing)).toBe(true)
  })
})

describe('pdf ink anchor validation', () => {
  const stroke = {
    points: [
      { x: 0.1, y: 0.2 },
      { x: 0.3, y: 0.21 },
      { x: 0.5, y: 0.2 },
    ],
    width: 0.006,
  }

  it('accepts ink with no quote and derives the bounding rect', () => {
    const input = validateHighlightInput({
      page: 2,
      kind: 'ink',
      quote: '',
      strokes: [stroke],
    })
    expect(input.kind).toBe('ink')
    expect(input.quote).toBe('')
    expect(input.strokes).toHaveLength(1)
    expect(input.rects).toHaveLength(1)
    expect(input.rects[0].x).toBeCloseTo(0.097)
    expect(input.rects[0].w).toBeCloseTo(0.406)
    // Client-sent rects are ignored for ink: the box is derived.
    const forged = validateHighlightInput({
      page: 2,
      kind: 'ink',
      rects: [{ x: 0, y: 0, w: 1, h: 1 }],
      strokes: [stroke],
    })
    expect(forged.rects[0].w).toBeCloseTo(0.406)
  })

  it('rejects ink without strokes or with off-page points', () => {
    expect(
      typeof validateHighlightInput({ page: 2, kind: 'ink', quote: '' })
    ).toBe('string')
    expect(
      typeof validateHighlightInput({
        page: 2,
        kind: 'ink',
        strokes: [{ points: [{ x: 1.5, y: 0.2 }], width: 0.006 }],
      })
    ).toBe('string')
    expect(typeof validateStrokes([])).toBe('string')
    expect(typeof validateStrokes([{ points: [] }])).toBe('string')
    expect(
      typeof validateStrokes(
        Array.from({ length: 129 }, () => stroke)
      )
    ).toBe('string')
  })

  it('defaults a missing or absurd stroke width', () => {
    const cleaned = validateStrokes([
      { points: stroke.points },
      { points: stroke.points, width: 5 },
    ])
    expect(cleaned[0].width).toBeGreaterThan(0)
    expect(cleaned[1].width).toBe(cleaned[0].width)
  })

  it('never treats two ink marks as duplicates', () => {
    const a = validateHighlightInput({ page: 2, kind: 'ink', strokes: [stroke] })
    const b = validateHighlightInput({ page: 2, kind: 'ink', strokes: [stroke] })
    expect(isSameHighlight(a, b)).toBe(false)
  })

  it('bounds a dot stroke with a positive box', () => {
    const rect = strokeBoundsRect([
      { points: [{ x: 0.5, y: 0.5 }], width: 0.006 },
    ])
    expect(rect.w).toBeGreaterThan(0)
    expect(rect.h).toBeGreaterThan(0)
    expect(rect.x).toBeLessThan(0.5)
  })
})
