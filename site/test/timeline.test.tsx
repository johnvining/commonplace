import { describe, it, expect } from 'vitest'
import { spanStyle, tickYears, yearToPercent } from '../Timeline'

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
