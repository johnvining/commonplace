import { describe, expect, it } from 'vitest'
import {
  listenMarkAnchor,
  listenMarkBodyRange,
  listenMarkWordRange,
} from '../listenMark'

const words = (spans: Array<[number, number]>) =>
  spans.map(([start, end]) => ({ start, end }))

describe('listenMarkWordRange', () => {
  it('window includes overlapping words only (native fixture)', () => {
    const ws = words(
      Array.from({ length: 50 }, (_, i) => [i, i + 0.9] as [number, number]),
    )
    expect(listenMarkWordRange(ws, 25, 12)).toEqual([13, 38])
  })

  it('mark at start and end clamps', () => {
    const ws = words([
      [0, 1],
      [1, 2],
      [2, 3],
    ])
    expect(listenMarkWordRange(ws, 0, 12)).toEqual([0, 3])
    expect(listenMarkWordRange(ws, 2.5, 0.4)).toEqual([2, 3])
  })

  it('no words or no overlap is null', () => {
    expect(listenMarkWordRange([], 5)).toBeNull()
    expect(
      listenMarkWordRange(
        words([
          [0, 1],
          [10, 11],
        ]),
        100,
        12,
      ),
    ).toBeNull()
  })
})

describe('listenMarkBodyRange', () => {
  const mapping = [
    { start: 0, end: 5 },
    null,
    { start: 10, end: 16 },
    { start: 17, end: 22 },
  ]
  it('spans mapped words, unmapped inside ride along', () => {
    expect(listenMarkBodyRange(mapping, [0, 4])).toEqual({ start: 0, end: 22 })
    expect(listenMarkBodyRange(mapping, [1, 3])).toEqual({ start: 10, end: 16 })
    expect(listenMarkBodyRange(mapping, [1, 2])).toBeNull()
  })
})

describe('listenMarkAnchor', () => {
  const full = 'Alpha beta gamma delta epsilon zeta eta theta.'
  const ws = words([
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 4],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 8],
  ])
  const mapping = [
    { start: 0, end: 5 },
    { start: 6, end: 10 },
    { start: 11, end: 16 },
    { start: 17, end: 22 },
    { start: 23, end: 30 },
    { start: 31, end: 35 },
    { start: 36, end: 39 },
    { start: 40, end: 46 },
  ]

  it('anchors the ±12s span with selection-style context', () => {
    const anchor = listenMarkAnchor(full, ws, mapping, 3.5)
    expect(anchor?.text).toBe(full.slice(0, 46))
    expect(anchor?.prefix).toBe('')
    expect(anchor?.suffix).toBe('.')
    expect(anchor?.overlapsMark).toBe(false)
  })

  it('null when nothing maps (intro / image description only)', () => {
    expect(
      listenMarkAnchor(full, ws, ws.map(() => null), 3.5),
    ).toBeNull()
    expect(listenMarkAnchor(full, [], mapping, 3.5)).toBeNull()
  })
})
