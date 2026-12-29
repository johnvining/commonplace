import { describe, expect, it } from 'vitest'
import { rankByName } from '../src/utils/searchInput.js'

// First-paint order audit (2026-12-29): equal-ranked, same-name
// records must keep one deterministic order across fetches, or a
// silent refresh reshuffles the list. Pure test: synthetic
// fixtures only, no database.
describe('rankByName order stability', () => {
  it('breaks same-name ties by id, whatever the input order', () => {
    const docs = [
      { _id: 'w2', name: 'Selected Poems' },
      { _id: 'w1', name: 'Selected Poems' },
      { _id: 'w3', name: 'Selected Poems and Prose' },
    ]
    const forward = rankByName(docs, 'selected poems').map((d) => d._id)
    const reversed = rankByName([...docs].reverse(), 'selected poems').map(
      (d) => d._id
    )
    expect(forward).toEqual(['w1', 'w2', 'w3'])
    expect(reversed).toEqual(forward)
  })
})
