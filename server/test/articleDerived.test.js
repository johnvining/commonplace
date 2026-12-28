// Pure tests for derived article fields (#623): no setup.js, no
// Mongo, no network, never mongodb-memory-server.
import { describe, expect, it } from 'vitest'
import {
  deriveHighlightTexts,
  readingMinutesFor,
} from '../src/utils/articleDerived.js'

describe('deriveHighlightTexts', () => {
  it('derives text from the note, ignoring the stored copy', () => {
    const out = deriveHighlightTexts(
      [{ note: 'n1', text: 'stale copy', prefix: 'a' }],
      new Map([['n1', 'note text']])
    )
    expect(out).toEqual([{ note: 'n1', text: 'note text', prefix: 'a' }])
  })

  it('falls back to the stored copy when the note is gone', () => {
    const out = deriveHighlightTexts(
      [{ note: 'gone', text: 'stored copy' }],
      new Map()
    )
    expect(out[0].text).toBe('stored copy')
  })

  it('yields empty text when neither source has any', () => {
    expect(deriveHighlightTexts([{ note: 'n1' }], new Map())[0].text).toBe('')
    expect(deriveHighlightTexts(undefined, new Map())).toEqual([])
  })
})

describe('readingMinutesFor', () => {
  it('is zero for empty and rounds up at 200 wpm', () => {
    expect(readingMinutesFor(0)).toBe(0)
    expect(readingMinutesFor(1)).toBe(1)
    expect(readingMinutesFor(200)).toBe(1)
    expect(readingMinutesFor(201)).toBe(2)
  })
})
