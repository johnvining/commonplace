import { describe, expect, it } from 'vitest'
import {
  chooseResumePosition,
  clampPage,
  findMatchesOnPage,
  flattenOutline,
  parsePageInput,
  parsePosition,
  parseStoredPosition,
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
  it('keeps the stamp, and reads pre-sync entries as age unknown', () => {
    expect(parseStoredPosition(serializePosition(37, 123456), 240)).toEqual({
      page: 37,
      updatedAt: 123456,
    })
    expect(parseStoredPosition('{"page":37}', 240)).toEqual({
      page: 37,
      updatedAt: 0,
    })
    expect(parseStoredPosition('42', 240)).toEqual({ page: 42, updatedAt: 0 })
    expect(parseStoredPosition(null, 240)).toBeNull()
    expect(parseStoredPosition('junk', 240)).toBeNull()
  })
})

describe('chooseResumePosition', () => {
  const iso = (ms: number) => new Date(ms).toISOString()
  it('resumes from the server when this browser has nothing', () => {
    expect(
      chooseResumePosition(null, { page: 50, updatedAt: iso(2000) }, 240),
    ).toEqual({ page: 50, updatedAt: 2000, source: 'server', pushLocal: false })
    expect(chooseResumePosition(null, null, 240)).toEqual({
      page: 1,
      updatedAt: 0,
      source: 'none',
      pushLocal: false,
    })
  })
  it('latest stamp wins, either way', () => {
    // Read further on another device since this browser last saved.
    expect(
      chooseResumePosition(
        { page: 30, updatedAt: 1000 },
        { page: 50, updatedAt: iso(2000) },
        240,
      ),
    ).toEqual({ page: 50, updatedAt: 2000, source: 'server', pushLocal: false })
    // This browser saved later (server write failed): local wins
    // and is pushed up with its own stamp.
    expect(
      chooseResumePosition(
        { page: 55, updatedAt: 3000 },
        { page: 50, updatedAt: iso(2000) },
        240,
      ),
    ).toEqual({ page: 55, updatedAt: 3000, source: 'local', pushLocal: true })
  })
  it('seeds a pre-sync local position the server has never seen', () => {
    expect(
      chooseResumePosition({ page: 37, updatedAt: 0 }, null, 240),
    ).toEqual({ page: 37, updatedAt: 0, source: 'local', pushLocal: true })
    // But it loses to any stamped server position.
    expect(
      chooseResumePosition(
        { page: 37, updatedAt: 0 },
        { page: 12, updatedAt: iso(2000) },
        240,
      ).source,
    ).toBe('server')
  })
  it('a newer start-over on another device wins over a deep local page', () => {
    expect(
      chooseResumePosition(
        { page: 200, updatedAt: 1000 },
        { page: 1, updatedAt: iso(2000) },
        240,
      ).page,
    ).toBe(1)
  })
  it('clamps both copies to the page count', () => {
    expect(
      chooseResumePosition(null, { page: 999, updatedAt: iso(2000) }, 240).page,
    ).toBe(240)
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

describe('exact refresh position (within-page fraction)', () => {
  it('round-trips fraction and clamps it', () => {
    expect(parseStoredPosition(serializePosition(12, 1000, 0.42), 240)).toEqual({
      page: 12,
      updatedAt: 1000,
      fraction: 0.42,
    })
    expect(parseStoredPosition(serializePosition(12, 1000, 1.7), 240)?.fraction).toBe(1)
    expect(parseStoredPosition('{"page":12,"updatedAt":5,"fraction":"junk"}', 240)).toEqual({
      page: 12,
      updatedAt: 5,
    })
  })
  it('local winner carries fraction; server winner on same page keeps it', () => {
    const local = { page: 12, updatedAt: 2000, fraction: 0.42 }
    expect(
      chooseResumePosition(local, { page: 9, updatedAt: 1000 }, 240).fraction,
    ).toBe(0.42)
    // This browser's save landed on the server: same page, exact
    // fraction still restores on refresh.
    expect(
      chooseResumePosition(local, { page: 12, updatedAt: 2000 }, 240).fraction,
    ).toBe(0.42)
    // Another device read ahead: stale fraction must not apply.
    expect(
      chooseResumePosition(local, { page: 20, updatedAt: 3000 }, 240).fraction,
    ).toBeUndefined()
  })
})
