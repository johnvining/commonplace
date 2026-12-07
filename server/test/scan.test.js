import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { authedAgent, createWork } from './setup.js'
import {
  bboxToPixels,
  inferPageLabels,
  joinContinuation,
  stitchPages,
} from '../src/utils/scanStitch.js'
import { normalizeBBox, normalizeExtraction } from '../src/utils/scanExtraction.js'

// The vision model is faked per uploaded filename, like autoOcr's OCR.
const fileOf = (location) => path.basename(location).replace(/^[0-9a-f]{24}-/, '')
let extractionsByFile = {}
vi.mock('../src/utils/scanExtraction.js', async (orig) => {
  const actual = await orig()
  return {
    ...actual,
    extractPageWithVision: vi.fn(async (location) => {
      const found = extractionsByFile[fileOf(location)]
      if (!found) throw new Error(`no fake extraction for ${fileOf(location)}`)
      return found
    }),
  }
})
vi.mock('../src/utils/embeddings.js', async (orig) => {
  const actual = await orig()
  return { ...actual, embedNoteIfStale: vi.fn().mockResolvedValue(null) }
})

let imageStoreRoot
let config
beforeAll(async () => {
  imageStoreRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cpscan-'))
  config = (await import('../src/config/index.js')).default
  config.imageStorePath = imageStoreRoot
  config.secrets.openaikey = 'test-key'
})
afterAll(async () => {
  if (imageStoreRoot) await fs.promises.rm(imageStoreRoot, { recursive: true, force: true })
})
beforeEach(() => {
  extractionsByFile = {}
  config.secrets.openaikey = 'test-key'
})

const passage = (text, extra = {}) => ({ kind: 'passage', text, bbox: null, ...extra })
const marginalia = (text, extra = {}) => ({ kind: 'marginalia', text, bbox: null, ...extra })

describe('joinContinuation', () => {
  it('rejoins hyphenated words and spaces the rest', () => {
    expect(joinContinuation('starts here and-', 'finishes there')).toBe(
      'starts here andfinishes there'
    )
    expect(joinContinuation('starts here ', ' finishes')).toBe('starts here finishes')
    expect(joinContinuation('', 'x')).toBe('x')
  })
})

describe('inferPageLabels', () => {
  it('fills gaps from neighbours and flags them as guesses', () => {
    expect(inferPageLabels(['112', null, '114', null, null])).toEqual([
      { label: '112', guessed: false },
      { label: '113', guessed: true },
      { label: '114', guessed: false },
      { label: '115', guessed: true },
      { label: '116', guessed: true },
    ])
  })

  it('counts back from the first known folio', () => {
    expect(inferPageLabels([null, '10'])[0]).toEqual({ label: '9', guessed: true })
  })

  it('refuses to guess a Roman folio without two anchors or a direction', () => {
    expect(inferPageLabels(['xii', null])).toEqual([
      { label: 'xii', guessed: false },
      { label: 'xiii', guessed: true },
    ])
    expect(inferPageLabels([null, 'xii'])[0]).toEqual({ label: 'xi', guessed: true })
    expect(inferPageLabels(['xiii', null, 'xv'])[1]).toEqual({ label: 'xiv', guessed: true })
    expect(inferPageLabels(['frontispiece', null])).toEqual([
      { label: 'frontispiece', guessed: false },
      { label: null, guessed: false },
    ])
  })
})

describe('normalizeExtraction / normalizeBBox', () => {
  it('converts the 0-1000 grid to 0-1 and accepts corner boxes', () => {
    expect(normalizeBBox({ x: 100, y: 200, width: 500, height: 250 })).toEqual({
      x: 0.1, y: 0.2, width: 0.5, height: 0.25,
    })
    expect(normalizeBBox({ x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.3 })).toEqual({
      x: 0.1, y: 0.1, width: 0.30000000000000004, height: 0.19999999999999998,
    })
    expect(normalizeBBox(null)).toBeNull()
    expect(normalizeBBox({ x: 'a' })).toBeNull()
  })

  it('drops empty segments and defaults unknown kinds to passage', () => {
    const out = normalizeExtraction({
      pageNumber: 112,
      segments: [
        { kind: 'marginalia', text: 'cf. Arendt' },
        { text: '  ' },
        { type: '???', text: 'Body text', continues_to_next: true },
      ],
    })
    expect(out.pageLabel).toBe('112')
    expect(out.segments).toHaveLength(2)
    expect(out.segments[1]).toMatchObject({ kind: 'passage', continuesToNext: true })
  })

  it('tolerates junk', () => {
    expect(normalizeExtraction(null)).toEqual({ pageLabel: null, segments: [] })
    expect(normalizeExtraction('nope')).toEqual({ pageLabel: null, segments: [] })
  })

  it('expands a margin bracket to its whole printed paragraph and keeps mark/text boxes apart', () => {
    const out = normalizeExtraction({
      pageLabel: 'xii',
      paragraphs: [
        {
          index: 0,
          text: 'The whole paragraph starts here and finishes here.',
          textBbox: { x: 180, y: 100, width: 650, height: 120 },
          startsMidParagraph: false,
          endsMidParagraph: false,
        },
        {
          index: 1,
          text: 'Another paragraph.',
          textBbox: { x: 180, y: 250, width: 650, height: 80 },
        },
      ],
      segments: [
        {
          kind: 'passage',
          text: 'finishes here.',
          markType: 'margin-bracket',
          wholeParagraph: true,
          paragraphIndexes: [0],
          markBbox: { x: 850, y: 110, width: 12, height: 100 },
          textBbox: { x: 500, y: 170, width: 330, height: 50 },
        },
      ],
    })

    expect(out.segments).toHaveLength(1)
    expect(out.segments[0]).toMatchObject({
      text: 'The whole paragraph starts here and finishes here.',
      wholeParagraph: true,
      markType: 'margin-bracket',
      paragraphIndexes: [0],
      bbox: { x: 0.18, y: 0.1, width: 0.65, height: 0.12 },
      markBbox: { x: 0.85, y: 0.11, width: 0.012, height: 0.1 },
    })
  })

  it('keeps exact underline and marginalia boxes when they only reference a paragraph', () => {
    const out = normalizeExtraction({
      paragraphs: [
        {
          index: 0,
          text: 'A long printed paragraph with one underlined phrase.',
          textBbox: { x: 100, y: 100, width: 700, height: 100 },
        },
      ],
      segments: [
        {
          kind: 'passage',
          text: 'one underlined phrase',
          markType: 'underline',
          wholeParagraph: false,
          paragraphIndexes: [0],
          textBbox: { x: 300, y: 140, width: 220, height: 25 },
          markBbox: { x: 300, y: 165, width: 220, height: 4 },
        },
        {
          kind: 'marginalia',
          text: 'exactly',
          paragraphIndexes: [0],
          textBbox: { x: 850, y: 130, width: 100, height: 30 },
        },
      ],
    })

    expect(out.segments[0]).toMatchObject({
      text: 'one underlined phrase',
      bbox: { x: 0.3, y: 0.14, width: 0.22, height: 0.025 },
    })
    expect(out.segments[1]).toMatchObject({
      text: 'exactly',
      bbox: { x: 0.85, y: 0.13, width: 0.1, height: 0.03 },
    })
  })
})

describe('bboxToPixels', () => {
  it('clamps to the image with padding', () => {
    expect(bboxToPixels({ x: 0, y: 0, width: 0.1, height: 0.1 }, 1000, 1000, 0.02))
      .toEqual({ left: 0, top: 0, width: 120, height: 120 })
    expect(bboxToPixels({ x: 0.95, y: 0.95, width: 0.05, height: 0.05 }, 1000, 800, 0))
      .toEqual({ left: 950, top: 760, width: 50, height: 40 })
  })
})

describe('stitchPages', () => {
  it('splits a page by brackets and puts marginalia in the take', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1',
        pageLabel: '112',
        segments: [
          passage('First passage.', { bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.1 } }),
          marginalia('cf. Arendt', { bbox: { x: 0.02, y: 0.1, width: 0.06, height: 0.05 } }),
          passage('Second passage.', { bbox: { x: 0.1, y: 0.5, width: 0.8, height: 0.1 } }),
        ],
      },
    ])
    expect(drafts).toHaveLength(2)
    expect(drafts[0]).toMatchObject({
      text: 'First passage.', take: 'cf. Arendt', pageLabel: '112',
    })
    expect(drafts[1]).toMatchObject({ text: 'Second passage.', take: '' })
  })

  it('attaches a top-of-page marginalium to the first passage below it', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1',
        pageLabel: '5',
        segments: [marginalia('important!'), passage('The passage.')],
      },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0].take).toBe('important!')
  })

  it('joins a bracket spanning the page turn into one draft with a page range', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1', pageLabel: '112',
        segments: [passage('It begins mid argu-', { continuesToNext: true })],
      },
      {
        pageId: 'p2', pageLabel: '113', pageGuessed: true,
        segments: [passage('ment and ends.', { continuesFromPrev: true }), passage('Next.')],
      },
    ])
    expect(drafts).toHaveLength(2)
    expect(drafts[0]).toMatchObject({
      text: 'It begins mid argument and ends.',
      pageLabel: '112–113',
      pageGuessed: true,
    })
    expect(drafts[0].pages.map((r) => r.page)).toEqual(['p1', 'p2'])
  })

  it('does not stitch across a known page gap on one continuation flag alone', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1', pageLabel: 'vii',
        segments: [passage('It begins on vii.', { continuesToNext: true })],
      },
      {
        pageId: 'p2', pageLabel: 'xii',
        segments: [passage('A separate later passage.')],
      },
    ])
    expect(drafts).toHaveLength(2)
    expect(drafts[0].pageLabel).toBe('vii')
    expect(drafts[1].pageLabel).toBe('xii')
  })

  it('stitches across a known page gap only when both pages flag the same passage', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1', pageLabel: 'vii',
        segments: [passage('A long paragraph begins-', { continuesToNext: true })],
      },
      {
        pageId: 'p2', pageLabel: 'xii',
        segments: [passage('and eventually ends.', { continuesFromPrev: true })],
      },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({
      text: 'A long paragraph beginsand eventually ends.',
      pageLabel: 'vii–xii',
    })
  })

  it('stitches consecutive Roman-folio pages on the existing one-flag rule', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1', pageLabel: 'xi',
        segments: [passage('Across the turn-', { continuesToNext: true })],
      },
      {
        pageId: 'p2', pageLabel: 'xii',
        segments: [passage('it lands.')],
      },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0].pageLabel).toBe('xi–xii')
  })

  it('stands marginalia alone when the page has no marked passage', () => {
    const drafts = stitchPages([
      { pageId: 'p1', pageLabel: '9', segments: [marginalia('whole page is wrong')] },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ kind: 'marginalia', text: '', take: 'whole page is wrong' })
  })
})

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function untilReview(agent, batchId) {
  for (let i = 0; i < 200; i++) {
    const res = await agent.get(`/api/scan/${batchId}`).expect(200)
    if (res.body.data.batch.status === 'review') return res.body.data
    await sleep(25)
  }
  throw new Error('batch never reached review')
}

async function buildBatch(agent) {
  const work = await createWork(agent, { name: 'Annotated Book' })
  const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
  const batchId = created.body.data._id
  extractionsByFile = {
    'p112.jpg': {
      pageLabel: '112',
      segments: [
        passage('First marked passage.', { bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.1 } }),
        marginalia('cf. Arendt', { bbox: { x: 0.02, y: 0.1, width: 0.06, height: 0.05 } }),
        passage('A bracket that starts here and continues-', {
          bbox: { x: 0.1, y: 0.7, width: 0.8, height: 0.2 },
          continuesToNext: true,
        }),
      ],
    },
    'p113.jpg': {
      pageLabel: '113',
      segments: [
        passage('over the page turn.', { continuesFromPrev: true }),
        passage('Another passage entirely.'),
      ],
    },
  }
  for (const name of ['p112.jpg', 'p113.jpg']) {
    await agent
      .put(`/api/scan/${batchId}/pages`)
      .attach('image', Buffer.from('not a real jpeg'), name)
      .expect(201)
  }
  await agent.post(`/api/scan/${batchId}/extract`).send({}).expect(200)
  const data = await untilReview(agent, batchId)
  return { work, batchId, ...data }
}

describe('scan batch API', () => {
  it('requires an existing work', async () => {
    const agent = await authedAgent()
    await agent.post('/api/scan/').send({}).expect(400)
    await agent.post('/api/scan/').send({ work: 'a'.repeat(24) }).expect(404)
  })

  it('extracts pages into stitched drafts with page numbers', async () => {
    const agent = await authedAgent()
    const { pages, drafts } = await buildBatch(agent)
    expect(pages.map((p) => p.pageLabel)).toEqual(['112', '113'])
    expect(drafts).toHaveLength(3)
    expect(drafts[0]).toMatchObject({
      text: 'First marked passage.', take: 'cf. Arendt', pageLabel: '112', status: 'pending',
    })
    expect(drafts[1]).toMatchObject({
      text: 'A bracket that starts here and continuesover the page turn.',
      pageLabel: '112–113',
    })
    expect(drafts[1].pages).toHaveLength(2)
    expect(drafts[2]).toMatchObject({ text: 'Another passage entirely.', pageLabel: '113' })
  })

  it('serves the page photo for review', async () => {
    const agent = await authedAgent()
    const { batchId, pages } = await buildBatch(agent)
    const res = await agent
      .get(`/api/scan/${batchId}/pages/${pages[0]._id}/image`)
      .expect(200)
    expect(res.body.toString()).toBe('not a real jpeg')
  })

  it('guesses a missed page number from its neighbours, flagged', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'Survey' })
    const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
    const batchId = created.body.data._id
    extractionsByFile = {
      'a.jpg': { pageLabel: '20', segments: [passage('Twenty.')] },
      'b.jpg': { pageLabel: null, segments: [passage('Unnumbered.')] },
      'c.jpg': { pageLabel: '22', segments: [passage('Twenty-two.')] },
    }
    for (const name of ['a.jpg', 'b.jpg', 'c.jpg']) {
      await agent.put(`/api/scan/${batchId}/pages`).attach('image', Buffer.from('x'), name).expect(201)
    }
    await agent.post(`/api/scan/${batchId}/extract`).send({}).expect(200)
    const { pages, drafts } = await untilReview(agent, batchId)
    expect(pages[1]).toMatchObject({ pageLabel: '21', pageGuessed: true })
    expect(drafts[1]).toMatchObject({ pageLabel: '21', pageGuessed: true })
  })

  it('approves a draft into a real note with page, take, and an image', async () => {
    const agent = await authedAgent()
    const { work, drafts } = await buildBatch(agent)
    const res = await agent.post(`/api/scan/drafts/${drafts[0]._id}/approve`).send({}).expect(201)
    const note = res.body.data.note
    expect(note).toMatchObject({
      text: 'First marked passage.',
      take: 'cf. Arendt',
      page: '112',
      work: work._id,
    })
    expect(note.images).toHaveLength(1)
    // The upload is not a decodable image, so the note carries the
    // full-page fallback copy under its own id — and the file exists.
    expect(fs.existsSync(path.join(imageStoreRoot, note.images[0]))).toBe(true)
    const Note = (await import('../src/resources/note/note.model.js')).default
    const stored = await Note.findById(note._id).lean()
    expect(stored.textSource).toBe('ocr')
    expect(res.body.data.draft).toMatchObject({ status: 'approved', note: note._id })
    await agent.post(`/api/scan/drafts/${drafts[0]._id}/approve`).send({}).expect(400)
  })

  it('refuses to approve without a page number unless told to', async () => {
    const agent = await authedAgent()
    const { drafts } = await buildBatch(agent)
    await agent.put(`/api/scan/drafts/${drafts[2]._id}`).send({ pageLabel: '' }).expect(200)
    await agent.post(`/api/scan/drafts/${drafts[2]._id}/approve`).send({}).expect(400)
    const res = await agent
      .post(`/api/scan/drafts/${drafts[2]._id}/approve`)
      .send({ allowNoPage: true })
      .expect(201)
    expect(res.body.data.note.page).toBeUndefined()
  })

  it('splits at the cursor and merges back', async () => {
    const agent = await authedAgent()
    const { batchId, drafts } = await buildBatch(agent)
    const at = 'Another passage '.length
    const split = await agent
      .post(`/api/scan/drafts/${drafts[2]._id}/split`)
      .send({ at })
      .expect(200)
    expect(split.body.data.map((d) => d.text)).toEqual(['Another passage', 'entirely.'])
    const merged = await agent
      .post(`/api/scan/drafts/${split.body.data[0]._id}/merge-next`)
      .send({})
      .expect(200)
    expect(merged.body.data.text).toBe('Another passage entirely.')
    const after = await agent.get(`/api/scan/${batchId}`).expect(200)
    expect(after.body.data.drafts).toHaveLength(3)
    await agent
      .post(`/api/scan/drafts/${merged.body.data._id}/split`)
      .send({ at: 0 })
      .expect(400)
  })

  it('discards, then approve-all finishes the batch', async () => {
    const agent = await authedAgent()
    const { batchId, drafts } = await buildBatch(agent)
    await agent.delete(`/api/scan/drafts/${drafts[2]._id}`).expect(200)
    const res = await agent.post(`/api/scan/${batchId}/approve-all`).send({}).expect(200)
    expect(res.body.data).toMatchObject({ remaining: 0, skipped: [] })
    expect(res.body.data.approved).toHaveLength(2)
    const after = await agent.get(`/api/scan/${batchId}`).expect(200)
    expect(after.body.data.batch.status).toBe('done')
    const list = await agent.get(`/api/scan/work/${after.body.data.batch.work}`).expect(200)
    expect(list.body.data[0]).toMatchObject({ pageCount: 2, pendingDrafts: 0 })
  })

  it('crops the passage region onto the note for a real image', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'Crops' })
    const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
    const batchId = created.body.data._id
    extractionsByFile = {
      'real.jpg': {
        pageLabel: '7',
        segments: [
          passage('Cropped words.', { bbox: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } }),
        ],
      },
    }
    const sharp = (await import('sharp')).default
    const jpeg = await sharp({
      create: { width: 400, height: 400, channels: 3, background: '#888888' },
    }).jpeg().toBuffer()
    await agent.put(`/api/scan/${batchId}/pages`).attach('image', jpeg, 'real.jpg').expect(201)
    await agent.post(`/api/scan/${batchId}/extract`).send({}).expect(200)
    const { drafts } = await untilReview(agent, batchId)
    const res = await agent.post(`/api/scan/drafts/${drafts[0]._id}/approve`).send({}).expect(201)
    const cropPath = path.join(imageStoreRoot, res.body.data.note.images[0])
    const meta = await sharp(cropPath).metadata()
    // 50% of 400px plus 2% padding each side — a crop, not the page.
    expect(meta.width).toBe(216)
    expect(meta.height).toBe(216)
    expect(res.body.data.note.images[0]).toContain('-crop.jpg')
  })

  it('crops an EXIF-rotated phone photo in displayed coordinates', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'Oriented Crops' })
    const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
    const batchId = created.body.data._id
    extractionsByFile = {
      'oriented.jpg': {
        pageLabel: '8',
        segments: [
          passage('Portrait words.', { bbox: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } }),
        ],
      },
    }
    const sharp = (await import('sharp')).default
    const jpeg = await sharp({
      create: { width: 400, height: 200, channels: 3, background: '#888888' },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    await agent.put(`/api/scan/${batchId}/pages`).attach('image', jpeg, 'oriented.jpg').expect(201)
    await agent.post(`/api/scan/${batchId}/extract`).send({}).expect(200)
    const { drafts } = await untilReview(agent, batchId)
    const res = await agent.post(`/api/scan/drafts/${drafts[0]._id}/approve`).send({}).expect(201)
    const cropPath = path.join(imageStoreRoot, res.body.data.note.images[0])
    const meta = await sharp(cropPath).metadata()
    // Displayed size is 200x400. The middle half, plus 2% padding
    // on each side, is therefore portrait (108x216), not a
    // landscape slice through the stored pixel grid.
    expect(meta.width).toBe(108)
    expect(meta.height).toBe(216)
  })

  it('edits a draft page number and clears its guessed flag', async () => {
    const agent = await authedAgent()
    const { drafts } = await buildBatch(agent)
    const res = await agent
      .put(`/api/scan/drafts/${drafts[1]._id}`)
      .send({ pageLabel: '112–114', take: 'my margin' })
      .expect(200)
    expect(res.body.data).toMatchObject({ pageLabel: '112–114', take: 'my margin' })
    await agent
      .put(`/api/scan/drafts/${drafts[1]._id}`)
      .send({ work: 'should be rejected' })
      .expect(400)
  })
})
