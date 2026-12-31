import { describe, it, expect } from 'vitest'
import { ageAtYear, formatYear, yearsLabel, retiredNickMessage, wornClass } from '../utils'

describe('formatYear', () => {
  it('shows years before 1 as BC (#361)', () => {
    expect(formatYear(-300)).toBe('300 BC')
    expect(formatYear('-300')).toBe('300 BC')
  })

  it('leaves CE years and missing years alone', () => {
    expect(formatYear(1999)).toBe('1999')
    expect(formatYear(undefined)).toBe('')
  })

  it('applies to year ranges', () => {
    expect(yearsLabel({ birth_year: -384, death_year: -322 })).toBe('384 BC–322 BC')
  })
})

describe('ageAtYear (#444)', () => {
  it('calculates an author age from birth and work years', () => {
    expect(ageAtYear(1842, 1890)).toBe(48)
    expect(ageAtYear('1842', '1890')).toBe(48)
    expect(ageAtYear(1842, 1842)).toBe(0)
  })

  it('returns no age when either year is missing or the work predates birth', () => {
    expect(ageAtYear(undefined, 1890)).toBeNull()
    expect(ageAtYear(1842, '')).toBeNull()
    expect(ageAtYear('unknown', 1890)).toBeNull()
    expect(ageAtYear(1842, 1800)).toBeNull()
  })

  it('handles BC years without inventing a year zero', () => {
    expect(ageAtYear(-384, -350)).toBe(34)
    expect(ageAtYear(-4, 65)).toBe(68)
  })

  it('shows no age for a work dated after a known death year', () => {
    expect(ageAtYear(-384, -322, -322)).toBe(62)
    expect(ageAtYear(-384, 2001, -322)).toBeNull()
    expect(ageAtYear(1842, 2020, 1924)).toBeNull()
  })
})

describe('retiredNickMessage (#366)', () => {
  it('names what a deleted nick pointed to', () => {
    expect(retiredNickMessage('w123456', { name: 'Bowling Alone', retiredAt: null }))
      .toBe('w123456 pointed to “Bowling Alone”, which was deleted.')
    expect(retiredNickMessage('w123456', { name: 'X', retiredAt: '2026-11-03T12:00:00Z' })).toMatch(/deleted on .*2026\.$/)
  })

  it('says less for nicks retired before names were kept', () => {
    expect(retiredNickMessage('n1', {})).toBe('n1 pointed to something that has since been deleted.')
  })
})

describe('wornClass Fibonacci thresholds (#655)', () => {
  it('maps every boundary to its stripe class', () => {
    const cases: [number | null | undefined, string][] = [
      [0, ''], [null, ''], [undefined, ''],
      [1, ' worn-1'], [2, ' worn-1'],
      [3, ' worn-2'], [4, ' worn-2'],
      [5, ' worn-3'], [7, ' worn-3'],
      [8, ' worn-4'], [12, ' worn-4'],
      [13, ' worn-5'], [20, ' worn-5'],
      [21, ' worn-6'], [33, ' worn-6'],
      [34, ' worn-7'], [54, ' worn-7'],
      [55, ' worn-8'], [100, ' worn-8'],
    ]
    for (const [n, cls] of cases) expect(wornClass(n)).toBe(cls)
  })
})

