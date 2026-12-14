import { describe, expect, it, vi } from 'vitest'
import { authedAgent, createNote, createWork, createIdea } from './setup.js'

// Note saves re-embed in the background; keep that off OpenAI. The
// embeddings under test are seeded directly with saveEmbedding, which
// writes Mongo and the in-memory cache together, as production does.
vi.mock('../src/utils/embeddings.js', async (orig) => {
  const actual = await orig()
  return { ...actual, embedNoteIfStale: vi.fn().mockResolvedValue(null) }
})

async function seedEmbedding(noteId, embedding) {
  const { saveEmbedding } = await import('../src/utils/embeddingRefresh.js')
  await saveEmbedding(noteId, { embedding, embeddingHash: 'test' })
}

describe('GET /api/note/:id/related', () => {
  it('ranks other notes by stored-embedding cosine, nearest first, self excluded', async () => {
    const agent = await authedAgent()
    const self = await createNote(agent, { title: 'self' })
    const near = await createNote(agent, { title: 'near' })
    const mid = await createNote(agent, { title: 'mid' })
    const far = await createNote(agent, { title: 'far' })
    await seedEmbedding(self._id, [1, 0])
    await seedEmbedding(near._id, [0.99, 0.1])
    await seedEmbedding(mid._id, [0.7, 0.7])
    await seedEmbedding(far._id, [0, 1])

    const res = await agent.get(`/api/note/${self._id}/related?limit=30`).expect(200)
    const titles = res.body.data.map((n) => n.title)
    expect(titles.slice(0, 3)).toEqual(['near', 'mid', 'far'])
    expect(titles).not.toContain('self')
    expect(res.body.data[0]._similarity).toBeGreaterThan(res.body.data[1]._similarity)
    // Embeddings stay server-side.
    expect(res.body.data[0].embedding).toBeUndefined()
  })

  it('honours limit and populates like a search result', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'A Work' })
    const idea = await createIdea(agent, 'an idea')
    const self = await createNote(agent, { title: 'self2' })
    const other = await createNote(agent, { title: 'other', work: work._id, ideas: [idea._id] })
    const third = await createNote(agent, { title: 'third' })
    await seedEmbedding(self._id, [0, 1])
    await seedEmbedding(other._id, [0.1, 0.99])
    await seedEmbedding(third._id, [0.2, 0.98])

    const res = await agent.get(`/api/note/${self._id}/related?limit=1`).expect(200)
    expect(res.body.data).toHaveLength(1)
    expect(res.body.data[0].title).toBe('other')
    expect(res.body.data[0].work.name).toBe('A Work')
    expect(res.body.data[0].ideas.map((i) => i.name)).toEqual(['an idea'])
  })

  it('returns empty when the note has no embedding (no keyword fallback)', async () => {
    const agent = await authedAgent()
    const self = await createNote(agent, { title: 'unembedded' })
    const other = await createNote(agent, { title: 'unembedded' })
    await seedEmbedding(other._id, [1, 0])

    const res = await agent.get(`/api/note/${self._id}/related`).expect(200)
    expect(res.body.data).toEqual([])
  })

  it('returns empty for a malformed id', async () => {
    const agent = await authedAgent()
    const res = await agent.get('/api/note/not-an-id/related').expect(200)
    expect(res.body.data).toEqual([])
  })
})

describe('GET /api/link/note/:id population', () => {
  it('returns linked notes populated like search results, without embeddings', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'Linked Work' })
    const a = await createNote(agent, { title: 'hub' })
    const b = await createNote(agent, { title: 'linked', work: work._id })
    await seedEmbedding(b._id, [1, 0])
    await agent.put('/api/link/').send({ fromId: String(a._id), toId: String(b._id) }).expect(200)

    const res = await agent.get(`/api/link/note/${a._id}`).expect(200)
    expect(res.body.data).toHaveLength(1)
    expect(res.body.data[0].work.name).toBe('Linked Work')
    expect(res.body.data[0].embedding).toBeUndefined()
  })
})
