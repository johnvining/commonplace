import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  SILENT_POLL_MS,
  fetchListIfChanged,
  isEditingFocus,
  publishIfChanged,
  sameData,
  startSilentPoll,
} from '../silentRefresh'

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
})

describe('silent auto-refresh (#530)', () => {
  it('polls inside the 30-60s window', () => {
    expect(SILENT_POLL_MS).toBeGreaterThanOrEqual(30_000)
    expect(SILENT_POLL_MS).toBeLessThanOrEqual(60_000)
  })

  it('sameData is structural for API payloads', () => {
    expect(sameData([{ _id: 'a', n: 1 }], [{ _id: 'a', n: 1 }])).toBe(true)
    expect(sameData([{ _id: 'a' }], [{ _id: 'b' }])).toBe(false)
    expect(sameData(null, null)).toBe(true)
    expect(sameData(undefined, [])).toBe(false)
  })

  it('publishIfChanged keeps the old reference when unchanged', () => {
    const prev = [{ _id: 'a' }]
    let current: any = prev
    const set = (updater: any) => { current = updater(current) }
    publishIfChanged(set, [{ _id: 'a' }])
    expect(current).toBe(prev)
    publishIfChanged(set, [{ _id: 'b' }])
    expect(current).toEqual([{ _id: 'b' }])
    expect(current).not.toBe(prev)
  })

  it('startSilentPoll runs on interval, skips hidden, never overlaps', async () => {
    vi.useFakeTimers()
    let release: (() => void) | null = null
    const refresh = vi.fn(
      () => new Promise<void>((resolve) => { release = resolve })
    )
    const stop = startSilentPoll(refresh, 45_000)
    await vi.advanceTimersByTimeAsync(45_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    // Still in flight: the next cycle must not overlap.
    await vi.advanceTimersByTimeAsync(45_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    release!()
    await Promise.resolve()
    // Hidden tab: no fetch at all.
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    await vi.advanceTimersByTimeAsync(45_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    stop()
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    await vi.advanceTimersByTimeAsync(90_000)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('a failed silent poll is swallowed and retried next cycle', async () => {
    vi.useFakeTimers()
    const refresh = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined)
    const stop = startSilentPoll(refresh, 45_000)
    await vi.advanceTimersByTimeAsync(90_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    stop()
  })

  it('isEditingFocus sees text fields, not buttons', () => {
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    expect(isEditingFocus()).toBe(true)
    const button = document.createElement('button')
    document.body.appendChild(button)
    button.focus()
    expect(isEditingFocus()).toBe(false)
  })

  it('fetchListIfChanged publishes only real changes', async () => {
    const current = [{ _id: 'a', name: 'One' }]
    const same = async () => ({ data: { data: [{ _id: 'a', name: 'One' }] } })
    expect(await fetchListIfChanged(current, same)).toBeNull()
    const changed = async () => ({
      data: { data: [{ _id: 'a', name: 'Renamed' }] },
    })
    expect(await fetchListIfChanged(current, changed)).toEqual([
      { _id: 'a', name: 'Renamed' },
    ])
    const failed = async () => { throw new Error('offline') }
    expect(await fetchListIfChanged(current, failed)).toBeNull()
    expect(await fetchListIfChanged(undefined, changed)).toBeNull()
  })

  it('fetchListIfChanged defers when the focused row would vanish', async () => {
    const link = document.createElement('a')
    link.href = '/pile/abc'
    document.body.appendChild(link)
    link.focus()
    const gone = async () => ({ data: { data: [{ _id: 'xyz' }] } })
    expect(await fetchListIfChanged([{ _id: 'abc' }], gone)).toBeNull()
    const kept = async () => ({
      data: { data: [{ _id: 'abc', name: 'New' }, { _id: 'xyz' }] },
    })
    expect(await fetchListIfChanged([{ _id: 'abc' }], kept)).toHaveLength(2)
  })
})
