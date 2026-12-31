// Once-per-day open counting (#655): an open counts at most once
// per record per America/Chicago calendar day. `lastOpenedAt` is
// the last *counted* open, so comparing its Chicago day to today's
// is the whole check — no extra field needed. Pure helpers, no DB.

export const OPEN_DAY_TIME_ZONE = 'America/Chicago'

const dayFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: OPEN_DAY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const partsFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: OPEN_DAY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function parts(d: Date, fmt: Intl.DateTimeFormat) {
  const out: Record<string, number> = {}
  for (const p of fmt.formatToParts(d)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value)
  }
  return out
}

/** Calendar day key YYYY-MM-DD in America/Chicago. */
export function chicagoDayKey(d: Date): string {
  const p = parts(d, dayFormat)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/** Instant at which the Chicago calendar day containing `d` began. */
export function chicagoDayStart(d: Date): Date {
  const p = parts(d, dayFormat)
  // Chicago midnight is 05:00Z (CDT) or 06:00Z (CST); start at
  // 06:00Z and correct by the local time the guess lands on.
  let guess = Date.UTC(p.year, p.month - 1, p.day, 6, 0, 0)
  for (let i = 0; i < 3; i++) {
    const lp = parts(new Date(guess), partsFormat)
    const localAsUTC = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour % 24, lp.minute, lp.second)
    const target = Date.UTC(p.year, p.month - 1, p.day, 0, 0, 0)
    const diff = target - localAsUTC
    if (diff === 0) break
    guess += diff
  }
  return new Date(guess)
}

/** True when an open at `now` should count, given the last counted open. */
export function shouldCountOpen(lastOpenedAt: Date | string | null | undefined, now: Date): boolean {
  if (!lastOpenedAt) return true
  const last = lastOpenedAt instanceof Date ? lastOpenedAt : new Date(lastOpenedAt)
  if (Number.isNaN(last.getTime())) return true
  return chicagoDayKey(last) !== chicagoDayKey(now)
}
