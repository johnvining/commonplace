import { describe, expect, it } from 'vitest'
import {
  cleanQuote,
  highlightAtPoint,
  mergeLineRects,
  normalizeRects,
} from '../pdfSelection'

const page = { left: 100, top: 200, width: 800, height: 1000 }

describe('normalizeRects', () => {
  it('normalizes client rects against the page and merges a line', () => {
    const rects = normalizeRects(
      [
        { left: 180, top: 300, width: 200, height: 20 },
        { left: 384, top: 301, width: 160, height: 20 },
        { left: 180, top: 330, width: 320, height: 20 },
      ],
      page,
    )
    expect(rects).toHaveLength(2)
    expect(rects[0].x).toBeCloseTo(0.1)
    expect(rects[0].y).toBeCloseTo(0.1)
    expect(rects[0].w).toBeCloseTo(0.455)
    expect(rects[1].y).toBeCloseTo(0.13)
  })

  it('drops rects centered off the page and selection dust', () => {
    const rects = normalizeRects(
      [
        { left: 180, top: 1250, width: 200, height: 20 }, // next page
        { left: 180, top: 300, width: 1, height: 20 }, // sliver
        { left: 180, top: 300, width: 200, height: 20 },
      ],
      page,
    )
    expect(rects).toHaveLength(1)
  })
})

describe('mergeLineRects', () => {
  it('keeps separate lines separate', () => {
    const lines = mergeLineRects([
      { x: 0.1, y: 0.3, w: 0.5, h: 0.02 },
      { x: 0.1, y: 0.1, w: 0.5, h: 0.02 },
    ])
    expect(lines.map(l => l.y)).toEqual([0.1, 0.3])
  })
})

describe('highlightAtPoint', () => {
  const highlights: any[] = [
    {
      _id: 'a',
      page: 2,
      rects: [{ x: 0.1, y: 0.1, w: 0.5, h: 0.02 }],
      quote: 'one',
    },
    {
      _id: 'b',
      page: 2,
      rects: [{ x: 0.1, y: 0.105, w: 0.5, h: 0.02 }],
      quote: 'two',
    },
  ]

  it('finds the topmost highlight on the page', () => {
    expect(highlightAtPoint(highlights, 2, 0.2, 0.11)?._id).toBe('b')
    expect(highlightAtPoint(highlights, 3, 0.2, 0.11)).toBeNull()
    expect(highlightAtPoint(highlights, 2, 0.9, 0.11)).toBeNull()
  })
})

describe('cleanQuote', () => {
  it('collapses PDF line breaks and spaces', () => {
    expect(cleanQuote('  first line\nsecond   line ')).toBe(
      'first line second line',
    )
  })
})
