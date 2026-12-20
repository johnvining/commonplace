import { describe, expect, it } from 'vitest'
import {
  buildAuditRecord,
  clientIdentity,
  entryProvenance,
  normalizeClientApp,
  normalizeProvenanceApp,
  planTimerClear,
  planTimerStart,
  timerSnapshot,
} from '../src/resources/time/timerProvenance.js'

// Pure tests only: no DB, no setup.js (mongodb-memory-server ban).

const NOW = new Date('2026-12-20T21:22:00.000Z')
const running = {
  key: 'pile:abc',
  kind: 'writing',
  label: 'Piece',
  startedAt: '2026-12-20T21:22:00.000Z',
  startedBy: 'api',
}

describe('client identity', () => {
  it('reads X-Client-App / X-Timer-Trigger headers and keeps the UA', () => {
    const id = clientIdentity({
      headers: {
        'x-client-app': 'commonplace-ios',
        'x-timer-trigger': 'explicit-start',
        'user-agent': 'Commonplace/1.0',
      },
      body: {},
    })
    expect(id).toEqual({
      clientApp: 'commonplace-ios',
      trigger: 'explicit-start',
      userAgent: 'Commonplace/1.0',
    })
  })

  it('falls back to body fields, then to api + user-agent', () => {
    expect(
      clientIdentity({ headers: {}, body: { startedBy: 'widget', trigger: 'widget-intent' } })
        .clientApp
    ).toBe('widget')
    const bare = clientIdentity({ headers: { 'user-agent': 'curl/8' }, body: {} })
    expect(bare.clientApp).toBe('api')
    expect(bare.trigger).toBe('unknown')
    expect(bare.userAgent).toBe('curl/8')
  })

  it('rejects junk app ids; provenance junk is unknown (null)', () => {
    expect(normalizeClientApp('Not An App!')).toBe('api')
    expect(normalizeClientApp(undefined)).toBe('api')
    expect(normalizeProvenanceApp('timer-mac')).toBe('timer-mac')
    expect(normalizeProvenanceApp('')).toBeNull()
    expect(normalizeProvenanceApp(null)).toBeNull()
    expect(normalizeProvenanceApp(42)).toBeNull()
  })
})

describe('invariant: local state never authorizes a start', () => {
  it('local-present + server-null: resurrecting the old local timer is rejected', () => {
    // The timer was ended elsewhere; a stale client pushes its local
    // copy (started hours ago) back up. Server has nothing running.
    const plan = planTimerStart({
      current: null,
      incoming: { key: 'pile:abc', startedAt: new Date('2026-12-20T19:57:00.000Z') },
      intent: undefined,
      expectedStartedAt: undefined,
      now: NOW,
    })
    expect(plan.ok).toBe(false)
    expect(plan.action).toBe('start-rejected')
  })

  it('a stale explicit tap cannot silently replace a different running timer', () => {
    const plan = planTimerStart({
      current: running,
      incoming: { key: 'title:other', startedAt: NOW },
      intent: undefined,
      expectedStartedAt: undefined,
      now: NOW,
    })
    expect(plan.ok).toBe(false)
    expect(plan.action).toBe('start-rejected')
  })

  it('explicit intent naming the expected current timer may replace it', () => {
    const plan = planTimerStart({
      current: running,
      incoming: { key: 'title:other', startedAt: NOW },
      intent: 'explicit-start',
      expectedStartedAt: running.startedAt,
      now: NOW,
    })
    expect(plan).toEqual({ ok: true, action: 'replace' })
  })

  it('explicit intent expecting nothing running may start fresh', () => {
    const plan = planTimerStart({
      current: null,
      incoming: { key: 'title:x', startedAt: NOW },
      intent: 'explicit-start',
      expectedStartedAt: null,
      now: NOW,
    })
    expect(plan).toEqual({ ok: true, action: 'start' })
  })

  it('explicit intent with a wrong expectation is still rejected', () => {
    const plan = planTimerStart({
      current: running,
      incoming: { key: 'title:other', startedAt: NOW },
      intent: 'explicit-start',
      expectedStartedAt: null,
      now: NOW,
    })
    expect(plan.ok).toBe(false)
  })

  it('a fresh start with nothing running works for older clients (no intent)', () => {
    const plan = planTimerStart({
      current: null,
      incoming: { key: 'title:x', startedAt: NOW },
      intent: undefined,
      expectedStartedAt: undefined,
      now: NOW,
    })
    expect(plan).toEqual({ ok: true, action: 'start' })
  })

  it('re-PUT of the exact running timer is an idempotent duplicate', () => {
    const plan = planTimerStart({
      current: running,
      incoming: { key: running.key, startedAt: new Date(running.startedAt) },
      intent: undefined,
      expectedStartedAt: undefined,
      now: new Date('2026-12-20T23:00:00.000Z'),
    })
    expect(plan).toEqual({ ok: true, action: 'start-duplicate' })
  })

  it('a discard naming a different timer cannot delete the running one', () => {
    expect(
      planTimerClear({ current: running, expectedStartedAt: '2026-12-20T20:00:00.000Z' }).ok
    ).toBe(false)
    expect(planTimerClear({ current: running, expectedStartedAt: null }).ok).toBe(false)
    expect(
      planTimerClear({ current: running, expectedStartedAt: running.startedAt })
    ).toEqual({ ok: true, action: 'discard' })
    expect(planTimerClear({ current: null, expectedStartedAt: undefined })).toEqual({
      ok: true,
      action: 'clear-empty',
    })
  })
})

describe('entry provenance carry-through', () => {
  const identity = { clientApp: 'commonplace-web', trigger: 'stop', userAgent: '' }

  it('stop flow: startedBy carries from the running timer, endedBy is the caller', () => {
    const out = entryProvenance({
      body: {
        startedAt: running.startedAt,
        endedAt: '2026-12-20T22:00:00.000Z',
      },
      identity,
      currentTimer: running,
      now: new Date('2026-12-20T22:00:30.000Z'),
    })
    expect(out).toEqual({ startedBy: 'api', endedBy: 'commonplace-web' })
  })

  it('explicit body fields win over carry-through', () => {
    const out = entryProvenance({
      body: {
        startedAt: running.startedAt,
        endedAt: '2026-12-20T22:00:00.000Z',
        startedBy: 'shortcut',
        endedBy: 'timer-ios',
      },
      identity,
      currentTimer: running,
      now: new Date('2026-12-20T22:00:30.000Z'),
    })
    expect(out).toEqual({ startedBy: 'shortcut', endedBy: 'timer-ios' })
  })

  it('legacy/manual entry: unknown stays null, never guessed', () => {
    const out = entryProvenance({
      body: { startedAt: '2026-11-01T10:00:00.000Z', endedAt: '2026-11-01T11:00:00.000Z' },
      identity,
      currentTimer: null,
      now: NOW,
    })
    expect(out).toEqual({ startedBy: null, endedBy: null })
    expect(
      entryProvenance({ body: {}, identity, currentTimer: running, now: NOW })
    ).toEqual({ startedBy: null, endedBy: null })
  })
})

describe('audit record construction', () => {
  it('records when, what, which app, trigger, and before/after', () => {
    const rec = buildAuditRecord({
      action: 'discard',
      identity: { clientApp: 'commonplace-web', trigger: 'discard', userAgent: 'UA' },
      oldTimer: running,
      newTimer: null,
      at: NOW,
    })
    expect(rec.at).toBe(NOW)
    expect(rec.action).toBe('discard')
    expect(rec.clientApp).toBe('commonplace-web')
    expect(rec.trigger).toBe('discard')
    expect(rec.oldTimer.startedBy).toBe('api')
    expect(rec.newTimer).toBeNull()
    expect(rec.entryId).toBeNull()
  })

  it('timerSnapshot normalizes legacy rows to startedBy null', () => {
    expect(
      timerSnapshot({ key: 'k', kind: 'reading', startedAt: NOW })
    ).toEqual({
      key: 'k',
      kind: 'reading',
      label: '',
      startedAt: NOW.toISOString(),
      startedBy: null,
    })
    expect(timerSnapshot(null)).toBeNull()
  })
})
