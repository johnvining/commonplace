import { describe, expect, it, vi } from 'vitest'
import { authedAgent, createAuthor, createIdea, createNote, createPile, createWork } from './setup.js'
import { buildTimeline } from '../src/utils/timeline.js'
import {
  fillYearsForRecord,
  normalizeYearsSuggestion,
  pendingYearsFillCount,
  runFillYears,
  scheduleYearsFill,
} from '../src/utils/fillYears.js'

describe('buildTimeline (#187)', () => {
  it('shapes spans, points, note years, and a padded range', () => {
    const data = buildTimeline({
      authors: [
        { _id: 'a1', name: 'Aristotle', start: -384, end: -322 },
        { _id: 'a2', name: 'Undated', start: null, end: null },
        { _id: 'a3', name: 'Living', start: 1962, end: null },
      ],
      ideas: [{ _id: 'i1', name: 'Stoicism', start: -300, end: 200 }],
      piles: [{ _id: 'p1', name: 'Era', start: 1900, end: 1999 }],
      works: [
        { _id: 'w1', name: 'Poetics', year: -335 },
        { _id: 'w2', name: 'Undated', year: null },
      ],
      noteYears: [{ year: 2020, count: 3 }, { year: -300, count: 1 }],
    })
    expect(data.authors.map((a) => a.name)).toEqual(['Aristotle', 'Living'])
    expect(data.authors[1].end).toBeNull()
    expect(data.works).toHaveLength(1)
    expect(data.range.min).toBeLessThan(-384)
    expect(data.range.max).toBeGreaterThan(2020)
  })

  it('has no range when nothing is dated', () => {
    expect(buildTimeline({ authors: [], ideas: [], piles: [], works: [], noteYears: [] }).range).toBeNull()
  })
})

describe('normalizeYearsSuggestion (#329)', () => {
  it('accepts sane years and rejects nonsense', () => {
    expect(normalizeYearsSuggestion({ start: -384, end: -322, confidence: 'high', basis: 'x' }))
      .toMatchObject({ start: -384, end: -322, confidence: 'high' })
    expect(normalizeYearsSuggestion({ start: '1900', end: null, confidence: 'medium' }))
      .toMatchObject({ start: 1900, end: null })
    expect(normalizeYearsSuggestion({ start: 2000, end: 1900 })).toBeNull()
    expect(normalizeYearsSuggestion({ start: 99999, end: null })).toBeNull()
    expect(normalizeYearsSuggestion({ start: null, end: null })).toBeNull()
    expect(normalizeYearsSuggestion('junk')).toBeNull()
  })
})

describe('fill years runner', () => {
  it('fills only missing fields and skips low-confidence guesses', async () => {
    const agent = await authedAgent()
    const dated = await createAuthor(agent, 'Known Birth')
    const Auth = (await import('../src/resources/auth/auth.model.js')).Auth
    await Auth.updateOne({ _id: dated._id }, { birth_year: 1800 })
    const unknownIdea = await createIdea(agent, 'Vague Notion')
    const stoicism = await createIdea(agent, 'Stoicism')

    let calls = 0
    const logs = []
    const dry = await runFillYears({ dryRun: true, log: (l) => logs.push(l), fetcher: async () => { calls++; return null } })
    expect(dry).toEqual({ filled: 0, skipped: 0 })
    expect(calls).toBe(0)

    const fetcher = async (kind, name) => {
      if (name === 'Known Birth') return { start: 1799, end: 1880, confidence: 'high', basis: 'test' }
      if (name === 'Stoicism') return { start: -300, end: null, confidence: 'high', basis: 'test' }
      return { start: 2000, end: 2001, confidence: 'low', basis: 'test' }
    }
    const result = await runFillYears({ dryRun: false, log: (l) => logs.push(l), fetcher })
    // Setup helpers may add their own authors/ideas; assert on ours.
    expect(result.filled).toBeGreaterThanOrEqual(2)
    const afterAuthor = await Auth.findById(dated._id).lean()
    expect(afterAuthor.birth_year).toBe(1800)
    expect(afterAuthor.death_year).toBe(1880)
    const Idea = (await import('../src/resources/idea/idea.model.js')).default
    expect((await Idea.findById(stoicism._id).lean()).start_year).toBe(-300)
    expect((await Idea.findById(unknownIdea._id).lean()).start_year).toBeUndefined()
  })
})

describe('deferred years fill for new records', () => {
  it('fills a work publication year only on a clear suggestion, with provenance', async () => {
    const agent = await authedAgent()
    const author = await createAuthor(agent, 'Deferred Author')
    const work = await createWork(agent, { name: 'Deferred Work', authors: [author._id] })
    const Work = (await import('../src/resources/work/work.model.js')).default

    const medium = await fillYearsForRecord('work', work._id, {
      fetcher: async () => ({ start: 2001, end: null, confidence: 'medium', basis: 'maybe' }),
    })
    expect(medium).toMatchObject({ status: 'skipped', reason: 'medium confidence' })
    expect((await Work.findById(work._id).lean()).year).toBeUndefined()

    let seenContext = ''
    const filled = await fillYearsForRecord('work', work._id, {
      force: true,
      fetcher: async (kind, name, person, context) => {
        seenContext = context
        return { start: 2002, end: null, confidence: 'high', basis: 'first edition' }
      },
    })
    expect(seenContext).toBe('Deferred Author')
    expect(filled).toMatchObject({ status: 'filled', fields: { year: 2002 } })
    const stored = await Work.findById(work._id).lean()
    expect(stored).toMatchObject({ year: 2002, yearsSource: 'ai', yearsBasis: 'first edition' })
    expect(stored.yearsCheckedAt).toBeInstanceOf(Date)
  })

  it('schedules once per record and stamps checked so it does not re-ask', async () => {
    const agent = await authedAgent()
    const author = await createAuthor(agent, 'Soon Dated')
    let calls = 0
    const fetcher = async () => {
      calls++
      return { start: 1900, end: 1970, confidence: 'high', basis: 'test' }
    }
    expect(scheduleYearsFill('author', author._id, { delayMs: 0, fetcher })).toBe(true)
    expect(scheduleYearsFill('author', author._id, { delayMs: 0, fetcher })).toBe(true)
    await vi.waitFor(async () => {
      const Auth = (await import('../src/resources/auth/auth.model.js')).Auth
      expect((await Auth.findById(author._id).lean()).birth_year).toBe(1900)
    })
    expect(pendingYearsFillCount()).toBe(0)
    expect(calls).toBe(1)

    const again = await fillYearsForRecord('author', author._id, { fetcher })
    expect(again).toMatchObject({ status: 'skipped' })
    expect(calls).toBe(1)
  })
})

describe('timeline endpoint', () => {
  it('serves every dated kind on one range', async () => {
    const agent = await authedAgent()
    const author = await createAuthor(agent, 'Aristotle')
    const Auth = (await import('../src/resources/auth/auth.model.js')).Auth
    await Auth.updateOne({ _id: author._id }, { birth_year: -384, death_year: -322 })
    const idea = await createIdea(agent, 'Stoicism')
    const Idea = (await import('../src/resources/idea/idea.model.js')).default
    await Idea.updateOne({ _id: idea._id }, { start_year: -300, end_year: 200 })
    const pile = await createPile(agent, 'Century')
    const Pile = (await import('../src/resources/pile/pile.model.js')).default
    await Pile.updateOne({ _id: pile._id }, { start_year: 1900, end_year: 1999 })
    const work = await createWork(agent, { name: 'Poetics' })
    const Work = (await import('../src/resources/work/work.model.js')).default
    await Work.updateOne({ _id: work._id }, { year: -335 })
    await createNote(agent, { title: 'Dated', year: 2020 })
    await createNote(agent, { title: 'Dated by work', work: work._id })

    const res = await agent.get('/api/stats/timeline').expect(200)
    const data = res.body.data
    expect(data.authors[0]).toMatchObject({ name: 'Aristotle', start: -384, end: -322 })
    expect(data.ideas[0]).toMatchObject({ start: -300, end: 200 })
    expect(data.piles[0]).toMatchObject({ start: 1900, end: 1999 })
    expect(data.works[0]).toMatchObject({ name: 'Poetics', year: -335 })
    expect(data.noteYears).toContainEqual({ year: 2020, count: 1 })
    expect(data.noteYears).toContainEqual({ year: -335, count: 1 })
    expect(data.derivedNoteCount).toBe(1)
    expect(data.range.min).toBeLessThanOrEqual(-384)
  })
})

describe('timeline pile subset', () => {
  it('scopes to the pile works, their authors, and its notes', async () => {
    const agent = await authedAgent()
    const Pile = (await import('../src/resources/pile/pile.model.js')).default
    const Work = (await import('../src/resources/work/work.model.js')).default
    const Auth = (await import('../src/resources/auth/auth.model.js')).Auth

    const pile = await createPile(agent, 'Subset Pile')
    const otherPile = await createPile(agent, 'Other Pile')
    const author = await createAuthor(agent, 'Subset Author')
    await Auth.updateOne({ _id: author._id }, { birth_year: 1800, death_year: 1880 })
    const outsider = await createAuthor(agent, 'Outsider Author')
    await Auth.updateOne({ _id: outsider._id }, { birth_year: 1700, death_year: 1780 })

    const inWork = await createWork(agent, { name: 'In Work', authors: [author._id] })
    await Work.updateOne({ _id: inWork._id }, { year: 1850, piles: [pile._id] })
    const undatedWork = await createWork(agent, { name: 'Undated In Work' })
    await Work.updateOne({ _id: undatedWork._id }, { piles: [pile._id] })
    const outWork = await createWork(agent, { name: 'Out Work', authors: [outsider._id] })
    await Work.updateOne({ _id: outWork._id }, { year: 1750, piles: [otherPile._id] })

    await createNote(agent, { title: 'Note on in work', work: inWork._id })
    await createNote(agent, { title: 'Note in pile', year: 1860, piles: [pile._id] })
    await createNote(agent, { title: 'Outside note', year: 1701 })

    const res = await agent.get(`/api/stats/timeline?pile=${pile._id}`).expect(200)
    const data = res.body.data
    expect(data.subset).toMatchObject({ type: 'pile', name: 'Subset Pile' })
    expect(data.undatedWorks).toBe(1)
    expect(data.works.map((w) => w.name)).toEqual(['In Work'])
    expect(data.authors.map((a) => a.name)).toEqual(['Subset Author'])
    expect(data.ideas).toEqual([])
    expect(data.noteYears).toContainEqual({ year: 1850, count: 1 })
    expect(data.noteYears).toContainEqual({ year: 1860, count: 1 })
    expect(data.noteYears).not.toContainEqual({ year: 1701, count: 1 })
    expect(data.range.min).toBeGreaterThan(1700)
  })

  it('404s for an unknown pile', async () => {
    const agent = await authedAgent()
    await agent.get('/api/stats/timeline?pile=507f1f77bcf86cd799439011').expect(404)
    await agent.get('/api/stats/timeline?pile=not-an-id').expect(404)
  })
})
