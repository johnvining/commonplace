import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import mongoose from 'mongoose'
import { authedAgent } from './setup.js'
import { seedParity, collectGolden, PARITY_DATES } from '../scripts/parity-seed-core.mjs'

// Mock embeddings to avoid OpenAI work on note saves (as note.test.js does).
vi.mock('../src/utils/embeddings.js', async (orig) => {
  const actual = await orig()
  return {
    ...actual,
    embedNoteIfStale: vi.fn().mockResolvedValue(null),
    generateEmbedding: vi.fn().mockResolvedValue(new Array(256).fill(0)),
    generateBatchEmbeddings: vi.fn().mockResolvedValue([]),
    generateOcrTextIfNeeded: vi.fn().mockResolvedValue(null),
  }
})

// Isolate the seeded image upload (as note.images.test.js does).
let imageStoreRoot
beforeAll(async () => {
  imageStoreRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cp-parity-'))
  const configMod = await import('../src/config/index.js')
  configMod.default.imageStorePath = imageStoreRoot
})

afterAll(async () => {
  if (imageStoreRoot) await fs.promises.rm(imageStoreRoot, { recursive: true, force: true })
})

describe('parity seed + golden export (U0)', () => {
  it('seeds the fixed dataset and exports well-formed golden payloads', async () => {
    const agent = await authedAgent()
    const manifest = await seedParity(agent, mongoose)
    const e = manifest.entities

    // Every planned seed entity exists under its stable key.
    for (const key of [
      'authorAristotle', 'authorEditor', 'authorTranslator', 'authorModern',
      'workCredited', 'workMergeKeep', 'ideaMain', 'pileMain', 'pileEmpty',
      'noteLong', 'noteShort', 'noteEmpty', 'noteImage', 'noteStarred', 'noteOverdue',
    ]) {
      expect(e[key]?.id, key).toMatch(/^[0-9a-f]{24}$/)
      expect(e[key]?.nick, key).toMatch(/^[nwipa][0-9]{6}$/)
    }
    expect(manifest.fixedDates.reviewDueAt).toBe(PARITY_DATES.reviewDueAt)

    const golden = await collectGolden(agent, manifest)

    // BC year survives the round trip on both the note and the author.
    const long = golden['note-long.json'].data[0]
    expect(long.year).toBe(-384)
    expect(long.title).toBe('Parity Long Note')
    expect(long.text.split('\n')).toHaveLength(14)
    expect(long.createdAt).toBe(PARITY_DATES.created)
    expect(golden['author-aristotle.json'].data.birth_year).toBe(-384)

    // Editors/translators populate apart from authors.
    const work = golden['work-credited.json'].data
    expect(work.editors.map((x) => x.name)).toEqual(['Parity Editor'])
    expect(work.translators.map((x) => x.name)).toEqual(['Parity Translator'])

    // Image note carries exactly the uploaded filename.
    expect(golden['note-image.json'].data[0].images).toEqual([e.noteImage.image])

    // Recent list holds the live seeded notes (the retired one is gone).
    const titles = golden['notes-recent.json'].data.map((n) => n.title)
    expect(titles).toContain('Parity Long Note')
    expect(titles).not.toContain('Parity Retired Note')

    // Overdue review fields are the fixed ones.
    const overdue = golden['notes-recent.json'].data.find((n) => n._id === e.noteOverdue.id)
    expect(overdue.reviewDueAt).toBe(PARITY_DATES.reviewDueAt)
    expect(overdue.reviewCount).toBe(2)

    // Confirmed pins + running timer on the main pile; pending op is queued-only.
    expect(golden['pins.json'].data.map((p) => p.id).sort()).toEqual([e.noteStarred.id, e.pileMain.id].sort())
    expect(golden['running-timer.json'].data.timer).toMatchObject({
      key: `pile:${e.pileMain.id}`, kind: 'writing', startedAt: PARITY_DATES.timerStartedAt,
    })
    expect(golden['pin-pending-op.json']).toMatchObject({ op: 'pin', type: 'note', id: e.noteLong.id })
    expect(golden['pins.json'].data.map((p) => p.id)).not.toContain(e.noteLong.id)

    // Nick lifecycle fixtures: retired explains itself; merged is an alias.
    expect(golden['nick-retired.json'].data).toMatchObject({
      key: manifest.retiredNick.key, state: 'retired', retired: true, name: 'Parity Retired Note',
    })
    expect(golden['nick-alias.json'].data).toMatchObject({
      key: manifest.mergedNick.key, state: 'alias', work: e.workMergeKeep.id, mergedFrom: 'Parity Merge Drop',
    })

    // The export is plain JSON files (what export-fixtures.mjs writes).
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cp-parity-out-'))
    try {
      const { writeParityArtifacts } = await import('../scripts/parity-harness.mjs')
      await writeParityArtifacts(dir, manifest, golden)
      const written = JSON.parse(await fs.promises.readFile(path.join(dir, 'fixtures.json'), 'utf8'))
      expect(written.entities.noteLong.id).toBe(e.noteLong.id)
      for (const name of Object.keys(golden)) {
        const body = JSON.parse(await fs.promises.readFile(path.join(dir, 'golden', name), 'utf8'))
        expect(body, name).toBeTruthy()
      }
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true })
    }
  })
})
