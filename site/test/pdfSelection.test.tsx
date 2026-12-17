import { describe, expect, it } from 'vitest'
import {
  cleanQuote,
  dropStrayRects,
  highlightAtPoint,
  appendPieceText,
  exciseAppended,
  groupHighlightsByNote,
  isSelectionDuplicate,
  mergeLineRects,
  normalizeRects,
  pointNearStrokes,
  simplifyStroke,
  strokeBoundsRect,
  strokeLength,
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

describe('cleanQuote robustness', () => {
  it('dehyphenates line-break words, both newline and space forms', () => {
    expect(cleanQuote('near the river-\nbank where')).toBe(
      'near the riverbank where',
    )
    expect(cleanQuote('in the second col- umn the')).toBe(
      'in the second column the',
    )
  })
  it('expands ligatures and drops soft hyphens', () => {
    expect(cleanQuote('the \uFB01shermen\u00AD cast \uFB02ies')).toBe(
      'the fishermen cast flies',
    )
  })
  it('fixes spaced punctuation', () => {
    expect(cleanQuote('hello , world . ( yes )')).toBe('hello, world. (yes)')
  })
})

describe('rect robustness', () => {
  it('does not merge across a column gutter', () => {
    const lines = mergeLineRects([
      { x: 0.1, y: 0.1, w: 0.32, h: 0.015 },
      { x: 0.54, y: 0.1, w: 0.32, h: 0.015 },
      { x: 0.1, y: 0.13, w: 0.32, h: 0.015 },
      { x: 0.54, y: 0.13, w: 0.32, h: 0.015 },
    ])
    expect(lines).toHaveLength(4)
    expect(Math.max(...lines.map(l => l.w))).toBeLessThan(0.4)
  })
  it('drops stray block rects and duplicates', () => {
    const kept = dropStrayRects([
      { x: 0, y: 0, w: 1, h: 0.9 },
      { x: 0.1, y: 0.1, w: 0.5, h: 0.015 },
      { x: 0.1, y: 0.1, w: 0.5, h: 0.015 },
      { x: 0.1, y: 0.13, w: 0.4, h: 0.015 },
    ])
    expect(kept).toHaveLength(2)
  })
})

describe('isSelectionDuplicate', () => {
  const last = {
    page: 1,
    quote: 'quick brown fox',
    rects: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.015 }],
    at: 1000,
  }
  it('catches a touch selection that grew after lift', () => {
    expect(
      isSelectionDuplicate(
        last,
        {
          page: 1,
          quote: 'the quick brown fox jumps',
          rects: [{ x: 0.08, y: 0.1, w: 0.4, h: 0.015 }],
        },
        2000,
      ),
    ).toBe(true)
  })
  it('allows a later or different selection', () => {
    expect(
      isSelectionDuplicate(
        last,
        { page: 1, quote: 'quick brown fox', rects: last.rects },
        9000,
      ),
    ).toBe(false)
    expect(
      isSelectionDuplicate(
        last,
        {
          page: 2,
          quote: 'quick brown fox',
          rects: last.rects,
        },
        2000,
      ),
    ).toBe(false)
  })
})

describe('pin-to-append', () => {
  it('appends with paragraph break and page marker only on page change', () => {
    const first = appendPieceText('', 'first quote', 1, null)
    expect(first).toEqual({ text: 'first quote', appended: '' })
    const same = appendPieceText(first.text, 'more', 1, 1)
    expect(same.text).toBe('first quote\n\nmore')
    const other = appendPieceText(same.text, 'far away', 3, 1)
    expect(other.text).toBe('first quote\n\nmore\n\np. 3 — far away')
    expect(exciseAppended(other.text, other.appended)).toBe(same.text)
    expect(exciseAppended(same.text, same.appended)).toBe('first quote')
  })
  it('groups marks by note in piece order', () => {
    const groups = groupHighlightsByNote([
      { _id: 'b', note: 'n1', page: 3, rects: [], quote: 'second', piece: 1 },
      { _id: 'a', note: 'n1', page: 1, rects: [], quote: 'first', piece: 0 },
      { _id: 'c', note: 'n2', page: 2, rects: [], quote: 'solo' },
    ] as any)
    expect(groups).toHaveLength(2)
    expect(groups[0].pieces.map(p => p._id)).toEqual(['a', 'b'])
    expect(groups[1].pieces).toHaveLength(1)
  })
})

describe('freehand ink', () => {
  const stroke = {
    points: [
      { x: 0.1, y: 0.2 },
      { x: 0.3, y: 0.21 },
      { x: 0.5, y: 0.2 },
    ],
    width: 0.006,
  }

  it('simplifies dense pointer points, keeping first and last', () => {
    const dense = Array.from({ length: 101 }, (_, i) => ({
      x: 0.1 + i * 0.001,
      y: 0.2,
    }))
    const simplified = simplifyStroke(dense)
    expect(simplified.length).toBeLessThan(dense.length)
    expect(simplified[0]).toEqual(dense[0])
    expect(simplified[simplified.length - 1]).toEqual(dense[100])
    expect(strokeLength(stroke.points)).toBeGreaterThan(0.39)
  })

  it('derives the bounding rect from the strokes', () => {
    const rect = strokeBoundsRect([stroke])
    expect(rect.x).toBeCloseTo(0.097)
    expect(rect.w).toBeCloseTo(0.406)
    expect(rect.h).toBeGreaterThan(0.01)
  })

  it('hits on the stroke, not the bounding box', () => {
    expect(pointNearStrokes([stroke], 0.3, 0.21)).toBe(true)
    // Inside the bounding box but well off the line: no hit.
    expect(pointNearStrokes([stroke], 0.3, 0.3)).toBe(false)
    const highlights: any[] = [
      {
        _id: 'ink1',
        note: 'n1',
        page: 1,
        kind: 'ink',
        quote: '',
        rects: [strokeBoundsRect([stroke])],
        strokes: [stroke],
      },
    ]
    expect(highlightAtPoint(highlights, 1, 0.3, 0.21)?._id).toBe('ink1')
    expect(highlightAtPoint(highlights, 1, 0.3, 0.3)).toBeNull()
    expect(highlightAtPoint(highlights, 2, 0.3, 0.21)).toBeNull()
  })
})
