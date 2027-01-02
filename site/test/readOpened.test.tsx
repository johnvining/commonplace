// Behavioral half of the #667 guardrail for works: the Read page
// records one open per visit, and neither repeated note-loader
// calls nor silent-refresh poll cycles record another. (The note
// side is proven in noteViewOpened.test.tsx; the static half for
// every loader is silentRefreshGuard.test.tsx.)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router'
import React from 'react'

const recordOpened = vi.fn()
const getInfo = vi.fn(async (_type: string, id: string) => ({
  data: { data: { _id: id, name: 'W' + id, authors: [], url: '', year: '' } },
}))
const getWorkNick = vi.fn(async () => ({ data: { data: { key: 'w000001' } } }))
const getNotesPageForEntity = vi.fn(async () => ({ data: { data: [] } }))
let loader: any = null

vi.mock('../Database', () => ({
  types: { work: 'work', note: 'note' },
  getInfo: (...a: any[]) => getInfo(...a),
  getWorkNick: (...a: any[]) => getWorkNick(...a),
  getNotesPageForEntity: (...a: any[]) => getNotesPageForEntity(...a),
  recordOpened: (...a: any[]) => recordOpened(...a),
}))
vi.mock('../NoteList', () => ({
  default: (props: any) => {
    loader = props.getListOfNotes
    return null
  },
}))
vi.mock('../ImageUploader', () => ({ default: () => null }))
vi.mock('../WorkCitationSpan', () => ({ default: () => null }))
vi.mock('../YearUrlComboSpan', () => ({ default: () => null }))
vi.mock('../ReadArticleLink', () => ({ default: () => null }))
vi.mock('../TopLevelStandardButton', () => ({
  TopLevelStandardButtonContainer: (p: any) => <>{p.children}</>,
  TopLevelStandardButton: () => null,
}))
vi.mock('../TopLevelHeadings', () => ({
  TopLevelTitle: (p: any) => <>{p.children}</>,
  TopLevelTitleContainer: (p: any) => <>{p.children}</>,
}))
vi.mock('../useEntityKeyboardShortcuts', () => ({
  useEntityKeyboardShortcuts: () => {},
}))
vi.mock('../utils', () => ({ titleWithNick: (t: string) => t }))

import Read from '../Read'

describe('Read opened counting (#667)', () => {
  beforeEach(() => {
    recordOpened.mockClear()
    loader = null
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('records exactly one open across repeated loaders and poll cycles', async () => {
    render(
      <MemoryRouter initialEntries={['/read/w1']}>
        <Routes>
          <Route path="/read/:id" element={<Read setPageTitle={() => {}} />} />
        </Routes>
      </MemoryRouter>,
    )
    await act(async () => {
      await loader(0, 1)
      await loader(0, 1)
    })
    // Three silent-refresh cycles re-run the header loader.
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000)
      })
    }
    await act(async () => {
      await loader(0, 1)
    })
    expect(recordOpened).toHaveBeenCalledTimes(1)
    expect(recordOpened).toHaveBeenCalledWith('work', 'w1')
    expect(getInfo.mock.calls.length).toBeGreaterThan(1)
  })
})
