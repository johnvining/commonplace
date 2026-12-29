import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'

const note = {
  _id: 'note1',
  title: 'Building Under Regulation [215.]',
  text: 'Long note text. '.repeat(60),
  take: 'My take.',
  authors: [{ _id: 'a1', name: 'Steven Sinofsky' }],
  people: [],
  ideas: [{ _id: 'i1', name: 'Regulation' }],
  piles: [],
  images: ['first.jpg', 'second.jpg'],
  work: { _id: 'w1', name: 'Building Under Regulation [215.]', year: 2024, authors: [] },
  year: 2024,
}
const serverPieces = [{
  id: 'p1', title: 'Piece', status: 'drafting', draftVersion: 1,
  updatedAt: '2026-12-24T00:00:00.000Z',
  files: [
    { id: 'draft', name: 'Draft 1', kind: 'draft', text: 'See `n216849` here.\n' },
    { id: 'scrap1', name: 'Scrap', kind: 'scrap', text: '' },
  ],
}]
const getImagesForNote = vi.fn(async (_noteId: string, i: number) => ({
  data: new Blob([`image-${i}`], { type: 'image/jpeg' }),
}))

vi.mock('../Database', () => ({
  types: { note: 'note', work: 'work', idea: 'idea', pile: 'pile', auth: 'auth' },
  getInfo: vi.fn(async () => ({ data: { data: {} } })),
  getRunningTimer: vi.fn(async () => ({ data: { data: null } })),
  getWritingPieces: vi.fn(async () => ({ data: { data: serverPieces } })),
  importWritingPieces: vi.fn(async (p: any) => ({ data: { data: p } })),
  saveWritingPiece: vi.fn(async () => ({ data: { data: {} } })),
  getWritingConfig: vi.fn(async () => ({ data: { data: null } })),
  saveWritingConfig: vi.fn(async () => ({ data: { data: {} } })),
  getSuggestions: vi.fn(async () => ({ data: { data: [] } })),
  getNick: vi.fn(async () => ({ data: { data: null } })),
  getNoteByNick: vi.fn(async () => ({ data: { data: [note] } })),
  getNoteNick: vi.fn(async () => ({ data: { data: { key: 'n216849' } } })),
  getLinkedNotes: vi.fn(async () => ({ data: { data: [] } })),
  getNotesPageForEntity: vi.fn(async () => ({ data: { data: [] } })),
  getRecordsWithFilter: vi.fn(async () => ({ data: { data: [] } })),
  getImagesForNote: (...a: any[]) => (getImagesForNote as any)(...a),
  getWritingRelated: vi.fn(async () => ({
    data: { data: { query: 'q', ideas: [], notes: [
      { id: 'note1', nick: 'n216849', title: note.title, score: 0.5 },
    ] } },
  })),
}))

import Writing from '../Writing'

const emptyRect = {
  x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0,
  width: 0, height: 0, toJSON: () => ({}),
}
Range.prototype.getClientRects = () =>
  Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => emptyRect as DOMRect

let urlCount = 0
const createObjectURL = vi.fn(() => `blob:mock-${++urlCount}`)
const revokeObjectURL = vi.fn()
URL.createObjectURL = createObjectURL as any
URL.revokeObjectURL = revokeObjectURL as any

afterEach(() => {
  cleanup()
  localStorage.clear()
  getImagesForNote.mockClear()
  createObjectURL.mockClear()
  revokeObjectURL.mockClear()
  urlCount = 0
})

describe('writing opened note images (#630)', () => {
  it('loads image blobs for the opened note and revokes them on unmount', async () => {
    window.history.replaceState(null, '', '/writing?piece=p1')
    const { container, unmount } = render(
      <MemoryRouter><Writing /></MemoryRouter>
    )
    await waitFor(() =>
      expect(container.querySelector('.md-nick-pill')).not.toBeNull())
    fireEvent.keyDown(window, { key: 'R', ctrlKey: true, shiftKey: true })
    const related = await waitFor(() => {
      const el = container.querySelector('.writing-related-title')
      expect(el).not.toBeNull()
      return el!
    })
    fireEvent.click(related, { button: 0 })

    const imgs = await waitFor(() => {
      const els = Array.from(
        container.querySelectorAll('.writing-stack-commonplace .image-frame img')
      ) as HTMLImageElement[]
      expect(els).toHaveLength(2)
      expect(els.map((el) => el.getAttribute('src'))).toEqual([
        'blob:mock-1',
        'blob:mock-2',
      ])
      return els
    })
    expect(imgs).toHaveLength(2)
    expect(getImagesForNote).toHaveBeenCalledWith('note1', 1)
    expect(getImagesForNote).toHaveBeenCalledWith('note1', 2)

    unmount()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-1')
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-2')
  })
})
