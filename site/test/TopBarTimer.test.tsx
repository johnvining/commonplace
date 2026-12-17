import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import TopBarTimer from '../TopBarTimer'
import { setPageTitle } from '../pageTitle'

const getRunningTimer = vi.fn()
const getInfo = vi.fn()

vi.mock('../Database', () => ({
  getRunningTimer: (...args: any[]) => getRunningTimer(...args),
  getInfo: (...args: any[]) => getInfo(...args),
  types: { pile: 'pile', work: 'work' },
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('TopBarTimer', () => {
  it('shows the pile name instead of its internal ID when the timer has no label', async () => {
    getRunningTimer.mockResolvedValue({
      data: {
        data: {
          timer: {
            key: 'pile:6b05015c8eb302e3799d0e71',
            kind: 'reading',
            label: '',
            startedAt: new Date().toISOString(),
          },
        },
      },
    })
    getInfo.mockResolvedValue({ data: { data: { name: 'Piece: You Know they Refused Jesus, Too?' } } })

    render(
      <MemoryRouter>
        <TopBarTimer />
      </MemoryRouter>
    )

    expect(await screen.findByText('Piece: You Know they Refused Jesus, Too?')).toBeTruthy()
    expect(screen.queryByText('6b05015c8eb302e3799d0e71')).toBeNull()
    expect(getInfo).toHaveBeenCalledWith('pile', '6b05015c8eb302e3799d0e71')
  })

  it('keeps the elapsed tab title while pages rerender and restores the latest page title when the timer clears', async () => {
    setPageTitle('Original page')
    expect(document.title).toBe('Original page')

    getRunningTimer.mockResolvedValue({
      data: {
        data: {
          timer: {
            key: 'title:Piece',
            kind: 'reading',
            label: 'Piece',
            startedAt: new Date(Date.now() - 65_000).toISOString(),
          },
        },
      },
    })

    render(
      <MemoryRouter>
        <TopBarTimer />
      </MemoryRouter>
    )

    expect(await screen.findByText('Piece')).toBeTruthy()
    await waitFor(() => expect(document.title).toMatch(/^\d+:\d{2} · Commonplace$/))

    // The Time page writes its page title on every one-second render;
    // that must update the title underneath, not flash over the timer.
    act(() => setPageTitle('Time'))
    expect(document.title).toMatch(/^\d+:\d{2} · Commonplace$/)
    act(() => setPageTitle('Latest page'))
    expect(document.title).toMatch(/^\d+:\d{2} · Commonplace$/)

    getRunningTimer.mockResolvedValue({ data: { data: { timer: null } } })
    act(() => window.dispatchEvent(new Event('focus')))

    await waitFor(() => expect(screen.queryByText('Piece')).toBeNull())
    expect(document.title).toBe('Latest page')
  })

  it('never flashes the page title when a timer poll returns the same timer (#438)', async () => {
    const startedAt = new Date(Date.now() - 65_000).toISOString()
    getRunningTimer.mockImplementation(() =>
      Promise.resolve({
        data: {
          data: {
            timer: {
              key: 'title:Piece',
              kind: 'reading',
              label: 'Piece',
              startedAt,
            },
          },
        },
      })
    )

    render(
      <MemoryRouter>
        <TopBarTimer />
      </MemoryRouter>
    )
    expect(await screen.findByText('Piece')).toBeTruthy()
    await waitFor(() => expect(document.title).toMatch(/^\d+:\d{2} · Commonplace$/))

    // Record every tab-title assignment from here on.
    const assigned: string[] = []
    let current = document.title
    Object.defineProperty(document, 'title', {
      configurable: true,
      get: () => current,
      set: (v: string) => {
        assigned.push(v)
        current = v
      },
    })
    try {
      act(() => setPageTitle('Time'))
      expect(document.title).toMatch(/^\d+:\d{2} · Commonplace$/)

      // A poll (focus refetch takes the same path) returning the
      // same timer must not clear the elapsed title, even briefly.
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(document.title).toMatch(/^\d+:\d{2} · Commonplace$/)
      expect(assigned).not.toContain('Time')
    } finally {
      delete (document as any).title
      document.title = current
    }
  })
})
