import { describe, it, expect } from 'vitest'
import { findHighlightIndex, findHighlightRange } from '../articleHighlights'

describe('findHighlightIndex', () => {
  it('finds a unique occurrence', () => {
    const full = 'The cat sat. The dog ran.'
    expect(findHighlightIndex(full, { text: 'dog' })).toBe(full.indexOf('dog'))
  })

  it('returns -1 when the text is absent or empty', () => {
    expect(findHighlightIndex('hello world', { text: 'goodbye' })).toBe(-1)
    expect(findHighlightIndex('hello world', { text: '' })).toBe(-1)
    expect(findHighlightIndex('', { text: 'hello' })).toBe(-1)
  })

  it('disambiguates repeated text by prefix', () => {
    const full = 'alpha beta gamma. delta beta epsilon.'
    const second = full.indexOf('beta', full.indexOf('beta') + 1)
    expect(
      findHighlightIndex(full, { text: 'beta', prefix: 'delta ', suffix: '' }),
    ).toBe(second)
    expect(
      findHighlightIndex(full, { text: 'beta', prefix: 'alpha ', suffix: '' }),
    ).toBe(full.indexOf('beta'))
  })

  it('disambiguates repeated text by suffix', () => {
    const full = 'the bank of the river, the bank of England'
    const second = full.indexOf('bank', full.indexOf('bank') + 1)
    expect(
      findHighlightIndex(full, { text: 'bank', suffix: ' of England' }),
    ).toBe(second)
    expect(
      findHighlightIndex(full, { text: 'bank', suffix: ' of the river' }),
    ).toBe(full.indexOf('bank'))
  })

  it('uses prefix and suffix together when one alone ties', () => {
    const full = 'x marks the spot. y marks the spot. x marks the end.'
    // Prefix alone matches occurrences 1 and 3; suffix picks the first.
    expect(
      findHighlightIndex(full, { text: 'marks', prefix: 'x ', suffix: ' the spot' }),
    ).toBe(full.indexOf('marks'))
    expect(
      findHighlightIndex(full, { text: 'marks', prefix: 'x ', suffix: ' the end' }),
    ).toBe(full.lastIndexOf('marks'))
  })

  it('falls back to the first occurrence with no context', () => {
    const full = 'one fish two fish'
    expect(findHighlightIndex(full, { text: 'fish' })).toBe(full.indexOf('fish'))
    expect(
      findHighlightIndex(full, { text: 'fish', prefix: 'no match ', suffix: ' none' }),
    ).toBe(full.indexOf('fish'))
  })

  it('matches across whitespace differences and maps back to original offsets', () => {
    const full = 'First line\n\n  second   part here.'
    const range = findHighlightRange(full, { text: 'line second part' })
    expect(range).not.toBeNull()
    expect(full.slice(range!.start, range!.end)).toBe('line\n\n  second   part')
  })

  it('folds curly quotes in the saved text', () => {
    const full = 'He said "hello" and left.'
    expect(findHighlightIndex(full, { text: '“hello”' })).toBe(full.indexOf('"hello"'))
  })

  it('returns a range covering exactly the highlight', () => {
    const full = 'aaa bbb ccc bbb ddd'
    const range = findHighlightRange(full, {
      text: 'bbb',
      prefix: 'ccc ',
      suffix: ' ddd',
    })
    expect(range).toEqual({ start: 12, end: 15 })
    expect(full.slice(range!.start, range!.end)).toBe('bbb')
  })
})
