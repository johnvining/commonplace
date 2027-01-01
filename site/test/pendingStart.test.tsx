import { describe, expect, it } from 'vitest'
import {
  createPendingStart,
  decidePutFailure,
  decideRetry,
  isTransportError,
  parsePendingStart,
  pendingElapsedMinutes,
  serializePendingStart,
} from '../pendingStart'

const START = Date.parse('2027-01-01T10:00:00.000Z')
const pending = createPendingStart({
  key: 'title:morning pages',
  kind: 'writing',
  label: 'Morning pages',
  startedAt: START,
})

describe('pending-start outbox state machine (#663)', () => {
  it('persists subject, kind, and original startedAt across a reload round-trip', () => {
    const restored = parsePendingStart(serializePendingStart(pending))
    expect(restored).toEqual(pending)
    expect(restored?.startedAt).toBe(START)
  })

  it('rejects malformed persisted records instead of resurrecting them', () => {
    expect(parsePendingStart(null)).toBeNull()
    expect(parsePendingStart('not json')).toBeNull()
    expect(parsePendingStart(JSON.stringify({ key: '', kind: 'writing', startedAt: START }))).toBeNull()
    expect(parsePendingStart(JSON.stringify({ key: 'title:x', kind: 'bogus', startedAt: START }))).toBeNull()
    expect(parsePendingStart(JSON.stringify({ key: 'title:x', kind: 'writing', startedAt: 'soon' }))).toBeNull()
  })

  it('classifies transport failures vs answered refusals', () => {
    expect(isTransportError(new Error('offline'))).toBe(true)
    expect(isTransportError({ code: 'ERR_NETWORK' })).toBe(true)
    expect(isTransportError({ response: { status: 502 } })).toBe(true)
    expect(isTransportError({ response: { status: 503 } })).toBe(true)
    expect(isTransportError({ response: { status: 409 } })).toBe(false)
    expect(isTransportError({ response: { status: 400 } })).toBe(false)
    expect(isTransportError(null)).toBe(false)
  })

  it('retry with nothing running PUTs the original startedAt', () => {
    const d = decideRetry(pending, null)
    expect(d.action).toBe('put')
    if (d.action === 'put') {
      expect(d.timer).toEqual({
        key: 'title:morning pages',
        kind: 'writing',
        label: 'Morning pages',
        startedAt: '2027-01-01T10:00:00.000Z',
        startedBy: 'commonplace-web',
      })
    }
  })

  it('retry that finds its own start already landed confirms instead of re-PUTting', () => {
    const d = decideRetry(pending, {
      key: pending.key,
      kind: 'writing',
      startedAt: new Date(START).toISOString(),
      startedBy: 'commonplace-web',
    })
    expect(d.action).toBe('confirmed')
  })

  it('retry that finds a different timer running conflicts and never overwrites', () => {
    const other = {
      key: 'title:other work',
      kind: 'reading' as const,
      startedAt: new Date(START - 60000).toISOString(),
      startedBy: 'commonplace-ios',
    }
    const d = decideRetry(pending, other)
    expect(d.action).toBe('conflict')
    if (d.action === 'conflict') expect(d.remote).toEqual(other)
    // Same subject but a different start is still someone else's timer.
    expect(decideRetry(pending, { ...other, key: pending.key }).action).toBe('conflict')
  })

  it('a transport PUT failure keeps retrying; a 409 stops retrying as a conflict', () => {
    expect(decidePutFailure(new Error('offline'))).toEqual({ action: 'retry' })
    expect(decidePutFailure({ response: { status: 502 } })).toEqual({ action: 'retry' })
    expect(decidePutFailure({ response: { status: 409 } })).toEqual({
      action: 'conflict',
      status: 409,
    })
  })

  it('stop-while-pending elapsed minutes come from the original startedAt', () => {
    expect(pendingElapsedMinutes(pending, START + 44 * 60000)).toBe(44)
    expect(pendingElapsedMinutes(pending, START + 10 * 1000)).toBe(1)
  })
})
