import { describe, expect, it } from 'vitest'
import {
  clampPage,
  findMatchesOnPage,
  flattenOutline,
  parsePageInput,
  parsePosition,
  serializePosition,
} from '../pdfReader'

describe('clampPage / parsePageInput', () => {
  it('clamps into range', () => {
    expect(clampPage(0, 240)).toBe(1)
    expect(clampPage(999, 240)).toBe(240)
    expect(clampPage(12.6, 240)).toBe(13)
    expect(clampPage(NaN, 240)).toBe(1)
  })
  it('parses typed pages and rejects junk', () => {
    expect(parsePageInput('12', 240)).toBe(12)
    expect(parsePageInput(' p. 12 ', 240)).toBe(12)
    expect(parsePageInput('9999', 240)).toBe(240)
    expect(parsePageInput('abc', 240)).toBeNull()
    expect(parsePageInput('', 240)).toBeNull()
  })
})

describe('reading position store', () => {
  it('round-trips and clamps', () => {
    expect(parsePosition(serializePosition(37), 240)).toBe(37)
    expect(parsePosition(serializePosition(999), 240)).toBe(240)
    expect(parsePosition(null, 240)).toBe(1)
    expect(parsePosition('junk', 240)).toBe(1)
    expect(parsePosition('42', 240)).toBe(42)
  })
})

describe('findMatchesOnPage', () => {
  const items = [
    { str: 'The quick brown', rect: { x: 0.1, y: 0.1, w: 0.6, h: 0.02 } },
    { str: 'fox jumps over', rect: { x: 0.1, y: 0.14, w: 0.6, h: 0.02 } },
    { str: 'the lazy dog. The FOX rests.', rect: { x: 0.1, y: 0.18, w: 0.6, h: 0.02 } },
  ]
  it('finds case-insensitive matches with narrowed rects', () => {
    const matches = findMatchesOnPage(3, items, 'fox')
    expect(matches).toHaveLength(2)
    expect(matches[0].page).toBe(3)
    expect(matches[0].rects).toHaveLength(1)
    expect(matches[0].rects[0].x).toBeCloseTo(0.1)
    expect(matches[0].rects[0].w).toBeLessThan(0.6)
    expect(matches[0].snippet).toContain('fox jumps')
  })
  it('matches across runs', () => {
    const matches = findMatchesOnPage(1, items, 'brown fox')
    expect(matches).toHaveLength(1)
    expect(matches[0].rects).toHaveLength(2)
  })
  it('ignores short queries', () => {
    expect(findMatchesOnPage(1, items, 'f')).toEqual([])
    expect(findMatchesOnPage(1, items, '  ')).toEqual([])
  })
})

describe('flattenOutline', () => {
  it('flattens with depth', () => {
    const flat = flattenOutline([
      { title: 'One', dest: 'a', items: [{ title: 'One A', dest: 'b', items: [] }] },
      { title: 'Two', dest: null, items: [] },
    ])
    expect(flat.map(e => [e.title, e.depth])).toEqual([
      ['One', 0],
      ['One A', 1],
      ['Two', 0],
    ])
    expect(flattenOutline(null)).toEqual([])
  })
})
