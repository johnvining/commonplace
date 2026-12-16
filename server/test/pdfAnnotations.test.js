import { describe, it, expect } from 'vitest'
import {
  colorName,
  quadPointsToRects,
  quoteUnderRects,
  rectsNearIdentical,
} from '../src/utils/pdfAnnotations.js'

// Pure: no setup.js, no database. Geometry and quote assembly for
// importing baked-in PDF highlight annotations.
describe('pdf annotation import helpers', () => {
  // Identity-ish viewport: 100x200 page, PDF origin bottom-left.
  const convert = (x, y) => [x, 200 - y]

  it('converts quadPoints to normalized top-left rects', () => {
    // One line quad: x 10-90, y 150-160 in PDF space.
    const rects = quadPointsToRects(
      [10, 160, 90, 160, 10, 150, 90, 150],
      convert,
      100,
      200
    )
    expect(rects).toEqual([{ x: 0.1, y: 0.2, w: 0.8, h: 0.05 }])
  })

  it('clamps quads drawn past the page edge', () => {
    const rects = quadPointsToRects(
      [80, 160, 130, 160, 80, 150, 130, 150],
      convert,
      100,
      200
    )
    expect(rects[0].x).toBeCloseTo(0.8)
    expect(rects[0].x + rects[0].w).toBeCloseTo(1)
  })

  it('returns no rects for missing quadPoints', () => {
    expect(quadPointsToRects(null, convert, 100, 200)).toEqual([])
    expect(quadPointsToRects([], convert, 100, 200)).toEqual([])
  })

  it('assembles the quote under line rects in order, once per item', () => {
    const rects = [
      { x: 0.1, y: 0.2, w: 0.8, h: 0.05 },
      { x: 0.1, y: 0.27, w: 0.5, h: 0.05 },
    ]
    const items = [
      { str: 'inter-', x: 0.7, y: 0.21, w: 0.1, h: 0.03 },
      { str: 'The', x: 0.1, y: 0.21, w: 0.05, h: 0.03 },
      { str: 'governmental', x: 0.1, y: 0.28, w: 0.2, h: 0.03 },
      { str: 'politics', x: 0.32, y: 0.28, w: 0.15, h: 0.03 },
      { str: 'outside', x: 0.1, y: 0.5, w: 0.1, h: 0.03 },
    ]
    expect(quoteUnderRects(rects, items)).toBe(
      'The intergovernmental politics'
    )
  })

  it('returns empty quote when no text sits under the rects', () => {
    expect(
      quoteUnderRects([{ x: 0.1, y: 0.2, w: 0.8, h: 0.05 }], [])
    ).toBe('')
  })

  it('names annotation colors from rgb', () => {
    expect(colorName({ 0: 255, 1: 202, 2: 60 })).toBe('yellow')
    expect(colorName([0.6, 0.9, 0.6])).toBe('green')
    expect(colorName(null)).toBe('yellow')
  })

  it('detects near-identical rect sets for dedupe', () => {
    const a = [{ x: 0.1, y: 0.2, w: 0.8, h: 0.05 }]
    expect(rectsNearIdentical(a, [{ x: 0.105, y: 0.203, w: 0.79, h: 0.05 }])).toBe(true)
    expect(rectsNearIdentical(a, [{ x: 0.1, y: 0.4, w: 0.8, h: 0.05 }])).toBe(false)
    expect(rectsNearIdentical(a, [])).toBe(false)
  })
})
