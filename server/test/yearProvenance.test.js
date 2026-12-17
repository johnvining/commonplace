import { describe, expect, it } from 'vitest'
import { planYearProvenance, InvalidProvenanceError } from '../src/utils/yearProvenance.js'

// Pure tests only: no DB, no setup.js (mongodb-memory-server ban).

describe('planYearProvenance', () => {
  it('accepts each known source and null', () => {
    for (const source of ['ai', 'publishedAt', 'page', 'url', 'lookup', null]) {
      expect(planYearProvenance({ yearsSource: source }, 2020).yearsSource).toBe(source)
    }
  })

  it('rejects an unknown source', () => {
    expect(() => planYearProvenance({ yearsSource: 'guess' }, 2020))
      .toThrow(InvalidProvenanceError)
    expect(() => planYearProvenance({ yearsSource: 42 }, 2020))
      .toThrow(InvalidProvenanceError)
  })

  it('validates basis type and length', () => {
    expect(planYearProvenance({ yearsBasis: 'catalog record' }, 2020).yearsBasis)
      .toBe('catalog record')
    expect(planYearProvenance({ yearsBasis: null }, 2020).yearsBasis).toBeNull()
    expect(() => planYearProvenance({ yearsBasis: 'x'.repeat(501) }, 2020))
      .toThrow(InvalidProvenanceError)
    expect(() => planYearProvenance({ yearsBasis: 2020 }, 2020))
      .toThrow(InvalidProvenanceError)
  })

  it('validates and normalizes yearsCheckedAt', () => {
    const out = planYearProvenance({ yearsCheckedAt: '2026-12-16T00:00:00Z' }, 2020)
    expect(out.yearsCheckedAt).toBeInstanceOf(Date)
    expect(out.yearsCheckedAt.toISOString()).toBe('2026-12-16T00:00:00.000Z')
    expect(planYearProvenance({ yearsCheckedAt: null }, 2020).yearsCheckedAt).toBeNull()
    expect(() => planYearProvenance({ yearsCheckedAt: 'not a date' }, 2020))
      .toThrow(InvalidProvenanceError)
    expect(() => planYearProvenance({ yearsCheckedAt: 123 }, 2020))
      .toThrow(InvalidProvenanceError)
  })

  it('a manual year change without provenance clears stale provenance', () => {
    const out = planYearProvenance({ year: 1921 }, 2026)
    expect(out.year).toBe(1921)
    expect(out.yearsSource).toBeNull()
    expect(out.yearsBasis).toBeNull()
    expect(out.yearsCheckedAt).toBeNull()
  })

  it('clearing the year clears provenance too', () => {
    const out = planYearProvenance({ year: null }, 2026)
    expect(out.yearsSource).toBeNull()
    expect(out.yearsBasis).toBeNull()
  })

  it('echoing the same year back leaves provenance alone', () => {
    const out = planYearProvenance({ year: 1921, name: 'x' }, 1921)
    expect('yearsSource' in out).toBe(false)
    expect('yearsBasis' in out).toBe(false)
  })

  it('a year change with provenance keeps the supplied provenance', () => {
    const out = planYearProvenance(
      { year: 1921, yearsSource: 'lookup', yearsBasis: 'museum record' }, 2026)
    expect(out.yearsSource).toBe('lookup')
    expect(out.yearsBasis).toBe('museum record')
  })

  it('provenance-only updates pass through (backfill)', () => {
    const out = planYearProvenance(
      { yearsSource: 'lookup', yearsBasis: 'first edition record' }, 1921)
    expect(out.yearsSource).toBe('lookup')
    expect('year' in out).toBe(false)
  })

  it('unrelated updates are untouched', () => {
    expect(planYearProvenance({ name: 'x' }, 1921)).toEqual({ name: 'x' })
  })
})
