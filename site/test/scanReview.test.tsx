import React from 'react'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import ScanReview, {
  bboxStyle,
  draftPhotoRefs,
  draftsMissingPage,
  overlaysForPage,
  pageButtonLabel,
} from '../ScanReview'

const getScan = vi.fn()
const getScanPageImage = vi.fn((..._args: any[]) => new Promise(() => {}))
const updateScanDraft = vi.fn().mockResolvedValue({})
const mergeScanDraftWithNext = vi.fn().mockResolvedValue({})

vi.mock('../Database', () => ({
  getScan: (...args: any[]) => getScan(...args),
  getScanPageImage: (...args: any[]) => getScanPageImage(...args),
  updateScanDraft: (...args: any[]) => updateScanDraft(...args),
  mergeScanDraftWithNext: (...args: any[]) => mergeScanDraftWithNext(...args),
  approveScanDraft: vi.fn().mockResolvedValue({}),
  approveAllScanDrafts: vi.fn().mockResolvedValue({}),
  splitScanDraft: vi.fn().mockResolvedValue({}),
  discardScanDraft: vi.fn().mockResolvedValue({}),
  extractScan: vi.fn().mockResolvedValue({}),
  deleteScan: vi.fn().mockResolvedValue({}),
}))

vi.mock('autosize', () => ({
  default: Object.assign(vi.fn(), { update: vi.fn() }),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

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

describe('ScanReview merge with next', () => {
  it('saves both drafts and shows the merged text and takes returned by the server', async () => {
    const page = {
      _id: 'p1',
      batch: 'b1',
      work: 'w1',
      order: 0,
      image: 'page.jpg',
      pageLabel: '1',
      extractionStatus: 'extracted',
    }
    const first = draft({
      _id: 'd1',
      order: 0,
      kind: 'marginalia',
      text: 'Annotation words',
      take: 'First pencil take',
      pageLabel: '1',
    })
    const second = draft({
      _id: 'd2',
      order: 1,
      kind: 'passage',
      text: 'Next printed text',
      take: 'Next pencil take',
      pageLabel: '2',
    })
    const merged = draft({
      _id: 'd1',
      order: 0,
      kind: 'passage',
      text: 'Edited annotation words Edited next printed text',
      take: 'Edited first take\n\nEdited next take',
      pageLabel: '1–2',
      pages: [...first.pages, ...second.pages],
    })
    const scan = (drafts: any[]) => ({
      data: {
        data: {
          batch: { _id: 'b1', work: 'w1', status: 'review' },
          pages: [page],
          drafts,
        },
      },
    })
    getScan
      .mockResolvedValueOnce(scan([first, second]))
      .mockResolvedValueOnce(scan([merged]))

    const { container } = render(
      <MemoryRouter initialEntries={['/work/w1/scan/b1']}>
        <Routes>
          <Route path="/work/:id/scan/:batchId" element={<ScanReview />} />
        </Routes>
      </MemoryRouter>
    )

    const firstText = await waitFor(() => {
      const el = container.querySelector<HTMLTextAreaElement>('#scan-text-d1')
      expect(el?.value).toBe('Annotation words')
      return el!
    })
    const secondText = container.querySelector<HTMLTextAreaElement>('#scan-text-d2')!
    const takes = container.querySelectorAll<HTMLTextAreaElement>('.scan-draft-take')

    fireEvent.change(firstText, { target: { value: 'Edited annotation words' } })
    fireEvent.change(secondText, { target: { value: 'Edited next printed text' } })
    fireEvent.change(takes[0], { target: { value: 'Edited first take' } })
    fireEvent.change(takes[1], { target: { value: 'Edited next take' } })

    fireEvent.click(screen.getAllByText('Merge with next')[0])

    await waitFor(() => {
      expect(container.querySelector<HTMLTextAreaElement>('#scan-text-d1')?.value).toBe(
        'Edited annotation words Edited next printed text'
      )
    })
    expect(container.querySelector<HTMLTextAreaElement>('.scan-draft-take')?.value).toBe(
      'Edited first take\n\nEdited next take'
    )
    expect(updateScanDraft).toHaveBeenCalledWith('d1', {
      text: 'Edited annotation words',
      take: 'Edited first take',
      pageLabel: '1',
    })
    expect(updateScanDraft).toHaveBeenCalledWith('d2', {
      text: 'Edited next printed text',
      take: 'Edited next take',
      pageLabel: '2',
    })
    expect(mergeScanDraftWithNext).toHaveBeenCalledWith('d1')
    expect(container.querySelector('#scan-text-d2')).toBeNull()
  })
})
