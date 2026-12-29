import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'

const dbState = vi.hoisted(() => ({
  getInfo: vi.fn(),
  getAuthNick: vi.fn(),
  getWorkNick: vi.fn(),
  getPileNick: vi.fn(),
  getRecordsWithFilter: vi.fn(),
  getNotesPageForEntity: vi.fn(),
  getAuthorCredits: vi.fn(),
  getNotesAboutAuthor: vi.fn(),
  getScansForWork: vi.fn(),
  listPdfsForWork: vi.fn(),
  getTimeEntries: vi.fn(),
  getFormer: vi.fn(),
}))

vi.mock('../Database', () => ({
  types: { auth: 'auth', work: 'work', idea: 'idea', pile: 'pile', note: 'note', time: 'time' },
  getInfo: (...a: any[]) => dbState.getInfo(...a),
  getAuthNick: (...a: any[]) => dbState.getAuthNick(...a),
  getWorkNick: (...a: any[]) => dbState.getWorkNick(...a),
  getPileNick: (...a: any[]) => dbState.getPileNick(...a),
  getRecordsWithFilter: (...a: any[]) => dbState.getRecordsWithFilter(...a),
  getNotesPageForEntity: (...a: any[]) => dbState.getNotesPageForEntity(...a),
  notePageTotal: (r: any) => r?.data?.total ?? null,
  getAuthorCredits: (...a: any[]) => dbState.getAuthorCredits(...a),
  getNotesAboutAuthor: (...a: any[]) => dbState.getNotesAboutAuthor(...a),
  getScansForWork: (...a: any[]) => dbState.getScansForWork(...a),
  listPdfsForWork: (...a: any[]) => dbState.listPdfsForWork(...a),
  getTimeEntries: (...a: any[]) => dbState.getTimeEntries(...a),
  getFormer: (...a: any[]) => dbState.getFormer(...a),
  recordOpened: vi.fn(),
  updateRecord: vi.fn(),
  deleteRecord: vi.fn(),
}))

vi.mock('../ResultWork', () => ({ default: ({ work }: any) => <div>{work.name}</div> }))
vi.mock('../NoteResult', () => ({ default: ({ note }: any) => <div>{note.text}</div> }))
vi.mock('../NoteList', () => ({ default: () => <div>NotesListMarker</div> }))
vi.mock('../WorkPdfs', () => ({
  WorkPdfsList: ({ pdfs }: any) => <div>{(pdfs ?? []).map((p: any) => p.filename).join(',')}</div>,
  WorkPdfsAdd: () => null,
}))
vi.mock('../PinButton', () => ({ TopLevelStarButton: () => null }))
vi.mock('../ImageUploader', () => ({ default: () => null }))
vi.mock('../ReadArticleLink', () => ({ default: () => null }))
vi.mock('../PileListForItem', () => ({ default: () => null }))
vi.mock('../AuthorsChipList', () => ({ default: () => null }))
vi.mock('../PilesPillList', () => ({ default: () => null }))
vi.mock('../IdeasPillList', () => ({ default: () => null }))
vi.mock('../Autocomplete', () => ({ default: () => null }))

import Author from '../Author'
import Work from '../Work'
import Pile from '../Pile'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: any) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Author first paint (#641)', () => {
  it('paints nothing until header, works, credits, about, and chained notes settle', async () => {
    const info = deferred<any>(); const nick = deferred<any>(); const works = deferred<any>()
    const credits = deferred<any>(); const about = deferred<any>(); const notes = deferred<any>()
    dbState.getInfo.mockReturnValue(info.promise)
    dbState.getAuthNick.mockReturnValue(nick.promise)
    dbState.getRecordsWithFilter.mockReturnValue(works.promise)
    dbState.getAuthorCredits.mockReturnValue(credits.promise)
    dbState.getNotesAboutAuthor.mockReturnValue(about.promise)
    dbState.getNotesPageForEntity.mockReturnValue(notes.promise)

    render(
      <MemoryRouter initialEntries={['/auth/a1']}>
        <Routes><Route path="/auth/:id" element={<Author setPageTitle={() => {}} />} /></Routes>
      </MemoryRouter>
    )
    info.resolve({ data: { data: { name: 'Ada Author' } } })
    nick.resolve({ data: { data: { key: 'a1' } } })
    works.resolve({ data: { data: [{ _id: 'w1', name: 'Work One' }] } })
    credits.resolve({ data: { data: { edited: [{ _id: 'w2', name: 'Edited Work' }], translated: [] } } })
    await flush()
    // About-notes and the author-only notes (chained after works) are
    // still in flight: an early paint here would shift when they land.
    expect(screen.queryByText('Ada Author')).toBeNull()
    expect(screen.queryByText('Work One')).toBeNull()

    about.resolve({ data: { data: [{ _id: 'n2', text: 'About note' }], total: 1 } })
    notes.resolve({ data: { data: [{ _id: 'n1', text: 'Author note', work: null }], total: 1 } })
    expect(await screen.findByText('Ada Author')).toBeTruthy()
    expect(screen.getByText('Work One')).toBeTruthy()
    expect(screen.getByText('Edited Work')).toBeTruthy()
    expect(screen.getByText('Author note')).toBeTruthy()
    expect(screen.getByText('About note')).toBeTruthy()
    const order = ['Work One', 'Edited Work', 'Author note', 'About note'].map(
      (t) => screen.getByText(t).compareDocumentPosition(screen.getByText('Ada Author')) && document.body.textContent!.indexOf(t)
    )
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('paints the settled empty page when a section fetch fails, instead of waiting forever', async () => {
    dbState.getInfo.mockResolvedValue({ data: { data: { name: 'Ada Author' } } })
    dbState.getAuthNick.mockResolvedValue({ data: { data: { key: 'a1' } } })
    dbState.getRecordsWithFilter.mockRejectedValue(new Error('offline'))
    dbState.getAuthorCredits.mockResolvedValue({ data: { data: { edited: [], translated: [] } } })
    dbState.getNotesAboutAuthor.mockResolvedValue({ data: { data: [], total: 0 } })
    dbState.getNotesPageForEntity.mockResolvedValue({ data: { data: [], total: 0 } })
    render(
      <MemoryRouter initialEntries={['/auth/a1']}>
        <Routes><Route path="/auth/:id" element={<Author setPageTitle={() => {}} />} /></Routes>
      </MemoryRouter>
    )
    expect(await screen.findByText('Ada Author')).toBeTruthy()
  })
})

describe('Work first paint (#641)', () => {
  it('paints nothing until header, scans, and PDFs settle', async () => {
    const info = deferred<any>(); const scans = deferred<any>(); const pdfs = deferred<any>()
    dbState.getInfo.mockResolvedValue({ data: { data: { name: 'Work Title', authors: [], editors: [], translators: [], piles: [], ideas: [], pdfCount: 0 } } })
    dbState.getWorkNick.mockResolvedValue({ data: { data: { key: 'w1' } } })
    dbState.getScansForWork.mockReturnValue(scans.promise)
    dbState.listPdfsForWork.mockReturnValue(pdfs.promise)
    render(
      <MemoryRouter initialEntries={['/work/w1']}>
        <Routes><Route path="/work/:id" element={<Work setPageTitle={() => {}} />} /></Routes>
      </MemoryRouter>
    )
    scans.resolve({ data: { data: [{ _id: 's1', status: 'open', pendingDrafts: 1, pageCount: 2 }] } })
    await flush()
    expect(screen.queryByText('Work Title')).toBeNull()
    expect(screen.queryByText('NotesListMarker')).toBeNull()

    pdfs.resolve([{ _id: 'p1', filename: 'doc.pdf' }])
    expect(await screen.findByText('Work Title')).toBeTruthy()
    expect(screen.getByText('doc.pdf')).toBeTruthy()
    expect(screen.getByText(/Page scan/)).toBeTruthy()
    expect(screen.getByText('NotesListMarker')).toBeTruthy()
  })
})

describe('Pile first paint (#641)', () => {
  it('holds the page for header/time, then holds notes until works are in place', async () => {
    const time = deferred<any>(); const works = deferred<any>()
    dbState.getInfo.mockResolvedValue({ data: { data: { name: 'My Pile', text: '' } } })
    dbState.getPileNick.mockResolvedValue({ data: { data: { key: 'p1' } } })
    dbState.getTimeEntries.mockReturnValue(time.promise)
    dbState.getRecordsWithFilter.mockReturnValue(works.promise)
    render(
      <MemoryRouter initialEntries={['/pile/p1']}>
        <Routes><Route path="/pile/:id" element={<Pile setPageTitle={() => {}} />} /></Routes>
      </MemoryRouter>
    )
    await flush()
    expect(screen.queryByText('My Pile')).toBeNull()

    time.resolve({ data: { data: [{ kind: 'reading', minutes: 30 }] } })
    expect(await screen.findByText('My Pile')).toBeTruthy()
    expect(screen.getByText(/Time on this pile:/)).toBeTruthy()
    // Works have not landed yet, so the note list below them must not
    // paint in a position the works will then push down.
    expect(screen.queryByText('NotesListMarker')).toBeNull()

    works.resolve({ data: { data: [{ _id: 'w1', name: 'Pile Work' }] } })
    expect(await screen.findByText('Pile Work')).toBeTruthy()
    expect(await screen.findByText('NotesListMarker')).toBeTruthy()
  })
})
