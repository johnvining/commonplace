import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import Edition from '../Edition'

const mocks = vi.hoisted(() => ({
  getToday: vi.fn(),
  getEdition: vi.fn(),
}))

vi.mock('../editionApi', () => ({
  getToday: (...args: any[]) => mocks.getToday(...args),
  getEdition: (...args: any[]) => mocks.getEdition(...args),
  getArchive: vi.fn().mockResolvedValue({ editions: [] }),
  listFeeds: vi.fn().mockResolvedValue({ feeds: [] }),
  getSettings: vi.fn().mockResolvedValue(null),
  readStory: vi.fn(),
  readLaterRoute: () => null,
  readLater: vi.fn(),
  undoReadLater: vi.fn(),
  markEmailOpened: vi.fn().mockResolvedValue({}),
  markLooseEnds: vi.fn().mockResolvedValue({}),
  dismiss: vi.fn(),
  setFeedback: vi.fn(),
  followTopic: vi.fn(),
  deleteFeed: vi.fn(),
  unfollowTopic: vi.fn(),
}))

vi.mock('../Toast', () => ({ showToast: vi.fn() }))
vi.mock('../SendToLooseEnds', () => ({
  SendToLooseEndsButton: () => null,
}))
vi.mock('../HelpOverlay', () => ({ allShortcutSections: () => [] }))

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => {
    store.set(k, String(v))
  },
  removeItem: (k: string) => {
    store.delete(k)
  },
  clear: () => store.clear(),
})

function story(id: string, title: string, score: number) {
  return {
    _id: id,
    title,
    url: `https://example.com/${id}`,
    summary: '',
    dek: '',
    wordCount: 300,
    summaryOnly: false,
    section: 'World',
    score,
    why: { score, breakdown: {} },
    reasons: [],
    alsoCovered: [],
    highlightCount: 0,
    lookedAt: false,
  } as any
}

function payload(date: string, stories: any[]) {
  return {
    edition: {
      date,
      number: 1,
      feedCount: 1,
      storyCount: stories.length,
      failures: [],
    },
    sections: [{ section: 'World', lead: stories[0], stories: stories.slice(1) }],
    alsoInFeeds: [],
    frontSecondary: [],
    frontBriefs: [],
    stillToRead: [],
  } as any
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function Nav() {
  const navigate = useNavigate()
  return (
    <div>
      <button onClick={() => navigate('/edition/2026-12-28')}>day28</button>
      <button onClick={() => navigate('/edition/2026-12-29')}>day29</button>
    </div>
  )
}

function show() {
  return render(
    <MemoryRouter initialEntries={['/edition']}>
      <Nav />
      <Routes>
        <Route path="/edition" element={<Edition />} />
        <Route path="/edition/:date" element={<Edition />} />
      </Routes>
    </MemoryRouter>
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  localStorage.clear()
})

describe('Edition date navigation (#639)', () => {
  it('does not paint the previous edition after navigating to a date', async () => {
    mocks.getToday.mockResolvedValue(
      payload('2026-12-30', [story('a1', 'Today story', 10)])
    )
    const next = deferred<any>()
    mocks.getEdition.mockReturnValue(next.promise)
    show()
    expect(await screen.findByText('Today story')).toBeTruthy()

    fireEvent.click(screen.getByText('day28'))

    // The old edition must be gone immediately; only loading shows.
    expect(screen.queryByText('Today story')).toBeNull()
    expect(screen.getByText('Loading…')).toBeTruthy()

    next.resolve(payload('2026-12-28', [story('b1', 'Day28 story', 10)]))
    expect(await screen.findByText('Day28 story')).toBeTruthy()
  })

  it('ignores an out-of-order response for an earlier date', async () => {
    mocks.getToday.mockResolvedValue(
      payload('2026-12-30', [story('a1', 'Today story', 10)])
    )
    const d28 = deferred<any>()
    const d29 = deferred<any>()
    mocks.getEdition.mockImplementation((date: string) =>
      date.endsWith('28') ? d28.promise : d29.promise
    )
    show()
    expect(await screen.findByText('Today story')).toBeTruthy()

    fireEvent.click(screen.getByText('day28'))
    fireEvent.click(screen.getByText('day29'))
    d29.resolve(payload('2026-12-29', [story('c1', 'Day29 story', 10)]))
    expect(await screen.findByText('Day29 story')).toBeTruthy()

    d28.resolve(payload('2026-12-28', [story('b1', 'Day28 story', 10)]))
    await waitFor(() => expect(mocks.getEdition).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('Day28 story')).toBeNull()
    expect(screen.getByText('Day29 story')).toBeTruthy()
  })

  it('orders equal-score stories by id, matching the server tiebreaker', async () => {
    mocks.getToday.mockResolvedValue(
      payload('2026-12-30', [
        story('b2', 'Bravo story', 10),
        story('a1', 'Alpha story', 10),
        story('c3', 'Charlie story', 9),
      ])
    )
    const { container } = show()
    expect(await screen.findByText('Alpha story')).toBeTruthy()
    const titles = [...container.querySelectorAll('[data-story-id]')].map(
      (el) => el.getAttribute('data-story-id')
    )
    expect(titles).toEqual(['a1', 'b2', 'c3'])
  })
})
