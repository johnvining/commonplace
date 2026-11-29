import { describe, expect, it } from 'vitest'
import manifestJson from '../../parity/fixtures.json'
import notesRecentJson from '../../parity/golden/notes-recent.json'
import workCreditedJson from '../../parity/golden/work-credited.json'
import pinsJson from '../../parity/golden/pins.json'
import pinPendingOpJson from '../../parity/golden/pin-pending-op.json'
import runningTimerJson from '../../parity/golden/running-timer.json'
import nickRetiredJson from '../../parity/golden/nick-retired.json'
import nickAliasJson from '../../parity/golden/nick-alias.json'
import statsJson from '../../parity/golden/stats.json'

// U0 golden fixtures: the web half of "golden fixtures decode on both sides".
// The files are written by server/scripts/export-fixtures.mjs from the
// deterministic seed; this test only reads the committed copies and checks
// the shapes the site code relies on (envelopes, BC years, nick states).
// Regenerate after deliberate API shape changes — never hand-edit them.

const manifest: any = manifestJson
const body = (json: unknown): any => json

describe('parity golden fixtures (U0)', () => {
  it('manifest lists every seeded entity under a stable key', () => {
    for (const key of [
      'authorAristotle', 'workCredited', 'ideaMain', 'pileMain', 'pileEmpty',
      'noteLong', 'noteShort', 'noteEmpty', 'noteImage', 'noteStarred', 'noteOverdue',
    ]) {
      expect(manifest.entities[key]?.id, key).toMatch(/^[0-9a-f]{24}$/)
      expect(manifest.entities[key]?.nick, key).toMatch(/^[nwipa][0-9]{6}$/)
    }
    expect(manifest.credentials).toEqual({ username: 'commonplace', password: 'testpass' })
    expect(manifest.fixedDates.reviewDueAt).toBe('2026-01-08T12:00:00.000Z')
  })

  it('notes-recent carries the seeded notes, including BC year and overdue review', () => {
    const notes: any[] = body(notesRecentJson).data
    expect(notes).toHaveLength(6)
    const long = notes.find((n) => n.title === 'Parity Long Note')
    expect(long.year).toBe(-384)
    expect(long.createdAt).toBe('2026-01-10T12:00:00.000Z')
    const overdue = notes.find((n) => n.title === 'Parity Overdue Review')
    expect(overdue.reviewDueAt).toBe('2026-01-08T12:00:00.000Z')
    expect(notes.some((n) => !n.title)).toBe(true) // the empty note
  })

  it('credited work separates authors, editors, and translators', () => {
    const work: any = body(workCreditedJson).data
    expect(work.authors.map((a: any) => a.name)).toEqual(['Aristotle'])
    expect(work.editors.map((a: any) => a.name)).toEqual(['Parity Editor'])
    expect(work.translators.map((a: any) => a.name)).toEqual(['Parity Translator'])
  })

  it('pins, pending op, and the running timer have the client wire shapes', () => {
    const pins: any[] = body(pinsJson).data
    expect(pins).toHaveLength(2)
    for (const pin of pins) {
      expect(pin).toMatchObject({ type: expect.any(String), id: expect.any(String) })
      expect(typeof pin.pinnedAt).toBe('number') // ms, per pin.controllers toItem
    }
    const pending: any = body(pinPendingOpJson)
    expect(pending).toMatchObject({ op: 'pin', type: 'note' })
    expect(pins.map((p) => p.id)).not.toContain(pending.id)
    const timer: any = body(runningTimerJson).data.timer
    expect(timer.key).toMatch(/^pile:[0-9a-f]{24}$/)
    expect(timer.startedAt).toBe('2026-01-15T09:00:00.000Z')
  })

  it('nick fixtures cover retired and merged-alias states', () => {
    const retired: any = body(nickRetiredJson).data
    expect(retired).toMatchObject({ state: 'retired', retired: true, name: 'Parity Retired Note' })
    const alias: any = body(nickAliasJson).data
    expect(alias.state).toBe('alias')
    expect(alias.mergedFrom).toBe('Parity Merge Drop')
    expect(alias.work).toMatch(/^[0-9a-f]{24}$/)
  })

  it('stats answers {success, data} with the seeded counts', () => {
    const stats: any = body(statsJson)
    expect(stats.success).toBe(true)
    expect(stats.data).toEqual({ notes: 6, authors: 4, ideas: 1, works: 2, piles: 2 })
  })
})
