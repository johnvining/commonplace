import { describe, it, expect } from 'vitest'
import { buildPdfNoteAnchors } from '../src/utils/pdfNoteAnchors.js'

// Pure: no setup.js, no database.
describe('pdf note anchors for a work', () => {
  const pdfs = [
    {
      _id: 'pdf1',
      highlights: [
        { _id: 'a1', note: 'n1', work: 'w1', page: 46 },
        { _id: 'a2', note: 'n1', work: 'w1', page: 112 },
        // Second piece, same page: one chip entry.
        { _id: 'a3', note: 'n1', work: 'w1', page: 46 },
        { _id: 'a4', note: 'n2', work: 'w1', page: 3 },
        // Filed under another Work sharing the file: skipped.
        { _id: 'a5', note: 'n3', work: 'w2', page: 9 },
        // No Work recorded (older import): counts.
        { _id: 'a6', note: 'n4', page: 7 },
      ],
    },
    {
      _id: 'pdf2',
      highlights: [{ _id: 'a7', note: 'n1', work: 'w1', page: 46 }],
    },
  ]

  it('groups anchors by note in page order, deduped per pdf+page', () => {
    const map = buildPdfNoteAnchors(pdfs, 'w1')
    expect(map.n1).toEqual([
      { pdfId: 'pdf1', anchorId: 'a1', page: 46 },
      { pdfId: 'pdf2', anchorId: 'a7', page: 46 },
      { pdfId: 'pdf1', anchorId: 'a2', page: 112 },
    ])
    expect(map.n2).toEqual([{ pdfId: 'pdf1', anchorId: 'a4', page: 3 }])
    expect(map.n4).toEqual([{ pdfId: 'pdf1', anchorId: 'a6', page: 7 }])
  })

  it('skips anchors filed under a different work', () => {
    expect(buildPdfNoteAnchors(pdfs, 'w1').n3).toBeUndefined()
    expect(buildPdfNoteAnchors(pdfs, 'w2').n3).toEqual([
      { pdfId: 'pdf1', anchorId: 'a5', page: 9 },
    ])
  })

  it('handles no pdfs and missing highlights', () => {
    expect(buildPdfNoteAnchors([], 'w1')).toEqual({})
    expect(buildPdfNoteAnchors([{ _id: 'p' }], 'w1')).toEqual({})
  })
})
