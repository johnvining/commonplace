// Timer provenance + the no-resurrection guard (pure: no DB imports,
// so server/test/timerProvenance.test.js runs without setup.js).
//
// Invariant: local/cached timer state never authorizes starting a
// timer. Only an explicit user start action does. The server side of
// that invariant lives in planTimerStart: a PUT that would silently
// replace a different running timer, or resurrect an old one (a
// startedAt far in the past — the signature of a stale local mirror
// being pushed back up after the timer was ended elsewhere), is
// rejected unless it carries explicit intent plus the exact current
// state it expects to replace. Every mutation (and every rejection)
// is recorded in the timer audit trail with which application did
// it and what trigger it claimed, so a weird restart is attributable
// instead of mysterious.

export const CLIENT_APPS = [
  'commonplace-web',
  'commonplace-ios',
  'commonplace-mac',
  'timer-ios',
  'timer-mac',
  'widget',
  'shortcut',
  'api',
] as const
export type ClientApp = (typeof CLIENT_APPS)[number]

export const TIMER_TRIGGERS = [
  'explicit-start',
  'start-again',
  'recents',
  'menu-recents',
  'switch-subject',
  'widget-intent',
  'shortcut',
  'stop',
  'discard',
  'discard-retry',
  'api',
  'unknown',
] as const
export type TimerTrigger = (typeof TIMER_TRIGGERS)[number]

const APP_PATTERN = /^[a-z][a-z0-9-]{0,39}$/

/** A client-supplied app id, kept only when it is a clean slug;
 * anything else (or nothing) is the generic API identity. Known ids
 * pass through; an unknown clean slug is kept as-is so a future
 * client is attributable before the server learns its name. */
export function normalizeClientApp(value: unknown): string {
  if (typeof value !== 'string') return 'api'
  const slug = value.trim().toLowerCase()
  return APP_PATTERN.test(slug) ? slug : 'api'
}

/** Provenance fields (startedBy/endedBy): a clean slug or null.
 * Null is "unknown" (legacy rows, manual entries) — never guessed. */
export function normalizeProvenanceApp(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const slug = value.trim().toLowerCase()
  return APP_PATTERN.test(slug) ? slug : null
}

export function normalizeTrigger(value: unknown): TimerTrigger {
  return typeof value === 'string' &&
    (TIMER_TRIGGERS as readonly string[]).includes(value)
    ? (value as TimerTrigger)
    : 'unknown'
}

export interface ClientIdentity {
  clientApp: string
  trigger: TimerTrigger
  userAgent: string
}

/** Identity for one request: X-Client-App / X-Timer-Trigger headers
 * first, then body fields (startedBy/endedBy/clientApp/trigger),
 * then the generic API identity. The User-Agent is always kept so
 * an unidentified caller is still diagnosable. */
export function clientIdentity(req: {
  headers?: Record<string, unknown>
  body?: Record<string, unknown> | null
}): ClientIdentity {
  const headers = req.headers ?? {}
  const body = req.body ?? {}
  const header = (name: string) => {
    const v = headers[name]
    return Array.isArray(v) ? v[0] : v
  }
  const appRaw =
    header('x-client-app') ?? body.clientApp ?? body.startedBy ?? body.endedBy
  const triggerRaw = header('x-timer-trigger') ?? body.trigger
  const ua = header('user-agent')
  return {
    clientApp: normalizeClientApp(appRaw),
    trigger: normalizeTrigger(triggerRaw),
    userAgent: typeof ua === 'string' ? ua.slice(0, 300) : '',
  }
}

export interface TimerSnapshot {
  key: string
  kind: string
  label: string
  startedAt: string
  startedBy: string | null
}

export function timerSnapshot(doc: any): TimerSnapshot | null {
  if (!doc) return null
  return {
    key: doc.key,
    kind: doc.kind,
    label: doc.label ?? '',
    startedAt: new Date(doc.startedAt).toISOString(),
    startedBy: normalizeProvenanceApp(doc.startedBy),
  }
}

/** How old a PUT's startedAt may be before it reads as a stale
 * mirror being resurrected rather than a start happening now. */
export const STALE_START_MS = 10 * 60 * 1000

export interface TimerStartPlan {
  ok: boolean
  /** Audit action: start | replace | start-duplicate | start-rejected. */
  action: string
  reason?: string
}

/**
 * Decide whether a PUT /time/timer may proceed.
 *
 * - Re-PUT of the exact running timer (same key + startedAt) is an
 *   idempotent duplicate: allowed, audited as such.
 * - Replacing a *different* running timer requires explicit intent
 *   (`intent: 'explicit-start'`) naming the current timer it expects
 *   to replace (`expectedStartedAt` = its startedAt). A stale client
 *   that never learned a new timer started cannot silently kill it.
 * - A startedAt far in the past (or future) is a resurrection of a
 *   local copy, not a start happening now: rejected unless explicit
 *   intent names the expected current state (`expectedStartedAt`
 *   null = expects nothing running, or the running timer's start).
 * - A fresh start with nothing running is always allowed, so older
 *   clients that send no intent keep working for the normal case.
 */
export function planTimerStart(args: {
  current: TimerSnapshot | null
  incoming: { key: string; startedAt: Date }
  intent: unknown
  /** undefined = not supplied; null = expects nothing running. */
  expectedStartedAt: string | null | undefined
  now: Date
}): TimerStartPlan {
  const { current, incoming, intent, expectedStartedAt, now } = args
  const incomingIso = incoming.startedAt.toISOString()
  const explicit = intent === 'explicit-start'
  const expectsCurrent =
    expectedStartedAt !== undefined &&
    (current === null
      ? expectedStartedAt === null
      : expectedStartedAt !== null &&
        Math.abs(Date.parse(expectedStartedAt) - Date.parse(current.startedAt)) < 1000)

  if (
    current &&
    current.key === incoming.key &&
    Math.abs(Date.parse(current.startedAt) - incoming.startedAt.getTime()) < 1000
  ) {
    return { ok: true, action: 'start-duplicate' }
  }

  const ageMs = now.getTime() - incoming.startedAt.getTime()
  const stale = ageMs > STALE_START_MS || ageMs < -STALE_START_MS
  if (stale && !(explicit && expectsCurrent)) {
    return {
      ok: false,
      action: 'start-rejected',
      reason:
        'Timer start rejected: startedAt is not a start happening now ' +
        '(a local copy never authorizes starting a timer). Send ' +
        'intent explicit-start with expectedStartedAt to override.',
    }
  }

  if (current && !(explicit && expectsCurrent)) {
    return {
      ok: false,
      action: 'start-rejected',
      reason:
        'Timer start rejected: a different timer is already running. ' +
        'Stop or discard it first, or send intent explicit-start ' +
        'with expectedStartedAt naming the running timer.',
    }
  }

  return { ok: true, action: current ? 'replace' : 'start' }
}

/**
 * Whether a DELETE /time/timer may clear the running timer. A
 * caller that names the timer it expects to discard
 * (`expectedStartedAt`) cannot delete a newer timer it never saw;
 * a caller that names nothing (older clients) keeps the old
 * behavior. Clearing when nothing runs is a no-op, still audited.
 */
export function planTimerClear(args: {
  current: TimerSnapshot | null
  expectedStartedAt: string | null | undefined
}): { ok: boolean; action: string; reason?: string } {
  const { current, expectedStartedAt } = args
  if (!current) return { ok: true, action: 'clear-empty' }
  if (
    expectedStartedAt !== undefined &&
    (expectedStartedAt === null ||
      Math.abs(Date.parse(expectedStartedAt) - Date.parse(current.startedAt)) >= 1000)
  ) {
    return {
      ok: false,
      action: 'clear-rejected',
      reason:
        'Timer clear rejected: the running timer is not the one ' +
        'named by expectedStartedAt.',
    }
  }
  return { ok: true, action: 'discard' }
}

/**
 * Provenance for a time entry being created. Explicit body fields
 * win. Otherwise: startedBy is carried from the running timer when
 * the entry's startedAt is that timer's start (the stop flow), and
 * endedBy is the calling application when the entry ends about now
 * (also the stop flow). A manual/historical entry gets nulls —
 * unknown, never guessed.
 */
export function entryProvenance(args: {
  body: Record<string, unknown>
  identity: ClientIdentity
  currentTimer: TimerSnapshot | null
  now: Date
}): { startedBy: string | null; endedBy: string | null } {
  const { body, identity, currentTimer, now } = args
  let startedBy = normalizeProvenanceApp(body.startedBy)
  let endedBy = normalizeProvenanceApp(body.endedBy)
  const startedAt =
    typeof body.startedAt === 'string' ? Date.parse(body.startedAt) : NaN
  const endedAt =
    typeof body.endedAt === 'string' ? Date.parse(body.endedAt) : NaN
  if (
    startedBy === null &&
    currentTimer &&
    Number.isFinite(startedAt) &&
    Math.abs(startedAt - Date.parse(currentTimer.startedAt)) < 1000
  ) {
    startedBy = currentTimer.startedBy
  }
  if (
    endedBy === null &&
    Number.isFinite(endedAt) &&
    Math.abs(now.getTime() - endedAt) <= STALE_START_MS
  ) {
    endedBy = identity.clientApp
  }
  return { startedBy, endedBy }
}

export interface TimerAuditRecord {
  at: Date
  action: string
  clientApp: string
  trigger: TimerTrigger
  userAgent: string
  oldTimer: TimerSnapshot | null
  newTimer: TimerSnapshot | null
  entryId: string | null
  reason: string
}

/** One audit-trail row: when, what, which application, what
 * trigger, and the timer before/after. Pure construction so the
 * shape is testable without a database. */
export function buildAuditRecord(args: {
  action: string
  identity: ClientIdentity
  oldTimer: TimerSnapshot | null
  newTimer: TimerSnapshot | null
  entryId?: string | null
  reason?: string
  at?: Date
}): TimerAuditRecord {
  return {
    at: args.at ?? new Date(),
    action: args.action,
    clientApp: args.identity.clientApp,
    trigger: args.identity.trigger,
    userAgent: args.identity.userAgent,
    oldTimer: args.oldTimer,
    newTimer: args.newTimer,
    entryId: args.entryId ?? null,
    reason: args.reason ?? '',
  }
}
