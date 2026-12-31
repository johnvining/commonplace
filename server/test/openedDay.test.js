// Pure tests for the once-per-Chicago-day open cap (#655): no
// setup.js import, no database, no MongoMemoryServer. Runs on its own:
//   npx vitest run test/openedDay.test.js
import { describe, expect, it } from 'vitest'
import { chicagoDayKey, chicagoDayStart, shouldCountOpen } from '../src/utils/openedDay.js'

describe('chicagoDayKey', () => {
  it('uses the America/Chicago calendar day, not UTC', () => {
    // 2026-06-02T04:30Z is still Jun 1 in Chicago (CDT, UTC-5).
    expect(chicagoDayKey(new Date('2026-06-02T04:30:00Z'))).toBe('2026-06-01')
    expect(chicagoDayKey(new Date('2026-06-02T05:30:00Z'))).toBe('2026-06-02')
  })
})

describe('chicagoDayStart', () => {
  it('is 05:00Z in summer (CDT) and 06:00Z in winter (CST)', () => {
    expect(chicagoDayStart(new Date('2026-06-01T15:00:00Z')).toISOString()).toBe('2026-06-01T05:00:00.000Z')
    expect(chicagoDayStart(new Date('2026-01-15T15:00:00Z')).toISOString()).toBe('2026-01-15T06:00:00.000Z')
  })
  it('handles DST transition days', () => {
    // Spring forward 2026-03-08: midnight is still CST.
    expect(chicagoDayStart(new Date('2026-03-08T15:00:00Z')).toISOString()).toBe('2026-03-08T06:00:00.000Z')
    // Fall back 2026-11-01: midnight is still CDT.
    expect(chicagoDayStart(new Date('2026-11-01T15:00:00Z')).toISOString()).toBe('2026-11-01T05:00:00.000Z')
  })
})

describe('shouldCountOpen', () => {
  it('counts when never opened before', () => {
    expect(shouldCountOpen(null, new Date('2026-06-01T15:00:00Z'))).toBe(true)
    expect(shouldCountOpen(undefined, new Date('2026-06-01T15:00:00Z'))).toBe(true)
  })
  it('does not count twice on the same Chicago day', () => {
    const last = new Date('2026-06-01T15:00:00Z') // 10:00 CDT Jun 1
    const later = new Date('2026-06-02T04:30:00Z') // 23:30 CDT Jun 1
    expect(shouldCountOpen(last, later)).toBe(false)
  })
  it('counts again on the next Chicago day', () => {
    const last = new Date('2026-06-02T04:30:00Z') // 23:30 CDT Jun 1
    const next = new Date('2026-06-02T05:30:00Z') // 00:30 CDT Jun 2
    expect(shouldCountOpen(last, next)).toBe(true)
  })
})
