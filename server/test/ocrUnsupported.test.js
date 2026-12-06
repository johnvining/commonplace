import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { authedAgent, createNote } from './setup.js'
import {
  UnsupportedImageError,
  sniffImageType,
} from '../src/utils/imageSniff.js'

// Files named *.html-as-image* are unreadable; everything else reads
// as "text of <file>", like autoOcr.test.js.
const fileOf = (location) => path.basename(location).replace(/^[0-9a-f]{24}-/, '')
vi.mock('../src/utils/suggestions.js', async (orig) => {
  const actual = await orig()
  const { UnsupportedImageError: Err } = await import('../src/utils/imageSniff.js')
  return {
    ...actual,
    getOpenAiOCR: vi.fn(async (location) => {
      if (fileOf(location).includes('html-as-image')) throw new Err(fileOf(location))
      return `text of ${fileOf(location)}`
    }),
  }
})
vi.mock('../src/utils/embeddings.js', async (orig) => {
  const actual = await orig()
  return { ...actual, embedNoteIfStale: vi.fn().mockResolvedValue(null) }
})
vi.mock('../src/utils/embeddingRefresh.js', async (orig) => {
  const actual = await orig()
  return { ...actual, saveEmbedding: vi.fn().mockResolvedValue(null) }
})

let imageStoreRoot
let config
beforeAll(async () => {
  imageStoreRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cpunsp-'))
  config = (await import('../src/config/index.js')).default
  config.imageStorePath = imageStoreRoot
  config.secrets.openaikey = 'test-key'
})
afterAll(async () => {
  if (imageStoreRoot) await fs.promises.rm(imageStoreRoot, { recursive: true, force: true })
})

describe('sniffImageType (#405)', () => {
  it('recognizes supported formats by magic bytes', () => {
    expect(sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('png')
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg')
    expect(sniffImageType(Buffer.from('GIF89a'))).toBe('gif')
    expect(sniffImageType(Buffer.from('RIFFxxxxWEBP'))).toBe('webp')
  })

  it('rejects HTML and other non-image bytes whatever the filename', () => {
    expect(sniffImageType(Buffer.from('<!DOCTYPE html><html>preview</html>'))).toBeNull()
    expect(sniffImageType(Buffer.from(''))).toBeNull()
    expect(sniffImageType(Buffer.from([0x89, 0x50]))).toBeNull()
  })
})

describe('real getOpenAiOCR refuses non-image bytes before any API call', () => {
  it('throws UnsupportedImageError for an HTML file named .png', async () => {
    const { getOpenAiOCR } = await vi.importActual('../src/utils/suggestions.js')
    const file = path.join(imageStoreRoot, 'preview.png')
    await fs.promises.writeFile(file, '<!DOCTYPE html><title>Dropbox</title>')
    await expect(getOpenAiOCR(file)).rejects.toBeInstanceOf(UnsupportedImageError)
  })
})

const upload = (agent, id, name) =>
  agent.put(`/api/note/${id}/image`).attach('image', Buffer.from('img'), name).expect(200)
const getNote = async (agent, id) => (await agent.get(`/api/note/${id}`).expect(200)).body.data[0]

describe('auto OCR with an unreadable image (#405)', () => {
  it('still fills text from the readable images on the note', async () => {
    const agent = await authedAgent()
    const note = await createNote(agent, { title: 'mixed' })
    await upload(agent, note._id, 'good.jpg')
    await upload(agent, note._id, 'bad-html-as-image.png')
    expect((await getNote(agent, note._id)).text).toBe('text of good.jpg')
  })

  it('fails clearly when every image is unreadable', async () => {
    const { autoOcrNote } = await import('../src/utils/autoOcr.js')
    const agent = await authedAgent()
    const note = await createNote(agent, { title: 'all bad' })
    // Upload first (auto-OCR failure is only logged there), then call
    // the shared path directly to see the reason.
    await upload(agent, note._id, 'only-html-as-image.png')
    await expect(autoOcrNote(note._id)).rejects.toBeInstanceOf(UnsupportedImageError)
  })
})

describe('ocr backlog (#405)', () => {
  it('skips unsupported notes with a reason instead of failing the run', async () => {
    const { runOcrBacklog } = await import('../src/utils/ocrBacklog.js')
    const agent = await authedAgent()
    const bad = await createNote(agent, { title: 'bad' })
    await upload(agent, bad._id, 'backlog-html-as-image.png')
    const good = await createNote(agent, { title: 'good' })
    await upload(agent, good._id, 'backlog-good.jpg')
    // Upload already filled the good note; clear it back to blank OCR
    // state so the backlog has both notes to process.
    const Note = (await import('../src/resources/note/note.model.js')).default
    await Note.updateOne({ _id: good._id }, { $set: { text: '', ocrText: '', textSource: 'blank' } })

    const lines = []
    const result = await runOcrBacklog({ dryRun: false, log: (l) => lines.push(l) })
    expect(result).toMatchObject({ filled: 1, failed: 0, skippedUnsupported: 1 })
    expect(lines.join('\n')).toMatch(/skipped \(Unsupported image/)
    expect(lines.join('\n')).toMatch(/Done: 1 filled, 0 failed, 1 skipped/)
  })
})
