import { describe, it, expect } from 'vitest'
import {
  normalizeWords,
  scoreQuoteAgainstNote,
  matchQuoteToNotes,
} from '../src/utils/pdfHighlightMatch.js'

// Pure: no setup.js, no database. Matching a baked-in highlight
// quote to the Notes already on a Work; never creates a Note.
describe('pdf highlight note matching', () => {
  const notes = [
    {
      _id: 'a',
      text: 'The governmental politics of the intergovernmental system shaped every later bargain over representation and taxation in the republic.',
    },
    {
      _id: 'b',
      text: 'Rivers carry sediment downstream and deposit it across the floodplain during spring floods, building new land over time.',
    },
  ]

  it('normalizes ligatures, case, punctuation, hyphen breaks', () => {
    expect(normalizeWords('The ﬁnal inter- governmental, Politics!')).toEqual([
      'the',
      'final',
      'intergovernmental',
      'politics',
    ])
  })

  it('matches an exact quote', () => {
    const m = matchQuoteToNotes(notes[0].text, notes)
    expect(m.ok).toBe(true)
    expect(m.note._id).toBe('a')
    expect(m.reason).toBe('matched')
  })

  it('matches a tighter-boundary quote inside a longer Note', () => {
    const m = matchQuoteToNotes(
      'shaped every later bargain over representation and taxation',
      notes
    )
    expect(m.ok).toBe(true)
    expect(m.note._id).toBe('a')
  })

  it('matches despite OCR garble in a few words', () => {
    const m = matchQuoteToNotes(
      'Rivers carry sediment downstream and deposit it across the floodplain during spring floods',
      notes
    )
    expect(m.ok).toBe(true)
    expect(m.note._id).toBe('b')
    expect(scoreQuoteAgainstNote('Rivers carry sediment', notes[1].text).containment).toBe(1)
  })

  it('holds a quote with no matching Note', () => {
    const m = matchQuoteToNotes(
      'Friedman et al. 1998; Clayton and Attig 1989, bibliography entry',
      notes
    )
    expect(m.ok).toBe(false)
    expect(m.reason).toBe('no-match')
  })

  it('holds scraps under three words', () => {
    expect(matchQuoteToNotes('Turner', notes).reason).toBe('too-short')
    expect(matchQuoteToNotes('1875, and', notes).ok).toBe(false)
  })

  it('holds when two Notes match equally well', () => {
    const dup = [
      { _id: 'x', text: notes[0].text },
      { _id: 'y', text: notes[0].text },
    ]
    const m = matchQuoteToNotes(notes[0].text, dup)
    expect(m.ok).toBe(false)
    expect(m.ambiguous).toBe(true)
    expect(m.reason).toBe('ambiguous')
  })

  it('holds when the Work has no Notes', () => {
    const m = matchQuoteToNotes('some highlighted passage here', [])
    expect(m.ok).toBe(false)
    expect(m.reason).toBe('no-notes')
  })
})
