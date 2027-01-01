import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import Time from '../Time'

const getTimeSummary = vi.fn()
const getTimeEntries = vi.fn()
const getRecentSubjects = vi.fn()
const getRunningTimer = vi.fn()
const setRunningTimer = vi.fn()
const clearRunningTimer = vi.fn().mockResolvedValue({})
const createTimeEntry = vi.fn().mockResolvedValue({})
const getTimerAudit = vi.fn().mockResolvedValue({ data: { data: [] } })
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
  getTimerAudit: (...args: any[]) => getTimerAudit(...args),
  getSuggestions: vi.fn().mockResolvedValue({ data: { data: [] } }),
  createRecord: vi.fn(),
  updateRecord: vi.fn(),
  deleteRecord: vi.fn(),
  types: { pile: 'pile', work: 'work', time: 'time' },
}))

vi.mock('../pinned', () => ({
  getPinnedItems: () => [],
}))

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => store.clear(),
})

const PILE_KEY = 'pile:6b05015c8eb302e3799d0e71'
const PENDING_KEY = 'time_pending_start_v1'

// Synthetic server: reachable flag + one running timer slot.
const server: { reachable: boolean; failPut: boolean; timer: any } = {
  reachable: true,
  failPut: false,
  timer: null,
}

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
  getRecentSubjects.mockResolvedValue({
    data: { data: [{ key: PILE_KEY, pile: { id: PILE_KEY.slice(5), name: 'Piece' }, kind: 'writing', minutes: 30, lastDate: '2026-12-20' }] },
  })
  getRunningTimer.mockImplementation(async () => {
    if (!server.reachable) throw new Error('offline')
    return { data: { data: { timer: server.timer } } }
  })
  setRunningTimer.mockImplementation(async (timer: any) => {
    if (!server.reachable || server.failPut) throw new Error('offline')
    server.timer = { ...timer }
    return {}
  })
}

function renderTime() {
  return render(
    <MemoryRouter>
      <Time setPageTitle={() => {}} />
    </MemoryRouter>
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  localStorage.clear()
  server.reachable = true
  server.failPut = false
  server.timer = null
})

describe('pending-start outbox (#663)', () => {
  it('unreachable start persists pending, survives reload, lands with original startedAt', async () => {
    mockLoad()
    server.reachable = false
    const first = renderTime()
    const input = await screen.findByPlaceholderText(/Type a name/)
    fireEvent.focus(input)
    fireEvent.click(await screen.findByRole('option', { name: 'Piece' }))
    fireEvent.click(screen.getByText('Start'))

    expect(await screen.findByText(/Not on the server yet, retrying/)).toBeTruthy()
    expect(screen.queryByText(/Timing writing/)).toBeNull()
    const raw = localStorage.getItem(PENDING_KEY)
    expect(raw).toBeTruthy()
    const pending = JSON.parse(raw!)
    expect(pending.key).toBe(PILE_KEY)
    expect(pending.kind).toBe('writing')
    expect(Number.isFinite(pending.startedAt)).toBe(true)
    expect(server.timer).toBeNull()

    // Reload while still unreachable: pending paints again, distinctly.
    first.unmount()
    renderTime()
    expect(await screen.findByText(/Not on the server yet, retrying/)).toBeTruthy()

    // Connectivity returns: the next foreground retry lands it with
    // the original startedAt.
    server.reachable = true
    fireEvent(window, new Event('online'))
    await waitFor(() => expect(setRunningTimer).toHaveBeenCalled())
    const put = setRunningTimer.mock.calls[setRunningTimer.mock.calls.length - 1][0]
    expect(put.key).toBe(PILE_KEY)
    expect(put.startedAt).toBe(new Date(pending.startedAt).toISOString())
    await waitFor(() => expect(localStorage.getItem(PENDING_KEY)).toBeNull())
    expect(await screen.findByText(/Timing writing/)).toBeTruthy()
  })

  it('a transport-failed PUT moves the start to the outbox instead of rolling it back', async () => {
    mockLoad()
    server.failPut = true
    renderTime()
    const input = await screen.findByPlaceholderText(/Type a name/)
    fireEvent.focus(input)
    fireEvent.click(await screen.findByRole('option', { name: 'Piece' }))
    fireEvent.click(screen.getByText('Start'))
    expect(await screen.findByText(/Not on the server yet, retrying/)).toBeTruthy()
    expect(localStorage.getItem(PENDING_KEY)).toBeTruthy()
    expect(localStorage.getItem('time_timer_v1')).toBeNull()
  })

  it('conflict: a running server timer is never overwritten and retry stops', async () => {
    mockLoad()
    const startedAt = Date.now() - 5 * 60000
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({ key: PILE_KEY, kind: 'writing', label: 'Piece', startedAt, startedBy: 'commonplace-web' })
    )
    server.timer = {
      key: 'title:other work',
      kind: 'reading',
      label: 'Other work',
      startedAt: new Date(Date.now() - 60000).toISOString(),
      startedBy: 'commonplace-ios',
    }
    renderTime()
    expect(await screen.findByText(/Another timer is already running on the server/)).toBeTruthy()
    expect(setRunningTimer).not.toHaveBeenCalled()
    expect(localStorage.getItem(PENDING_KEY)).toBeTruthy()
    // Automatic retry stays stopped while the conflict stands.
    fireEvent(window, new Event('online'))
    await new Promise((r) => setTimeout(r, 50))
    expect(setRunningTimer).not.toHaveBeenCalled()
    expect(server.timer.key).toBe('title:other work')
  })

  it('stop while pending logs elapsed minutes from the original startedAt', async () => {
    mockLoad()
    server.reachable = false
    const startedAt = Date.now() - 44 * 60000
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({ key: PILE_KEY, kind: 'writing', label: 'Piece', startedAt, startedBy: 'commonplace-web' })
    )
    renderTime()
    expect(await screen.findByText(/Not on the server yet, retrying/)).toBeTruthy()
    server.reachable = true
    fireEvent.click(screen.getByText('Stop'))
    await waitFor(() => expect(createTimeEntry).toHaveBeenCalled())
    expect(createTimeEntry.mock.calls[0][0]).toMatchObject({
      minutes: 44,
      startedAt: new Date(startedAt).toISOString(),
      pile: PILE_KEY.slice(5),
    })
    expect(createTimeEntry.mock.calls[0][1]).toBe('pending-stop')
    await waitFor(() => expect(localStorage.getItem(PENDING_KEY)).toBeNull())
  })

  it('a failed stop log keeps the pending start', async () => {
    mockLoad()
    server.reachable = false
    const startedAt = Date.now() - 10 * 60000
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({ key: PILE_KEY, kind: 'writing', label: 'Piece', startedAt, startedBy: 'commonplace-web' })
    )
    createTimeEntry.mockRejectedValue(new Error('offline'))
    renderTime()
    expect(await screen.findByText(/Not on the server yet, retrying/)).toBeTruthy()
    fireEvent.click(screen.getByText('Stop'))
    await waitFor(() => expect(createTimeEntry).toHaveBeenCalled())
    expect(localStorage.getItem(PENDING_KEY)).toBeTruthy()
    expect(screen.getByText(/Not on the server yet, retrying/)).toBeTruthy()
  })
})
