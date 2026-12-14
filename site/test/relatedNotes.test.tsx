import { describe, it, expect } from 'vitest'
import { pickRelated, relatedQuery } from '../RelatedNotes'

const notes = (...ids: string[]) => ids.map((_id) => ({ _id }))

describe('pickRelated', () => {
  it('drops the note itself and linked notes, refilling to five', () => {
    const candidates = notes('self', 'linked1', 'a', 'b', 'linked2', 'c', 'd', 'e', 'f')
    const picked = pickRelated(candidates, ['self', 'linked1', 'linked2'])
    expect(picked.map((n) => n._id)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('keeps search order and removes repeats within the results', () => {
    const picked = pickRelated(notes('b', 'a', 'b', 'c'), [])
    expect(picked.map((n) => n._id)).toEqual(['b', 'a', 'c'])
  })

  it('returns fewer than five when there are not enough candidates', () => {
    expect(pickRelated(notes('a', 'linked'), ['linked'])).toHaveLength(1)
    expect(pickRelated([], [])).toEqual([])
  })
})

describe('relatedQuery', () => {
  it('joins title, text and take, and caps the length', () => {
    expect(relatedQuery({ title: 'T', text: 'body', take: 'my take' })).toBe('T. body. my take')
    expect(relatedQuery({ text: 'x'.repeat(5000) })).toHaveLength(2000)
    expect(relatedQuery({})).toBe('')
  })
})
