import { describe, it, expect } from 'vitest'
import {
  chunkCoveredByHighlight,
  chunkPageText,
  pageTextFromItems,
  rankPdfChunks,
  snippetForQuery,
  weightedSearchScore,
} from '../src/utils/pdfText.js'

// Pure: no setup.js, no database (mongodb-memory-server ban).
// Text-layer joining, chunking, highlight suppression and the
// PDF-passage ranking rules only. No OCR anywhere: a page with no
// text items yields no text and no chunks.
describe('pdf text layer joining', () => {
  it('joins fragments and line ends into readable text', () => {
    const text = pageTextFromItems([
      { str: 'The aqueducts', hasEOL: false },
      { str: 'of Rome', hasEOL: true },
      { str: 'carried water', hasEOL: true },
    ])
    expect(text).toBe('The aqueducts of Rome\ncarried water')
  })

  it('rejoins a word hyphenated across a line break', () => {
    const text = pageTextFromItems([
      { str: 'an aqua-', hasEOL: true },
      { str: 'duct in use', hasEOL: true },
    ])
    expect(text).toBe('an aquaduct in use')
  })

  it('a page with no text layer yields nothing', () => {
    expect(pageTextFromItems([])).toBe('')
    expect(chunkPageText('')).toEqual([])
  })
})

describe('pdf chunking', () => {
  it('keeps a short page as one chunk', () => {
    expect(chunkPageText('One short page of text.')).toEqual([
      'One short page of text.',
    ])
  })

  it('splits a long page into bounded overlapping chunks', () => {
    const sentence = 'The channel carried water across the valley floor. '
    const text = sentence.repeat(80).trim()
    const chunks = chunkPageText(text, 600, 120)
    expect(chunks.length).toBeGreaterThan(3)
    for (const chunk of chunks) {
      // Overlap tail + packed sentences can exceed the cap by the
      // overlap, never by a whole extra sentence run.
      expect(chunk.length).toBeLessThanOrEqual(600 + 120)
    }
    // Overlap: the start of a later chunk repeats text from the
    // end of the chunk before it.
    const tailWords = chunks[0].split(' ').slice(-6).join(' ')
    expect(chunks[1]).toContain(tailWords.split(' ').slice(0, 3).join(' '))
  })
})

describe('pdf snippet', () => {
  it('centres on the query phrase', () => {
    const text = 'a '.repeat(200) + 'aqueducts of Rome ' + 'b '.repeat(200)
    const snippet = snippetForQuery(text, 'aqueducts', 120)
    expect(snippet).toContain('aqueducts of Rome')
    expect(snippet.length).toBeLessThanOrEqual(124)
  })

  it('shows the head for a semantic-only hit', () => {
    const snippet = snippetForQuery('word '.repeat(200), 'absent phrase', 60)
    expect(snippet.startsWith('word word')).toBe(true)
    expect(snippet.endsWith('…')).toBe(true)
  })
})

describe('highlight suppression', () => {
  const chunk =
    'The aqueducts of Rome carried water from distant springs into the city, ' +
    'feeding baths, fountains and households across every district.'

  it('suppresses a chunk already held as a highlight quote', () => {
    expect(
      chunkCoveredByHighlight(chunk, [
        'The aqueducts of Rome carried water from distant springs into the city',
      ])
    ).toBe(true)
  })

  it('a short quote does not suppress a whole chunk', () => {
    expect(chunkCoveredByHighlight(chunk, ['aqueducts of Rome'])).toBe(false)
  })

  it('an unrelated quote does not suppress', () => {
    expect(
      chunkCoveredByHighlight(chunk, [
        'An entirely different passage about roads and milestones in Gaul',
      ])
    ).toBe(false)
  })
})

describe('pdf passage ranking', () => {
  const cand = (id, pdfId, page, keyword, semantic) => ({
    id,
    pdfId,
    page,
    keyword,
    semantic,
  })

  it('ranks keyword over semantic at the note-search weights', () => {
    const ranked = rankPdfChunks([
      cand('a', 'p1', 1, 0, 0.9),
      cand('b', 'p2', 1, 1, 0),
    ])
    expect(ranked.map((r) => r.id)).toEqual(['b', 'a'])
    expect(ranked[1].semanticOnly).toBe(true)
  })

  it('keeps the best chunk per page and caps pages per PDF', () => {
    const ranked = rankPdfChunks([
      cand('a', 'p1', 1, 1, 0),
      cand('b', 'p1', 1, 0.9, 0),
      cand('c', 'p1', 2, 0.8, 0),
      cand('d', 'p1', 3, 0.7, 0),
      cand('e', 'p2', 1, 0.6, 0),
    ])
    expect(ranked.map((r) => r.id)).toEqual(['a', 'c', 'e'])
  })

  it('drops weak matches under the hybrid floor', () => {
    const ranked = rankPdfChunks([
      cand('a', 'p1', 1, 0, 0.3),
      cand('b', 'p2', 1, 0.1, 0),
    ])
    expect(ranked).toEqual([])
  })
})

describe('unified search weighting', () => {
  it('at equal relevance: highlighted note, then note, then PDF passage', () => {
    const hybrid = 0.8
    expect(weightedSearchScore('highlightedNote', hybrid)).toBeGreaterThan(
      weightedSearchScore('note', hybrid)
    )
    expect(weightedSearchScore('note', hybrid)).toBeGreaterThan(
      weightedSearchScore('pdfPassage', hybrid)
    )
  })

  it('a strongly relevant passage still surfaces above a weak note', () => {
    expect(weightedSearchScore('pdfPassage', 0.95)).toBeGreaterThan(
      weightedSearchScore('note', 0.3)
    )
    expect(weightedSearchScore('pdfPassage', 0.95)).toBeGreaterThan(
      weightedSearchScore('highlightedNote', 0.3)
    )
  })
})
