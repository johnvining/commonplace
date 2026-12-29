import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'

const dbState = vi.hoisted(() => ({
  getWritingPieces: vi.fn(),
  importWritingPieces: vi.fn(async (p: any) => ({ data: { data: p } })),
}))

vi.mock('../Database', () => ({
  types: { note: 'note', work: 'work', idea: 'idea', pile: 'pile', auth: 'auth' },
  getInfo: vi.fn(async () => ({ data: { data: {} } })),
  getRunningTimer: vi.fn(async () => ({ data: { data: null } })),
  getWritingPieces: (...a: any[]) => dbState.getWritingPieces(...a),
  importWritingPieces: (...a: any[]) => dbState.importWritingPieces(...a),
  saveWritingPiece: vi.fn(async () => ({ data: { data: {} } })),
  getWritingConfig: vi.fn(async () => ({ data: { data: null } })),
  saveWritingConfig: vi.fn(async () => ({ data: { data: {} } })),
  getSuggestions: vi.fn(async () => ({ data: { data: [] } })),
  getNick: vi.fn(async () => ({ data: { data: null } })),
  getNoteByNick: vi.fn(async () => ({ data: { data: null } })),
  getNotesPageForEntity: vi.fn(async () => ({ data: { data: [] } })),
  getRecordsWithFilter: vi.fn(async () => ({ data: { data: [] } })),
  getWritingRelated: vi.fn(async () => ({ data: { data: null } })),
  uploadWritingImage: vi.fn(async () => ({ data: { data: {} } })),
}))

import Writing from '../Writing'

const emptyRect = {
  x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0,
  width: 0, height: 0, toJSON: () => ({}),
}
Range.prototype.getClientRects = () =>
  Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => emptyRect as DOMRect

const KEY = 'writing-prototype-v1'
const piece = (id: string, title: string, text: string, updatedAt: string) => ({
  id, title, status: 'drafting', draftVersion: 1, updatedAt,
  files: [
    { id: 'draft', name: 'Main draft', kind: 'draft', text, createdAt: updatedAt },
    { id: 'scrap1', name: 'Scrap page', kind: 'scrap', text: '', createdAt: updatedAt },
  ],
})
const cached = piece('p1', 'Cached title', 'cached draft text\n', '2026-12-24T00:00:00.000Z')
const fromServer = piece('p1', 'Server title', 'server draft text\n', '2026-12-25T00:00:00.000Z')

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: any) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  dbState.importWritingPieces.mockImplementation(async (p: any) => ({ data: { data: p } }))
  localStorage.clear()
  window.history.replaceState(null, '', '/writing?piece=p1')
})
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers() })

describe('Writing editor first paint (#642)', () => {
  it('paints nothing from the cache until the server merge settles, then paints the merged piece once', async () => {
    localStorage.setItem(KEY, JSON.stringify([cached]))
    const server = deferred<any>()
    dbState.getWritingPieces.mockReturnValue(server.promise)

    const { container } = render(<Writing />)

    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(container.textContent).not.toContain('Cached title')
    expect(container.textContent).not.toContain('cached draft text')
    expect(container.textContent).not.toContain('Server title')

    server.resolve({ data: { data: [fromServer] } })

    expect(await screen.findByDisplayValue('Server title')).toBeTruthy()
    await waitFor(() => expect(container.textContent).toContain('server draft text'))
    expect(container.textContent).not.toContain('cached draft text')
    expect(container.textContent).not.toContain('Cached title')
  })

  it('on a fresh browser paints the server pieces, never the seed piece first', async () => {
    const server = deferred<any>()
    dbState.getWritingPieces.mockReturnValue(server.promise)

    const { container } = render(<Writing />)

    expect(container.textContent).not.toContain('Start writing here')
    expect(container.textContent).not.toContain('Untitled piece')

    server.resolve({ data: { data: [fromServer] } })

    expect(await screen.findByDisplayValue('Server title')).toBeTruthy()
    expect(container.textContent).not.toContain('Start writing here')
  })

  it('paints the cache only as the fallback when the server cannot be reached', async () => {
    localStorage.setItem(KEY, JSON.stringify([cached]))
    dbState.getWritingPieces.mockRejectedValue(new Error('offline'))

    const { container } = render(<Writing />)

    expect(await screen.findByDisplayValue('Cached title')).toBeTruthy()
    await waitFor(() => expect(container.textContent).toContain('cached draft text'))
  })

  it('paints the cache when the server hangs past the wait, so offline writing is not blocked forever', async () => {
    localStorage.setItem(KEY, JSON.stringify([cached]))
    dbState.getWritingPieces.mockReturnValue(new Promise(() => {}))
    vi.useFakeTimers()

    const { container } = render(<Writing />)
    expect(container.textContent).not.toContain('Cached title')

    await act(async () => { vi.advanceTimersByTime(10_000) })
    vi.useRealTimers()

    expect(await screen.findByDisplayValue('Cached title')).toBeTruthy()
    await waitFor(() => expect(container.textContent).toContain('cached draft text'))
  })
})
