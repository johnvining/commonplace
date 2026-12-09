import { describe, it, expect } from 'vitest'
import {
  bboxStyle,
  draftPhotoRefs,
  draftsMissingPage,
  overlaysForPage,
  pageButtonLabel,
} from '../ScanReview'

const draft = (over: any = {}) => ({
  _id: 'd1',
  batch: 'b1',
  order: 0,
  kind: 'passage',
  text: 'Words',
  take: '',
  pageLabel: '112',
  pages: [{ page: 'p1', bbox: { x: 0.1, y: 0.2, width: 0.5, height: 0.25 } }],
  status: 'pending',
  ...over,
})

describe('bboxStyle', () => {
  it('turns 0-1 fractions into percentage positioning', () => {
    expect(bboxStyle({ x: 0.1, y: 0.2, width: 0.5, height: 0.25 })).toEqual({
      left: '10%', top: '20%', width: '50%', height: '25%',
    })
    expect(bboxStyle(null)).toBeNull()
    expect(bboxStyle(undefined)).toBeNull()
  })
})

describe('draftsMissingPage', () => {
  it('counts only pending drafts without a page number', () => {
    const drafts = [
      draft({ _id: 'a' }),
      draft({ _id: 'b', pageLabel: '' }),
      draft({ _id: 'c', pageLabel: undefined }),
      draft({ _id: 'd', pageLabel: '', status: 'discarded' }),
      draft({ _id: 'e', pageLabel: '  ' }),
    ]
    expect(draftsMissingPage(drafts as any).map((d) => d._id)).toEqual(['b', 'c', 'e'])
  })
})

describe('overlaysForPage', () => {
  it('picks the box each draft has on the shown page', () => {
    const spanning = draft({
      _id: 's',
      pages: [
        { page: 'p1', bbox: { x: 0, y: 0.8, width: 1, height: 0.2 } },
        { page: 'p2', bbox: { x: 0, y: 0, width: 1, height: 0.3 } },
      ],
    })
    const noBox = draft({ _id: 'n', pages: [{ page: 'p2', bbox: null }] })
    const other = draft({ _id: 'o' })
    const onP2 = overlaysForPage([spanning, noBox, other] as any, 'p2')
    expect(onP2).toHaveLength(1)
    expect(onP2[0].draft._id).toBe('s')
    expect(onP2[0].bbox.height).toBe(0.3)
  })

  it('draws every region a draft has on the shown page', () => {
    const merged = draft({
      _id: 'm',
      pages: [
        { page: 'p1', bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.1 } },
        { page: 'p1', bbox: { x: 0.1, y: 0.6, width: 0.8, height: 0.1 } },
      ],
    })
    const overlays = overlaysForPage([merged] as any, 'p1')
    expect(overlays.map((o) => o.bbox.y)).toEqual([0.1, 0.6])
    expect(overlays.map((o) => o.refIndex)).toEqual([0, 1])
  })
})

describe('draftPhotoRefs', () => {
  it('lists each source photo once, in draft order, with its page label', () => {
    const pages = [
      { _id: 'p1', pageLabel: 'vii' },
      { _id: 'p2', pageLabel: 'xii' },
      { _id: 'p3' },
    ]
    const spanning = draft({
      pages: [
        { page: 'p1', bbox: { x: 0, y: 0.8, width: 1, height: 0.2 } },
        { page: 'p1', bbox: { x: 0, y: 0.9, width: 1, height: 0.1 } },
        { page: 'p2', bbox: { x: 0, y: 0, width: 1, height: 0.3 } },
        { page: 'p3', bbox: null },
      ],
    })

    expect(draftPhotoRefs(spanning as any, pages as any)).toEqual([
      { pageId: 'p1', label: 'p. vii', pageIndex: 0 },
      { pageId: 'p2', label: 'p. xii', pageIndex: 1 },
      { pageId: 'p3', label: 'Photo 3', pageIndex: 2 },
    ])
  })
})

describe('pageButtonLabel', () => {
  it('prefers the printed folio, falls back to photo order', () => {
    expect(pageButtonLabel({ pageLabel: '112' } as any, 0)).toBe('p. 112')
    expect(pageButtonLabel({} as any, 2)).toBe('Photo 3')
  })
})
