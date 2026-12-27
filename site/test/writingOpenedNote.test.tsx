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
  images: [],
  imageUrls: [],
  embeddingHash: 'x',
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

afterEach(() => { cleanup(); localStorage.clear() })

describe('writing opened note', () => {
  it('shows the normal Commonplace note card with copy-nick', async () => {
    const writeText = vi.fn(async () => {})
    Object.assign(navigator, { clipboard: { writeText } })
    window.history.replaceState(null, '', '/writing?piece=p1')
    const { container } = render(
      <MemoryRouter><Writing /></MemoryRouter>
    )
    await waitFor(() =>
      expect(container.querySelector('.md-nick-pill')).not.toBeNull())
    // Open via Related (Ctrl+Shift+R, click the note): same stack
    // rendering as clicking the nick pill, which needs real
    // CodeMirror mouse selection jsdom cannot do.
    fireEvent.keyDown(window, { key: 'R', ctrlKey: true, shiftKey: true })
    const related = await waitFor(() => {
      const el = container.querySelector('.writing-related-title')
      expect(el).not.toBeNull()
      return el!
    })
    fireEvent.click(related, { button: 0 })

    const card = await waitFor(() => {
      const el = container.querySelector('.writing-stack-commonplace .note-full.outer')
      expect(el).not.toBeNull()
      return el!
    })
    // Normal Commonplace order: title, text, take, citation,
    // pills, action bar. Full text, not list-clamped.
    const title = card.querySelector('.title')!
    const text = card.querySelector('.note-text')!
    const take = card.querySelector('.note-take')!
    const citation = card.querySelector('.citation')!
    const before = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(title.textContent).toContain('Building Under Regulation')
    expect(before(title, text)).toBe(true)
    expect(before(text, take)).toBe(true)
    expect(before(take, citation)).toBe(true)
    expect(text.className).not.toContain('clamped')
    expect(card.querySelector('.idea.label')?.textContent).toContain('Regulation')

    // Copy nick in the card action bar and in the pane head.
    const copies = container.querySelectorAll('.click-to-copy-nick')
    expect(copies.length).toBeGreaterThanOrEqual(2)
    for (const c of copies) expect(c.textContent).toContain('n216849')
    fireEvent.click(copies[0])
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('n216849'))
  })
})
