import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import Time from '../Time'

const getTimeSummary = vi.fn()
const getTimeEntries = vi.fn()
const getRecentSubjects = vi.fn()
const getRunningTimer = vi.fn()
const setRunningTimer = vi.fn().mockResolvedValue({})
const clearRunningTimer = vi.fn().mockResolvedValue({})
const createTimeEntry = vi.fn().mockResolvedValue({})
const getInfo = vi.fn().mockResolvedValue({ data: { data: { name: 'Piece' } } })

vi.mock('../Database', () => ({
  getTimeSummary: (...args: any[]) => getTimeSummary(...args),
  getTimeEntries: (...args: any[]) => getTimeEntries(...args),
  getRecentSubjects: (...args: any[]) => getRecentSubjects(...args),
  getRunningTimer: (...args: any[]) => getRunningTimer(...args),
  setRunningTimer: (...args: any[]) => setRunningTimer(...args),
  clearRunningTimer: (...args: any[]) => clearRunningTimer(...args),
  createTimeEntry: (...args: any[]) => createTimeEntry(...args),
  getInfo: (...args: any[]) => getInfo(...args),
  getSuggestions: vi.fn().mockResolvedValue({ data: { data: [] } }),
  createRecord: vi.fn(),
  updateRecord: vi.fn(),
  deleteRecord: vi.fn(),
  types: { pile: 'pile', work: 'work', time: 'time' },
}))

vi.mock('../pinned', () => ({
  getPinnedItems: () => [],
}))

// An in-memory localStorage: Node's own experimental one shadows jsdom's
// (same stub as pinned.test.tsx).
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => store.clear(),
})

const PILE_KEY = 'pile:6b05015c8eb302e3799d0e71'

function mockLoad() {
  const day = new Date().toISOString().slice(0, 10)
  getTimeSummary.mockResolvedValue({
    data: {
      data: {
        daily: { date: day, totalMinutes: 0, readingMinutes: 0, writingMinutes: 0, entryCount: 0 },
        weekly: { weekStart: day, weekEnd: day, totalMinutes: 0, readingMinutes: 0, writingMinutes: 0, entryCount: 0 },
        last7: { start: day, end: day, totalMinutes: 0, readingMinutes: 0, writingMinutes: 0, entryCount: 0 },
        monthly: { start: day, end: day, totalMinutes: 0, readingMinutes: 0, writingMinutes: 0, entryCount: 0 },
      },
    },
  })
  getTimeEntries.mockResolvedValue({ data: { data: [] } })
  getRecentSubjects.mockResolvedValue({ data: { data: [] } })
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Time timer (#417, #418)', () => {
  it('a stale local timer is dropped when the server has none, not pushed back up', async () => {
    mockLoad()
    localStorage.setItem(
      'time_timer_v1',
      JSON.stringify({ key: PILE_KEY, kind: 'writing', startedAt: Date.now() - 25 * 3600 * 1000 })
    )
    getRunningTimer.mockResolvedValue({ data: { data: { timer: null } } })

    render(
      <MemoryRouter>
        <Time setPageTitle={() => {}} />
      </MemoryRouter>
    )

    await waitFor(() => expect(getRunningTimer).toHaveBeenCalled())
    await waitFor(() => expect(localStorage.getItem('time_timer_v1')).toBeNull())
    expect(setRunningTimer).not.toHaveBeenCalled()
    expect(screen.queryByText('Stop')).toBeNull()
  })

  it('Discard clears the running timer without logging an entry', async () => {
    mockLoad()
    getRunningTimer.mockResolvedValue({
      data: {
        data: {
          timer: { key: PILE_KEY, kind: 'writing', label: 'Piece', startedAt: new Date(Date.now() - 10 * 60000).toISOString() },
        },
      },
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    render(
      <MemoryRouter>
        <Time setPageTitle={() => {}} />
      </MemoryRouter>
    )

    expect(await screen.findByText('Discard')).toBeTruthy()
    fireEvent.click(screen.getByText('Discard'))
    await waitFor(() => expect(clearRunningTimer).toHaveBeenCalled())
    expect(createTimeEntry).not.toHaveBeenCalled()
    expect(localStorage.getItem('time_timer_v1')).toBeNull()
  })

  it('Stop past 24 hours does not try to log it and points at Discard', async () => {
    mockLoad()
    getRunningTimer.mockResolvedValue({
      data: {
        data: {
          timer: { key: PILE_KEY, kind: 'writing', label: 'Piece', startedAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString() },
        },
      },
    })
    getInfo.mockResolvedValue({ data: { data: { name: 'Piece' } } })

    render(
      <MemoryRouter>
        <Time setPageTitle={() => {}} />
      </MemoryRouter>
    )

    expect(await screen.findByText('Stop')).toBeTruthy()
    fireEvent.click(screen.getByText('Stop'))
    await waitFor(() => {
      const err = document.querySelector('.time-error')
      expect(err?.textContent).toMatch(/past 24 hours/)
    })
    expect(createTimeEntry).not.toHaveBeenCalled()
    // The timer is still running: Discard is the way out.
    expect(screen.getByText('Discard')).toBeTruthy()
  })

  it('Stop after midnight dates the whole entry on the start day', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date(2026, 11, 12, 0, 28))
    mockLoad()
    getRunningTimer.mockResolvedValue({
      data: {
        data: {
          timer: {
            key: PILE_KEY,
            kind: 'reading',
            label: 'Piece',
            startedAt: new Date(2026, 11, 11, 23, 44).toISOString(),
          },
        },
      },
    })
    getInfo.mockResolvedValue({ data: { data: { name: 'Piece' } } })

    render(
      <MemoryRouter>
        <Time setPageTitle={() => {}} />
      </MemoryRouter>
    )

    expect(await screen.findByText('Stop')).toBeTruthy()
    fireEvent.click(screen.getByText('Stop'))
    await waitFor(() => expect(createTimeEntry).toHaveBeenCalled())
    expect(createTimeEntry.mock.calls[0][0]).toMatchObject({
      minutes: 44,
      date: '2026-12-11',
    })
  })
})
