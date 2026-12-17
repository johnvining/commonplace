import { describe, it, expect } from 'vitest'
import { buildPdfNoteAnchors, buildPdfAnchorsByNote } from '../src/utils/pdfNoteAnchors.js'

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

  it('note-scoped: counts anchors whatever work they were filed under', () => {
    const map = buildPdfAnchorsByNote(pdfs, ['n1', 'n3'])
    expect(map.n1).toEqual([
      { pdfId: 'pdf1', anchorId: 'a1', page: 46 },
      { pdfId: 'pdf2', anchorId: 'a7', page: 46 },
      { pdfId: 'pdf1', anchorId: 'a2', page: 112 },
    ])
    // Filed under w2, but the anchor points at n3, so it counts.
    expect(map.n3).toEqual([{ pdfId: 'pdf1', anchorId: 'a5', page: 9 }])
    // Notes not asked for are left out.
    expect(map.n2).toBeUndefined()
    expect(map.n4).toBeUndefined()
  })

  it('note-scoped: no ids means every anchored note; junk pages skipped', () => {
    const map = buildPdfAnchorsByNote([
      ...pdfs,
      { _id: 'pdf3', highlights: [{ _id: 'a8', note: 'n5', page: 0 }, { _id: 'a9', note: null, page: 2 }] },
    ])
    expect(Object.keys(map).sort()).toEqual(['n1', 'n2', 'n3', 'n4'])
    expect(buildPdfAnchorsByNote([], ['n1'])).toEqual({})
    expect(buildPdfAnchorsByNote([{ _id: 'p' }], ['n1'])).toEqual({})
  })
})
