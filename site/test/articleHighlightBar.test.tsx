import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import Article from '../Article'
import * as db from '../Database'

// The reader against a mocked Database: clicking an existing
// highlight opens the same bar a just-made highlight gets (Delete,
// Note link, existing take/ideas), the floating bar percent tracks
// live scroll, and leaving via the Note link flushes the captured
// reading spot instead of the clamped-to-top scroll.

const article = {
  _id: 'a1',
  title: 'A Long Article',
  url: 'https://example.com/a',
  state: 'unread',
  fetchStatus: 'ok',
  markdown:
    'Opening paragraph with a highlighted phrase inside it.\n\n' +
    'Second paragraph, further down the page.\n\n' +
    'Third paragraph near the end.',
  highlights: [
    {
      _id: 'h1',
      note: 'n1',
      text: 'highlighted phrase',
      prefix: 'Opening paragraph with a ',
      suffix: ' inside it.',
    },
  ],
  position: null,
  progress: 0,
}

vi.mock('../Database', () => ({
  types: { note: 'note', idea: 'idea', pile: 'pile', work: 'work', auth: 'auth' },
  getArticle: vi.fn(async () => ({ data: article })),
  articleFromResponse: (data: any) => data,
  articleWorkId: () => null,
  highlightNoteId: (h: any) =>
    !h?.note ? null : typeof h.note === 'string' ? h.note : h.note._id,
  highlightFromResponse: (data: any) => ({
    highlight: data?.highlight ?? null,
    existed: !!data?.existed,
  }),
  getInfo: vi.fn(async () => ({
    data: {
      data: [
        {
          _id: 'n1',
          take: 'my existing take',
          ideas: [{ _id: 'i1', name: 'Idea One' }],
          piles: [{ _id: 'p1', name: 'Pile One' }],
        },
      ],
    },
  })),
  createArticleHighlight: vi.fn(),
  deleteArticleHighlight: vi.fn(async () => ({})),
  updateRecord: vi.fn(async () => ({})),
  updateArticle: vi.fn(async () => ({})),
  refetchArticle: vi.fn(async () => ({ data: article })),
  addLinkToRecord: vi.fn(() => Promise.resolve({})),
  createAndLinkToRecord: vi.fn(async () => ({ data: {} })),
  removeFromRecord: vi.fn(async () => ({})),
  putArticlePosition: vi.fn(async () => ({ position: null, applied: true })),
  flushArticlePosition: vi.fn(),
}))

vi.mock('../ArticleListen', () => ({ default: () => null }))
vi.mock('../Toast', () => ({ showToast: vi.fn() }))

let scrollYValue = 0
let ioCallback: ((entries: any[]) => void) | null = null

function setScrollY(value: number) {
  scrollYValue = value
}

function renderArticle() {
  return render(
    <MemoryRouter initialEntries={['/article/a1']}>
      <Routes>
        <Route
          path="/article/:id"
          element={<Article setPageTitle={() => {}} />}
        />
        <Route path="/note/:id" element={<div>Note page</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  scrollYValue = 0
  ioCallback = null
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => scrollYValue,
  })
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    value: 1000,
  })
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    value: 2000,
  })
  window.scrollTo = vi.fn() as any
  // Async like a real rAF: the callback must run after the caller
  // has stored the returned id.
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    queueMicrotask(() => cb(0))
    return 1
  }) as any
  window.cancelAnimationFrame = vi.fn() as any
  ;(globalThis as any).CSS = {
    ...(globalThis as any).CSS,
    escape: (value: string) => value,
  }
  ;(globalThis as any).IntersectionObserver = class {
    constructor(cb: (entries: any[]) => void) {
      ioCallback = cb
    }
    observe() {}
    disconnect() {}
  }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('article highlight bar', () => {
  it('clicking an existing highlight opens the bar with Delete, Note link, take and pills', async () => {
    const { container } = renderArticle()
    const mark = await waitFor(() => {
      const el = container.querySelector('mark[data-highlight-id="h1"]')
      expect(el).not.toBeNull()
      return el as Element
    })
    expect(mark.getAttribute('title')).toBe('Show highlight')

    fireEvent.click(mark)

    // Bar is up, still on the article (no navigation).
    expect(await screen.findByText('Highlighted')).toBeTruthy()
    expect(screen.getByText('A Long Article')).toBeTruthy()
    expect(screen.queryByText('Note page')).toBeNull()
    // Existing highlight: Delete, not Undo.
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    // Note link is how he navigates.
    const noteLink = screen.getByRole('link', { name: 'Note' })
    expect(noteLink.getAttribute('href')).toBe('/note/n1')
    // Existing take/ideas/piles populate from the note fetch.
    await waitFor(() => {
      expect(
        (screen.getByLabelText('Take') as HTMLInputElement).value,
      ).toBe('my existing take')
    })
    expect(screen.getByText('Idea One')).toBeTruthy()
    expect(screen.getByText('Pile One')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()

    // Cmd+Z (native undo, unbound on web) must not delete an
    // existing highlight; Ctrl+Z is the app chord.
    fireEvent.keyDown(document, { key: 'z', metaKey: true })
    expect(db.deleteArticleHighlight).not.toHaveBeenCalled()
  })

  it('floating bar percent and fill track live scroll, up and down', async () => {
    setScrollY(370)
    const { container } = renderArticle()
    await screen.findByText('A Long Article')
    // Header still on screen: no floating bar yet.
    act(() => {
      ioCallback?.([
        { isIntersecting: true, boundingClientRect: { top: 120 } },
      ])
    })
    expect(container.querySelector('.article-floating-bar')).toBeNull()

    // Header scrolled off: bar shows, percent from live scroll
    // (370 of 1000 scrollable = 37%), not saved progress (0).
    act(() => {
      ioCallback?.([
        { isIntersecting: false, boundingClientRect: { top: -80 } },
      ])
    })
    expect(screen.getByText('37%')).toBeTruthy()
    const bar = container.querySelector(
      '.article-floating-progress-bar, .article-floating-progress .articles-progress-bar',
    ) as HTMLElement
    expect(bar.style.width).toBe('37%')
    // Header, floating bar, and end-of-article (#602) each carry Archive.
    expect(screen.getAllByRole('button', { name: 'Archive' })).toHaveLength(3)
    expect(container.querySelector('.article-end')).toBeTruthy()

    setScrollY(620)
    fireEvent.scroll(window)
    await act(async () => {})
    expect(screen.getByText('62%')).toBeTruthy()
    expect(bar.style.width).toBe('62%')

    setScrollY(100)
    fireEvent.scroll(window)
    await act(async () => {})
    expect(screen.getByText('10%')).toBeTruthy()
    expect(bar.style.width).toBe('10%')

    // Back at the top, the bar hides again.
    act(() => {
      ioCallback?.([
        { isIntersecting: true, boundingClientRect: { top: 120 } },
      ])
    })
    expect(container.querySelector('.article-floating-bar')).toBeNull()
  })

  it('leaving via the Note link flushes the captured spot, not the top', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { container } = renderArticle()
    await act(async () => {})
    const mark = container.querySelector('mark[data-highlight-id="h1"]')
    expect(mark).not.toBeNull()

    // Past the restore suppress window, scroll deep: first report
    // goes out, a second scroll inside the throttle stays dirty.
    act(() => {
      vi.advanceTimersByTime(1600)
    })
    setScrollY(620)
    fireEvent.scroll(window)
    await act(async () => {})
    expect(db.putArticlePosition).toHaveBeenCalledWith(
      'a1',
      expect.objectContaining({ progress: 0.62 }),
    )
    setScrollY(700)
    fireEvent.scroll(window)
    await act(async () => {})

    // Open the bar and leave via Note. The pending spot (0.70)
    // must flush before navigation.
    fireEvent.click(mark as Element)
    await act(async () => {})
    const noteLink = screen.getByRole('link', { name: 'Note' })
    fireEvent.click(noteLink)
    expect(db.flushArticlePosition).toHaveBeenCalledWith(
      'a1',
      expect.objectContaining({ progress: 0.7 }),
    )
    expect(screen.getByText('Note page')).toBeTruthy()

    // No report ever carried the clamped top position.
    const putCalls = (db.putArticlePosition as any).mock.calls
    const flushCalls = (db.flushArticlePosition as any).mock.calls
    for (const [, payload] of [...putCalls, ...flushCalls]) {
      expect(payload.progress).toBeGreaterThan(0)
    }
  })
})
