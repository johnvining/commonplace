import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import Sidebar from '../Sidebar'
import Stats from '../Stats'

const dbState = vi.hoisted(() => ({
  getRecentItems: vi.fn(),
  getMaintenanceTasks: vi.fn(),
  getStats: vi.fn(),
}))

vi.mock('../Database', () => ({
  getRecentItems: (...args: any[]) => dbState.getRecentItems(...args),
  getMaintenanceTasks: (...args: any[]) => dbState.getMaintenanceTasks(...args),
  getStats: (...args: any[]) => dbState.getStats(...args),
}))

const pinState = vi.hoisted(() => ({
  current: [] as any[],
  finishSync: null as null | (() => void),
  syncPinned: vi.fn(),
}))

vi.mock('../pinned', () => ({
  getPinnedItems: () => pinState.current,
  syncPinned: (...args: any[]) => pinState.syncPinned(...args),
  unpinItem: vi.fn(),
}))

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => store.clear(),
})

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: any) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const cachedIdea = { _id: 'cached-idea', name: 'CachedIdea', note_count: 1 }
const freshIdea = { _id: 'fresh-idea', name: 'FreshIdea', note_count: 2 }
const cachedPile = { _id: 'cached-pile', name: 'CachedPile', note_count: 1, work_count: 0 }
const freshPile = { _id: 'fresh-pile', name: 'FreshPile', note_count: 3, work_count: 0 }

function seedSidebarCache() {
  localStorage.setItem('sidebar_cache', JSON.stringify({ data: { ideas: [cachedIdea], piles: [cachedPile] }, ts: Date.now() }))
}
function seedStatsCache() {
  localStorage.setItem('stats_cache', JSON.stringify({ data: { notes: 111, authors: 1, ideas: 1, works: 1, piles: 1 }, ts: Date.now() }))
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  dbState.getMaintenanceTasks.mockResolvedValue({ data: { data: [] } })
  pinState.current = [{ type: 'idea', id: 'local-star', label: 'LocalStar', href: '/idea/local-star' }]
  pinState.syncPinned.mockImplementation(
    () => new Promise<void>((resolve) => {
      pinState.finishSync = () => {
        pinState.current = [{ type: 'idea', id: 'server-star', label: 'ServerStar', href: '/idea/server-star' }]
        resolve()
      }
    })
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Sidebar first paint (#640)', () => {
  it('does not paint the sidebar_cache or local stars before fresh data lands', async () => {
    seedSidebarCache()
    const ideas = deferred<any>()
    const piles = deferred<any>()
    dbState.getRecentItems.mockImplementation((type: string) => (type === 'ideas' ? ideas.promise : piles.promise))

    render(<MemoryRouter><Sidebar /></MemoryRouter>)

    expect(screen.queryByText('CachedIdea')).toBeNull()
    expect(screen.queryByText('CachedPile')).toBeNull()
    expect(screen.queryByText('LocalStar')).toBeNull()
    expect(screen.queryByText('No pinned items')).toBeNull()
    expect(screen.getAllByText('Loading...').length).toBeGreaterThan(0)

    ideas.resolve({ data: { data: [freshIdea] } })
    piles.resolve({ data: { data: [freshPile] } })
    pinState.finishSync!()

    expect(await screen.findByText('FreshIdea')).toBeTruthy()
    expect(await screen.findByText('FreshPile')).toBeTruthy()
    expect(await screen.findByText('ServerStar')).toBeTruthy()
    expect(screen.queryByText('CachedIdea')).toBeNull()
    expect(screen.queryByText('LocalStar')).toBeNull()
  })

  it('paints the cache only as the fallback when the fresh fetch fails', async () => {
    seedSidebarCache()
    dbState.getRecentItems.mockRejectedValue(new Error('offline'))
    pinState.syncPinned.mockImplementation(async () => {})
    // Failed sync keeps the local list; it is painted only after the attempt.
    render(<MemoryRouter><Sidebar /></MemoryRouter>)

    expect(await screen.findByText('CachedIdea')).toBeTruthy()
    expect(await screen.findByText('CachedPile')).toBeTruthy()
    expect(await screen.findByText('LocalStar')).toBeTruthy()
  })
})

describe('Stats first paint (#640)', () => {
  it('does not paint stats_cache counts before fresh counts land', async () => {
    seedStatsCache()
    const stats = deferred<any>()
    dbState.getStats.mockReturnValue(stats.promise)

    render(<MemoryRouter><Stats /></MemoryRouter>)

    expect(screen.queryByText(/111 notes/)).toBeNull()
    expect(screen.getByText('...')).toBeTruthy()

    stats.resolve({ data: { data: { notes: 222, authors: 2, ideas: 3, works: 4, piles: 5 } } })

    expect(await screen.findByText(/222 notes/)).toBeTruthy()
    expect(screen.queryByText(/111 notes/)).toBeNull()
  })

  it('paints the cache only as the fallback when the fresh fetch fails', async () => {
    seedStatsCache()
    dbState.getStats.mockRejectedValue(new Error('offline'))

    render(<MemoryRouter><Stats /></MemoryRouter>)

    expect(await screen.findByText(/111 notes/)).toBeTruthy()
  })
})
