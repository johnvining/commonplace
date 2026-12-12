import { describe, it, expect } from 'vitest'
import {
  pointVisible,
  spanStyle,
  spanVisible,
  tickYears,
  visibleRange,
  yearToPercent,
} from '../Timeline'

describe('yearToPercent', () => {
  it('maps and clamps into the range', () => {
    const range = { min: -400, max: 2000 }
    expect(yearToPercent(-400, range)).toBe(0)
    expect(yearToPercent(2000, range)).toBe(100)
    expect(yearToPercent(800, range)).toBe(50)
    expect(yearToPercent(-9999, range)).toBe(0)
    expect(yearToPercent(9999, range)).toBe(100)
  })
})

describe('spanStyle', () => {
  it('positions a lifespan and extends an open end to the edge', () => {
    const range = { min: 0, max: 100 }
    expect(spanStyle({ start: 10, end: 60 }, range)).toEqual({ left: '10%', width: '50%' })
    expect(spanStyle({ start: 90, end: null }, range)).toEqual({ left: '90%', width: '10%' })
  })

  it('stops an open end at the present, not the padded axis end', () => {
    const range = { min: -1000, max: 2267 }
    const style = spanStyle({ start: -300, end: null }, range, 2026)
    expect(style.width).not.toBe('78.57%')
    expect(parseFloat(style.left as string) + parseFloat(style.width as string)).toBeCloseTo(
      ((2026 + 1000) / 3267) * 100
    )
  })
})

describe('visibleRange', () => {
  const full = { min: -10241, max: 2267 }

  it('defaults to 1000 BC–present', () => {
    expect(visibleRange(full, false, 2026)).toEqual({ min: -1000, max: 2026 })
  })

  it('returns the full range when asked', () => {
    expect(visibleRange(full, true, 2026)).toEqual(full)
  })

  it('keeps a narrower full range as is', () => {
    expect(visibleRange({ min: -400, max: 2020 }, false, 2026)).toEqual({
      min: -400,
      max: 2020,
    })
  })
})

describe('spanVisible / pointVisible', () => {
  const range = { min: -1000, max: 2026 }

  it('hides rows fully outside the range', () => {
    expect(spanVisible({ start: -10000, end: -3000 }, range)).toBe(false)
    expect(pointVisible(-1320, range)).toBe(false)
    expect(pointVisible(2030, range)).toBe(false)
  })

  it('keeps rows that cross into the range', () => {
    expect(spanVisible({ start: -10000, end: null }, range)).toBe(true)
    expect(spanVisible({ start: -800, end: -700 }, range)).toBe(true)
    expect(pointVisible(-750, range)).toBe(true)
  })
})

describe('tickYears', () => {
  it('uses round steps across BC and AD ranges', () => {
    const ticks = tickYears({ min: -400, max: 2000 })
    expect(ticks[0]).toBeGreaterThanOrEqual(-400)
    expect(ticks[ticks.length - 1]).toBeLessThanOrEqual(2000)
    expect(ticks.every((t) => t % 500 === 0)).toBe(true)
  })

  it('handles a decade-sized range', () => {
    expect(tickYears({ min: 1990, max: 2000 })).toEqual([1990, 1992, 1994, 1996, 1998, 2000])
  })
})
