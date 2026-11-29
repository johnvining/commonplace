// Deterministic parity seed (U0) — test harness only, no server/src changes.
//
// Follows server/test/setup.js patterns: everything is created through the
// real HTTP API with an authenticated supertest agent, then a few fields the
// API deliberately does not accept (createdAt/updatedAt, review schedule,
// open counts) are pinned to fixed dates with raw collection updates.
//
// Deterministic: names, texts, years, and the dates below are fixed.
// Not deterministic: Mongo _ids, minted nick keys, and image filename
// prefixes — those are captured in the returned manifest, and consumers
// must look entities up by their seed key (e.g. "noteLong"), not by id.
//
// OpenAI: callers must blank the key first (setup.js does this for tests;
// the CLI scripts set OPENAI_API_KEY='' before loading the app), so note
// saves never schedule embedding/OCR work.

export const PARITY_DATES = {
  created: '2026-01-10T12:00:00.000Z',
  edited: '2026-01-12T12:00:00.000Z',
  reviewedAt: '2026-01-01T12:00:00.000Z',
  reviewDueAt: '2026-01-08T12:00:00.000Z', // overdue vs the other fixed dates
  lastOpenedAt: '2026-01-05T12:00:00.000Z',
  pinnedAtMs: Date.parse('2026-01-11T12:00:00.000Z'),
  timeEntryDay: '2026-01-15',
  timerStartedAt: '2026-01-15T09:00:00.000Z',
}

const LONG_TEXT = Array.from({ length: 14 }, (_, i) =>
  `Parity long note line ${i + 1}: a fixed sentence so screenshots and clamps have stable input.`
).join('\n')

function must(cond, what, body) {
  if (!cond) throw new Error(`parity-seed: ${what} failed: ${JSON.stringify(body)?.slice(0, 400)}`)
}

async function nickFor(agent, type, id) {
  const res = await agent.put(`/api/nick/${type}/${id}`).send({})
  must(res.status === 200 && res.body?.data?.key, `nick for ${type} ${id}`, res.body)
  return res.body.data.key
}

// Raw, timestamp-free update so fixed dates survive (mongoose updateOne
// would restamp updatedAt to now).
async function pinFields(mongoose, modelName, id, fields) {
  const Model = mongoose.model(modelName)
  await Model.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(id) },
    { $set: fields }
  )
}

const fixedStamps = () => ({
  createdAt: new Date(PARITY_DATES.created),
  updatedAt: new Date(PARITY_DATES.edited),
})

/**
 * Seed the full parity dataset through `agent` (an authenticated supertest
 * agent for the app under test). Returns the manifest written to
 * parity/fixtures.json. Assumes an empty database.
 */
export async function seedParity(agent, mongoose) {
  const E = {}

  // --- Authors (BC author exercises formatYear BC paths) ---
  const mkAuthor = async (key, name, extra = {}) => {
    const res = await agent.post('/api/auth/').send({ name })
    must(res.status === 201, `create author ${name}`, res.body)
    const author = res.body.data
    if (Object.keys(extra).length) {
      const up = await agent.put(`/api/auth/${author._id}`).send(extra)
      must(up.status === 200, `update author ${name}`, up.body)
    }
    E[key] = { id: author._id, nick: await nickFor(agent, 'auth', author._id), name }
    await pinFields(mongoose, 'author', author._id, fixedStamps())
    return E[key]
  }
  await mkAuthor('authorAristotle', 'Aristotle', { birth_year: -384, death_year: -322, usernames: ['aristotle'] })
  await mkAuthor('authorEditor', 'Parity Editor', { birth_year: 1970 })
  await mkAuthor('authorTranslator', 'Parity Translator', { birth_year: 1980 })
  await mkAuthor('authorModern', 'Parity Modern', { birth_year: 1990 })

  // --- Work with editors/translators, summary, citation ---
  {
    const res = await agent.post('/api/work/').send({ name: 'Parity Poetics' })
    must(res.status === 201, 'create credited work', res.body)
    const work = res.body.data
    const up = await agent.put(`/api/work/${work._id}`).send({
      authors: [E.authorAristotle.id],
      editors: [E.authorEditor.id],
      translators: [E.authorTranslator.id],
      year: 2001,
      url: 'https://example.com/parity-poetics',
      original_name: 'Peri Poiētikēs (parity)',
      citation_information: 'Parity Press, 2001',
      summary: 'A **fixed** summary for parity screenshots.',
    })
    must(up.status === 200, 'update credited work', up.body)
    E.workCredited = { id: work._id, nick: await nickFor(agent, 'work', work._id), name: 'Parity Poetics' }
    await pinFields(mongoose, 'work', work._id, fixedStamps())
  }

  // --- Works for the merged-nick fixture ---
  {
    const keepRes = await agent.post('/api/work/').send({ name: 'Parity Merge Keep' })
    const dropRes = await agent.post('/api/work/').send({ name: 'Parity Merge Drop' })
    must(keepRes.status === 201 && dropRes.status === 201, 'create merge works', dropRes.body)
    const keep = keepRes.body.data
    const drop = dropRes.body.data
    const dropNick = await nickFor(agent, 'work', drop._id)
    const merged = await agent.post(`/api/work/${drop._id}/merge`).send({ into: keep._id })
    must(merged.status === 200, 'merge works', merged.body)
    E.workMergeKeep = { id: keep._id, nick: await nickFor(agent, 'work', keep._id), name: 'Parity Merge Keep' }
    E.mergedNick = { key: dropNick, mergedFrom: 'Parity Merge Drop', intoId: keep._id }
    await pinFields(mongoose, 'work', keep._id, fixedStamps())
  }

  // --- Ideas and piles ---
  {
    const res = await agent.post('/api/idea/').send({ name: 'Parity Idea' })
    must(res.status === 201, 'create idea', res.body)
    const idea = res.body.data
    const up = await agent.put(`/api/idea/${idea._id}`).send({ text: 'Fixed idea overview.', start_year: 2020, end_year: 2026 })
    must(up.status === 200, 'update idea', up.body)
    E.ideaMain = { id: idea._id, nick: await nickFor(agent, 'idea', idea._id), name: 'Parity Idea' }
    await pinFields(mongoose, 'idea', idea._id, fixedStamps())
  }
  const mkPile = async (key, name, extra = {}) => {
    const res = await agent.post('/api/pile/').send({ name })
    must(res.status === 201, `create pile ${name}`, res.body)
    const pile = res.body.data
    if (Object.keys(extra).length) {
      const up = await agent.put(`/api/pile/${pile._id}`).send(extra)
      must(up.status === 200, `update pile ${name}`, up.body)
    }
    E[key] = { id: pile._id, nick: await nickFor(agent, 'pile', pile._id), name }
    await pinFields(mongoose, 'pile', pile._id, fixedStamps())
    return E[key]
  }
  // "Piece:" name exercises the PileName prefix split.
  await mkPile('pileMain', 'Piece: Parity Piece', { text: 'Fixed pile overview.' })
  await mkPile('pileEmpty', 'Parity Empty Pile')

  // --- Notes ---
  const mkNote = async (key, body, { pin = null } = {}) => {
    const res = await agent.post('/api/note/').send(body)
    must(res.status === 201, `create note ${key}`, res.body)
    const note = res.body // POST /api/note returns the raw record
    E[key] = { id: note._id, nick: await nickFor(agent, 'note', note._id), title: note.title ?? null }
    await pinFields(mongoose, 'note', note._id, { ...fixedStamps(), ...(pin ?? {}) })
    return E[key]
  }

  const long = await mkNote('noteLong', {
    title: 'Parity Long Note',
    text: LONG_TEXT,
    take: 'A fixed take, in the serif-italic take style.',
    url: 'https://example.com/parity-long',
    year: -384,
    page: '12',
    authors: [E.authorModern.id],
    people: [E.authorAristotle.id],
    work: E.workCredited.id,
  }, { pin: { openCount: 25, lastOpenedAt: new Date(PARITY_DATES.lastOpenedAt) } })
  {
    const ideaRes = await agent.put(`/api/note/${long.id}/idea`).send({ id: E.ideaMain.id })
    must(ideaRes.status === 200, 'link idea to long note', ideaRes.body)
    const pileRes = await agent.put(`/api/note/${long.id}/pile`).send({ id: E.pileMain.id })
    must(pileRes.status === 200, 'link pile to long note', pileRes.body)
    // Link endpoints restamp updatedAt; re-pin.
    await pinFields(mongoose, 'note', long.id, fixedStamps())
  }

  await mkNote('noteShort', { title: 'Parity Short Note', text: 'One fixed line.' })
  await mkNote('noteEmpty', {})

  const imageNote = await mkNote('noteImage', { title: 'Parity Image Note', text: 'Note with one seeded image.' })
  {
    const up = await agent
      .put(`/api/note/${imageNote.id}/image`)
      .attach('image', Buffer.from('fake-jpg-bytes-parity-seed'), 'parity-seed.jpg')
    must(up.status === 200 && up.body?.data?.newNote?.images?.length === 1, 'upload seed image', up.body)
    E.noteImage.image = up.body.data.newNote.images[0]
    await pinFields(mongoose, 'note', imageNote.id, fixedStamps())
  }

  await mkNote('noteStarred', { title: 'Parity Starred Note', text: 'Starred via pin sync.' })

  await mkNote('noteOverdue', { title: 'Parity Overdue Review', text: 'Due before the other fixed dates.' }, {
    pin: {
      reviewedAt: new Date(PARITY_DATES.reviewedAt),
      reviewDueAt: new Date(PARITY_DATES.reviewDueAt),
      reviewCount: 2,
      reviewInterval: 7,
      openCount: 3,
      lastOpenedAt: new Date(PARITY_DATES.lastOpenedAt),
    },
  })

  // --- Retired nick: create, capture nick, delete ---
  {
    const retired = await mkNote('noteRetiredDeleted', { title: 'Parity Retired Note' })
    const del = await agent.delete(`/api/note/${retired.id}`)
    must([200, 204].includes(del.status), 'delete retired-note fixture', del.body)
    E.retiredNick = { key: retired.nick, name: 'Parity Retired Note' }
    delete E.noteRetiredDeleted
  }

  // --- Pins: confirmed via sync at a fixed time; one pending op fixture ---
  const pinOps = [
    { op: 'pin', type: 'note', id: E.noteStarred.id, label: 'Parity Starred Note', href: `/note/${E.noteStarred.id}`, at: PARITY_DATES.pinnedAtMs },
    { op: 'pin', type: 'pile', id: E.pileMain.id, label: 'Piece: Parity Piece', href: `/pile/${E.pileMain.id}`, at: PARITY_DATES.pinnedAtMs + 1000 },
  ]
  {
    const res = await agent.post('/api/pin/sync').send({ ops: pinOps })
    must(res.status === 200 && Array.isArray(res.body?.data) && res.body.data.length === 2, 'sync seed pins', res.body)
  }
  // "Pending" pins exist only in a client queue (AppState pinQueue), never on
  // the server; the fixture is the queued op a client would hold offline.
  const pendingPinOp = { op: 'pin', type: 'note', id: E.noteLong.id, label: 'Parity Long Note', href: `/note/${E.noteLong.id}`, at: PARITY_DATES.pinnedAtMs + 2000 }

  // --- Time: one logged entry + a running timer on the main pile ---
  {
    const res = await agent.post('/api/time/').send({
      kind: 'reading', minutes: 45, date: PARITY_DATES.timeEntryDay, pile: E.pileMain.id, title: 'Parity reading session',
    })
    must(res.status === 201, 'create seed time entry', res.body)
    E.timeEntry = { id: res.body.data._id }
  }
  const runningTimer = {
    key: `pile:${E.pileMain.id}`, kind: 'writing', label: 'Piece: Parity Piece', startedAt: PARITY_DATES.timerStartedAt,
  }
  {
    const res = await agent.put('/api/time/timer').send(runningTimer)
    must(res.status === 200, 'set seed running timer', res.body)
  }

  return {
    version: 1,
    note: 'Generated by server/scripts/export-fixtures.mjs (parity-seed-core). Ids/nicks vary per run; content and fixedDates do not.',
    credentials: { username: 'commonplace', password: 'testpass' },
    fixedDates: { ...PARITY_DATES },
    entities: E,
    retiredNick: E.retiredNick,
    mergedNick: E.mergedNick,
    pendingPinOp,
    runningTimer,
  }
}

/**
 * Fetch the golden API payloads for a seeded database. Returns a map of
 * filename -> full response body (the {data: ...} envelope is preserved,
 * except stats which answers {success, data}).
 */
export async function collectGolden(agent, manifest) {
  const e = manifest.entities
  const get = async (name, path) => {
    const res = await agent.get(path)
    must(res.status === 200, `golden GET ${path}`, res.body)
    return [name, res.body]
  }
  const entries = await Promise.all([
    get('notes-recent.json', '/api/note/all/1'),
    get('note-long.json', `/api/note/${e.noteLong.id}`),
    get('note-image.json', `/api/note/${e.noteImage.id}`),
    get('work-credited.json', `/api/work/${e.workCredited.id}`),
    get('author-aristotle.json', `/api/auth/${e.authorAristotle.id}`),
    get('idea-main.json', `/api/idea/${e.ideaMain.id}`),
    get('pile-main.json', `/api/pile/${e.pileMain.id}`),
    get('pins.json', '/api/pin/'),
    get('running-timer.json', '/api/time/timer'),
    get('time-entries.json', '/api/time/'),
    get('nick-retired.json', `/api/nick/${manifest.retiredNick.key}`),
    get('nick-alias.json', `/api/nick/${manifest.mergedNick.key}`),
    get('stats.json', '/api/stats'),
  ])
  const golden = Object.fromEntries(entries)
  golden['pin-pending-op.json'] = manifest.pendingPinOp
  return golden
}
