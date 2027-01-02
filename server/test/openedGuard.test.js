// Guardrail for #667 (RCA t561222, gate-2 pick on t935069):
// every count/open increment endpoint must have a dedupe window
// or cap, proven with pure tests — same Chicago day counts once,
// the next Chicago day counts again. No database, no
// mongodb-memory-server: recordOpened runs against an in-memory
// fake model that honours the exact filter operators the handler
// uses ($or with $exists / null / $lt), with the clock controlled
// by fake timers. A static inventory then proves no other
// increment site exists unclassified: any new $inc in server/src
// fails here until it is deduped, capped, or classified below.
import { describe, expect, it, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { recordOpened } from '../src/utils/default.controllers.js'

const srcRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')

afterEach(() => {
  vi.useRealTimers()
})

// In-memory model with the chainable shape recordOpened uses.
// The filter matcher supports exactly the operators the handler
// emits, evaluated generically — it does not know about days, so
// the day logic under test stays in openedDay/chicagoDayStart.
function fakeModel(docs) {
  const store = new Map(docs.map((d) => [String(d._id), { ...d }]))
  const matchesValue = (actual, cond) => {
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('$exists' in cond) return (actual !== undefined) === cond.$exists
      if ('$lt' in cond) return actual != null && new Date(actual) < new Date(cond.$lt)
      return false
    }
    return actual === cond
  }
  const matches = (doc, filter) => {
    for (const [key, cond] of Object.entries(filter)) {
      if (key === '$or') {
        if (!cond.some((sub) => matches(doc, sub))) return false
      } else if (!matchesValue(doc[key], cond)) {
        return false
      }
    }
    return true
  }
  const chain = (value) => ({ lean: () => ({ exec: async () => value }) })
  return {
    store,
    findOneAndUpdate(filter, update) {
      const doc = [...store.values()].find((d) => matches(d, filter))
      if (!doc) return chain(null)
      if (update.$inc) {
        for (const [k, v] of Object.entries(update.$inc)) doc[k] = (doc[k] ?? 0) + v
      }
      if (update.$set) Object.assign(doc, update.$set)
      return chain({ ...doc })
    },
    findOne(filter) {
      const doc = [...store.values()].find((d) => matches(d, filter))
      return chain(doc ? { ...doc } : null)
    },
  }
}

function fakeRes() {
  return {
    code: null,
    body: null,
    status(code) {
      this.code = code
      return { json: (body) => { this.body = body } }
    },
  }
}

const opened = (model, id) => recordOpened(model)({ params: { id } }, fakeRes())

describe('recordOpened dedupe window (#667)', () => {
  it('counts once on the same Chicago day, again the next Chicago day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T15:00:00Z')) // 10:00 CDT Jun 1
    const model = fakeModel([{ _id: 'n1', openCount: 0 }])

    expect(await opened(model, 'n1')).toEqual({ openCount: 1 })
    const firstStamp = model.store.get('n1').lastOpenedAt
    expect(await opened(model, 'n1')).toEqual({ openCount: 1 })
    // lastOpenedAt moves only when an open is counted.
    expect(model.store.get('n1').lastOpenedAt).toBe(firstStamp)

    // 23:30 CDT Jun 1: the next UTC day, still the same Chicago day.
    vi.setSystemTime(new Date('2026-06-02T04:30:00Z'))
    expect(await opened(model, 'n1')).toEqual({ openCount: 1 })
    expect(model.store.get('n1').lastOpenedAt).toBe(firstStamp)

    // 00:30 CDT Jun 2: a new Chicago day counts again.
    vi.setSystemTime(new Date('2026-06-02T05:30:00Z'))
    expect(await opened(model, 'n1')).toEqual({ openCount: 2 })
    expect(model.store.get('n1').lastOpenedAt).not.toBe(firstStamp)
    expect(await opened(model, 'n1')).toEqual({ openCount: 2 })
  })

  it('counts a record whose last counted open was a previous Chicago day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-15T15:00:00Z')) // 09:00 CST Jan 15
    const model = fakeModel([
      { _id: 'w1', openCount: 7, lastOpenedAt: new Date('2026-01-14T15:00:00Z') },
    ])
    expect(await opened(model, 'w1')).toEqual({ openCount: 8 })
    expect(await opened(model, 'w1')).toEqual({ openCount: 8 })
  })

  it('caps concurrent-shaped repeats: ten calls in one day count once', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T15:00:00Z'))
    const model = fakeModel([{ _id: 'n9', openCount: 3 }])
    for (let i = 0; i < 10; i++) await opened(model, 'n9')
    expect(model.store.get('n9').openCount).toBe(4)
  })

  it('answers 404 for a missing record instead of counting', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T15:00:00Z'))
    const model = fakeModel([])
    const res = fakeRes()
    await recordOpened(model)({ params: { id: 'nope' } }, res)
    expect(res.code).toBe(404)
  })
})

describe('increment-site inventory (#667)', () => {
  const files = fs.readdirSync(srcRoot, { recursive: true })
    .filter((f) => String(f).endsWith('.ts'))
    .map((f) => String(f))

  it('every $inc site is deduped, capped, or classified', () => {
    const sites = []
    for (const rel of files) {
      const text = fs.readFileSync(path.join(srcRoot, rel), 'utf8')
      for (const m of text.matchAll(/\$inc:\s*\{\s*([A-Za-z]+)/g)) {
        sites.push(`${rel.split(path.sep).join('/')}:${m[1]}`)
      }
    }
    // openCount: deduped one-per-Chicago-day in recordOpened.
    // highlightCount: mirror of the highlights array, moved only
    // alongside the $push/$pull that changes that array.
    // tokenVersion: auth invalidation; every bump is intended.
    expect(sites.sort()).toEqual([
      'resources/edition/edition.service.ts:highlightCount',
      'resources/edition/edition.service.ts:highlightCount',
      'resources/user/user.controllers.ts:tokenVersion',
      'resources/user/user.controllers.ts:tokenVersion',
      'utils/default.controllers.ts:openCount',
    ])
  })

  it('both opened endpoints route through the deduped handler', () => {
    for (const rel of ['resources/note/note.router.ts', 'resources/work/work.router.ts']) {
      const text = fs.readFileSync(path.join(srcRoot, rel), 'utf8')
      expect(text).toContain('/:id/opened')
      expect(text).toContain('recordOpened(')
    }
    const handler = fs.readFileSync(path.join(srcRoot, 'utils/default.controllers.ts'), 'utf8')
    // The cap is the conditional update itself: fire only when
    // the last counted open predates today's Chicago day start.
    expect(handler).toContain('chicagoDayStart')
    expect(handler).toContain('$or')
    expect(handler).toContain('openCount: 1')
  })

  it('the only other count endpoint is the deliberate rating action', () => {
    const router = fs.readFileSync(path.join(srcRoot, 'resources/note/note.router.ts'), 'utf8')
    expect(router).toContain("/:id/review")
    const controllers = fs.readFileSync(
      path.join(srcRoot, 'resources/note/note.controllers.ts'),
      'utf8',
    )
    // reqReviewNote counts a review only for a validated rating
    // submitted by the user; no refresh path calls it (the site
    // guard proves no poll loader reaches reviewNote).
    expect(controllers).toContain('RATINGS.includes(rating)')
    expect(controllers).toContain('scheduleReview')
  })
})
