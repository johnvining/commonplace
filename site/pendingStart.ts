// Pending-start outbox for timer starts that cannot reach the
// server (#663, RCA t581734, decision t717615): when a start cannot
// be confirmed, the web client persists the intended start here and
// retries it with its ORIGINAL startedAt instead of rolling back and
// losing it. Pure state machine so it can be unit-tested without
// rendering; Time.tsx owns storage, effects, and painting.

export interface PendingStart {
  key: string
  kind: 'reading' | 'writing'
  label: string
  startedAt: number
  startedBy: string
}

export const PENDING_START_STORAGE_KEY = 'time_pending_start_v1'

export function createPendingStart(input: {
  key: string
  kind: string
  label?: string
  startedAt: number
  startedBy?: string
}): PendingStart {
  return {
    key: input.key,
    kind: input.kind === 'reading' ? 'reading' : 'writing',
    label: input.label ?? '',
    startedAt: input.startedAt,
    startedBy: input.startedBy ?? 'commonplace-web',
  }
}

export function serializePendingStart(pending: PendingStart): string {
  return JSON.stringify(pending)
}

export function parsePendingStart(raw: string | null): PendingStart | null {
  if (!raw) return null
  try {
    const t = JSON.parse(raw)
    if (
      t &&
      typeof t.key === 'string' &&
      t.key &&
      (t.kind === 'reading' || t.kind === 'writing') &&
      Number.isFinite(t.startedAt)
    ) {
      return createPendingStart({
        key: t.key,
        kind: t.kind,
        label: typeof t.label === 'string' ? t.label : '',
        startedAt: t.startedAt,
        startedBy: typeof t.startedBy === 'string' ? t.startedBy : 'commonplace-web',
      })
    }
  } catch {}
  return null
}

// A transport failure means no confirmed answer from the server:
// no response at all (unreachable, offline, timeout) or a gateway
// status from a dead backend. Anything else with a response (400,
// 401, 409…) is a real answer and must not be retried blindly.
export function isTransportError(e: any): boolean {
  if (!e) return false
  if (!e.response) return true
  const status = e.response?.status
  return status === 502 || status === 503 || status === 504
}

export interface RemoteTimerLike {
  key: string
  kind: string
  label?: string
  startedAt: string
  startedBy?: string | null
}

export type RetryDecision =
  | { action: 'put'; timer: { key: string; kind: string; label: string; startedAt: string; startedBy: string } }
  | { action: 'confirmed'; remote: RemoteTimerLike }
  | { action: 'conflict'; remote: RemoteTimerLike }

// Decide what a retry attempt should do given the server's running
// timer (null = server answered and nothing is running). Conflict
// never overwrites: it stops automatic retry and is surfaced.
export function decideRetry(
  pending: PendingStart,
  remote: RemoteTimerLike | null | undefined
): RetryDecision {
  if (!remote || !remote.key) {
    return {
      action: 'put',
      timer: {
        key: pending.key,
        kind: pending.kind,
        label: pending.label,
        startedAt: new Date(pending.startedAt).toISOString(),
        startedBy: pending.startedBy,
      },
    }
  }
  const remoteStartedAt = Date.parse(remote.startedAt)
  if (remote.key === pending.key && remoteStartedAt === pending.startedAt) {
    // The start already landed (its response was lost): adopt it.
    return { action: 'confirmed', remote }
  }
  return { action: 'conflict', remote }
}

// After a retry PUT fails: transport keeps the pending start for the
// next retry; a 409 (or any answered refusal) becomes a conflict and
// stops automatic retry without discarding the pending start.
export type PutFailureDecision = { action: 'retry' } | { action: 'conflict'; status: number | null }

export function decidePutFailure(e: any): PutFailureDecision {
  if (isTransportError(e)) return { action: 'retry' }
  return { action: 'conflict', status: e?.response?.status ?? null }
}

export function pendingElapsedMinutes(pending: PendingStart, now: number): number {
  return Math.max(1, Math.round((now - pending.startedAt) / 60000))
}
