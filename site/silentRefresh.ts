import { useEffect, useRef } from 'react'

// Silent auto-refresh (#530): every surface re-fetches on a
// 30-60s poll and publishes only when the data actually
// changed, so an idle page never flashes loading UI, moves
// layout, or steals selection/focus, and no manual Refresh
// button is needed to see another client's edits.

export const SILENT_POLL_MS = 45_000

// Structural equality for JSON-shaped API payloads. Key order
// comes from the same serializer on both sides, so a string
// compare is exact for our purposes.
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

// Is a text field being edited right now? A silent publish
// must never land under an open editor or search box.
export function isEditingFocus(): boolean {
  if (typeof document === 'undefined') return false
  const el = document.activeElement as HTMLElement | null
  if (!el) return false
  return (
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    (el.tagName === 'INPUT' &&
      !['button', 'checkbox', 'radio', 'submit'].includes(
        (el as HTMLInputElement).type
      )) ||
    el.isContentEditable === true
  )
}

// Run `refresh` every SILENT_POLL_MS. Skips while the tab is
// hidden (and catches up once when it becomes visible again,
// if a poll was missed), never overlaps runs, and swallows
// failures: a failed silent poll keeps the stale data on
// screen and tries again next cycle. Returns a stop function.
export function startSilentPoll(
  refresh: () => Promise<void> | void,
  ms: number = SILENT_POLL_MS
): () => void {
  let stopped = false
  let inFlight = false
  let lastRun = Date.now()

  const run = async () => {
    if (stopped || inFlight) return
    if (typeof document !== 'undefined' && document.hidden) return
    inFlight = true
    lastRun = Date.now()
    try {
      await refresh()
    } catch {
      // Silent: stale data stays, next cycle retries.
    } finally {
      inFlight = false
    }
  }

  const timer = setInterval(run, ms)
  const onVisibility = () => {
    if (!document.hidden && Date.now() - lastRun >= ms) void run()
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility)
  }
  return () => {
    stopped = true
    clearInterval(timer)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }
}

// Hook form: the latest `refresh` closure always runs, so
// callers can close over current state/props without
// re-arming the timer.
export function useSilentPoll(
  refresh: () => Promise<void> | void,
  ms: number = SILENT_POLL_MS
) {
  const ref = useRef(refresh)
  ref.current = refresh
  useEffect(() => startSilentPoll(() => ref.current(), ms), [ms])
}

// Publish `next` into a state setter only when it differs
// from the current value; otherwise keep the old reference
// so React does not re-render at all.
export function publishIfChangedValue<T>(current: T, fresh: T): T {
  return sameData(current, fresh) ? current : fresh
}

export function publishIfChanged<T>(
  set: (updater: (prev: T) => T) => void,
  next: T
) {
  set((prev) => (sameData(prev, next) ? prev : next))
}

// One silent cycle for a plain entity list (piles/authors/
// works/ideas): fetch, and return the fresh rows only when
// they differ from what is on screen. Null means publish
// nothing (unchanged, failed, or editing focus). Rows are
// keyed by id in the lists, so a publish keeps DOM focus on
// surviving rows.
export async function fetchListIfChanged(
  current: unknown,
  fetchList: () => Promise<any>
): Promise<any[] | null> {
  if (current === undefined || isEditingFocus()) return null
  let response: any
  try {
    response = await fetchList()
  } catch {
    return null
  }
  const fresh = response?.data?.data
  if (!Array.isArray(fresh) || sameData(current, fresh)) return null
  const focusedHref =
    (document.activeElement as HTMLElement | null)?.closest?.('a')
      ?.getAttribute('href') ?? null
  if (
    focusedHref &&
    !fresh.some((row: any) => focusedHref.endsWith('/' + row?._id))
  ) {
    return null
  }
  return fresh
}
