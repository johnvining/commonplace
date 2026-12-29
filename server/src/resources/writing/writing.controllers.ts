import type { Request, Response } from 'express'
import WritingPiece, { WritingConfig } from './writing.model.js'
import Note from '../note/note.model.js'
import { generateEmbedding, cosineSimilarity } from '../../utils/embeddings.js'
import { getEmbeddingCache } from '../../utils/embeddingCache.js'
import { nickKeysFor } from '../nick/nickLifecycle.js'
import config from '../../config'
import fs from 'fs'
import mongoose from 'mongoose'
import { sdrDisplayJpeg } from '../../utils/imageDisplay.js'

export const WRITING_STATUSES = ['idea', 'drafting', 'revising', 'done', 'published']
const KINDS = new Set(['draft', 'version', 'scrap'])

// Validate/normalize one piece from a request. Null when unusable.
// One editable draft: extra drafts become frozen versions.
export function parsePiece(input: any) {
  if (!input || typeof input !== 'object') return null
  const id = typeof input.id === 'string' ? input.id.slice(0, 100) : ''
  if (!id) return null
  const filesIn = Array.isArray(input.files) ? input.files.slice(0, 500) : []
  let seenDraft = false
  const files = []
  for (const f of filesIn) {
    if (!f || typeof f.id !== 'string' || !KINDS.has(f.kind)) continue
    let kind = f.kind
    if (kind === 'draft') {
      if (seenDraft) kind = 'version'
      seenDraft = true
    }
    const created = new Date(f.createdAt)
    files.push({
      id: f.id.slice(0, 100),
      kind,
      name: typeof f.name === 'string' ? f.name.slice(0, 300) : 'Untitled',
      text: typeof f.text === 'string' ? f.text : '',
      createdAt: isNaN(created.getTime()) ? new Date() : created,
    })
  }
  if (!files.length) return null
  const updated = new Date(input.updatedAt)
  return {
    clientId: id,
    title: typeof input.title === 'string' && input.title ? input.title.slice(0, 500) : 'Untitled piece',
    status: WRITING_STATUSES.includes(input.status) ? input.status : 'drafting',
    pileName: typeof input.pileName === 'string' ? input.pileName.slice(0, 500) : undefined,
    draftVersion: Number.isFinite(input.draftVersion) ? Math.max(1, Math.floor(input.draftVersion)) : 1,
    files,
    updatedAt: isNaN(updated.getTime()) ? new Date() : updated,
  }
}

const toPiece = (p: any) => ({
  id: p.clientId,
  title: p.title,
  status: p.status || 'drafting',
  pileName: p.pileName,
  draftVersion: p.draftVersion || 1,
  files: (p.files || []).map((f: any) => ({
    id: f.id,
    kind: f.kind,
    name: f.name,
    text: f.text || '',
    createdAt: new Date(f.createdAt).toISOString(),
  })),
  updatedAt: new Date(p.updatedAt).toISOString(),
})

export const reqListPieces = async () => {
  const pieces = await WritingPiece.find({}).sort({ updatedAt: -1, clientId: 1 }).lean().exec()
  return pieces.map(toPiece)
}

// GET /writing/summary — piece picker list, no file text.
export const reqListPieceSummaries = async () => {
  const pieces = await WritingPiece.find({})
    .select('clientId title status updatedAt')
    .sort({ updatedAt: -1, clientId: 1 })
    .lean()
    .exec()
  return pieces.map((p: any) => ({
    id: p.clientId,
    title: p.title,
    status: p.status || 'drafting',
    updatedAt: new Date(p.updatedAt).toISOString(),
  }))
}

// Append routed text to the current draft or the first scrap page
// (creating a scrap page when the piece has none). Paragraph break
// before the new text unless the file is empty or already ends
// with a blank line. Returns the file touched, or null for a bad
// kind / empty text.
export function appendToPieceFiles(files: any[], kind: string, text: string) {
  const body = typeof text === 'string' ? text.trim() : ''
  if (!body || (kind !== 'draft' && kind !== 'scrap')) return null
  const existing = files.find((f) => f.kind === kind)
  if (!existing && kind !== 'scrap') return null
  const cur = existing?.text || ''
  const appended = !cur.trim()
    ? body + '\n'
    : cur.replace(/\n*$/, '\n\n') + body + '\n'
  if (existing) {
    existing.text = appended
    return existing
  }
  // Text set before push: mutating a plain object after pushing it
  // into a Mongoose array does not reach the stored subdocument.
  const file = {
    id: 'scrap-' + Date.now().toString(36),
    kind: 'scrap',
    name: 'Scrap',
    text: appended,
    createdAt: new Date(),
  }
  files.push(file)
  return file
}

// POST /writing/:id/append { kind: 'draft'|'scrap', text } — land
// routed text (Loose Ends) in the piece server-side, so the append
// never races a whole-piece autosave from the editor.
export const reqAppendToPiece = async (req: Request, res: Response) => {
  const kind = req.body?.kind
  const text = typeof req.body?.text === 'string' ? req.body.text : ''
  if (kind !== 'draft' && kind !== 'scrap')
    return res.status(400).json({ message: 'kind must be draft or scrap' })
  if (!text.trim()) return res.status(400).json({ message: 'text required' })
  const piece = await WritingPiece.findOne({ clientId: req.params.id }).exec()
  if (!piece) return res.status(404).json({ message: 'No such piece' })
  const file = appendToPieceFiles(piece.files as any[], kind, text)
  if (!file) return res.status(400).json({ message: 'Piece has no ' + kind })
  piece.updatedAt = new Date()
  piece.markModified('files')
  await piece.save()
  return { id: piece.clientId, title: piece.title, kind, fileName: file.name }
}

// PUT /writing/:id — autosave upsert. A stale save (older
// updatedAt than stored) never overwrites newer work.
export const reqSavePiece = async (req: Request, res: Response) => {
  const piece = parsePiece({ ...req.body, id: req.params.id })
  if (!piece) return res.status(400).json({ message: 'Need a piece with files' })
  const existing = await WritingPiece.findOne({ clientId: piece.clientId }).lean().exec()
  if (existing && new Date(existing.updatedAt) > piece.updatedAt) return toPiece(existing)
  const saved = await WritingPiece.findOneAndUpdate(
    { clientId: piece.clientId },
    { $set: piece, $setOnInsert: { createdAt: piece.updatedAt } },
    { upsert: true, new: true }
  ).lean().exec()
  return toPiece(saved)
}

// POST /writing/import { pieces } — migrate browser-local pieces.
// Existing server pieces win unless the imported copy is newer.
export const reqImportPieces = async (req: Request) => {
  const items = Array.isArray(req.body?.pieces) ? req.body.pieces.slice(0, 200) : []
  for (const item of items) {
    const piece = parsePiece(item)
    if (!piece) continue
    const existing = await WritingPiece.findOne({ clientId: piece.clientId }).lean().exec()
    if (existing && new Date(existing.updatedAt) >= piece.updatedAt) continue
    await WritingPiece.updateOne(
      { clientId: piece.clientId },
      { $set: piece, $setOnInsert: { createdAt: piece.updatedAt } },
      { upsert: true }
    ).exec()
  }
  return reqListPieces()
}

// Disliked phrases: subtly highlighted in the editor. Seeded
// on first read; after that the stored list is truth, even
// when the writer empties it.
export const DEFAULT_DISLIKED_PHRASES = ['quite', 'quiet', 'quietly', 'seems', 'on the one hand', 'hone', 'pivot', 'proactive', 'icon', 'iconic', 'issues', 'awesome', 'aura', 'arguably', 'reach out', 'went viral', 'take it to the next level', 'the fact that']

export function parseDislikedPhrases(input: any): string[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const phrase = item.trim().replace(/\s+/g, ' ').slice(0, 100)
    if (!phrase || seen.has(phrase.toLowerCase())) continue
    seen.add(phrase.toLowerCase())
    out.push(phrase)
    if (out.length >= 200) break
  }
  return out
}

export const reqGetConfig = async () => {
  const config = await WritingConfig.findOneAndUpdate(
    { key: 'writing' },
    {
      $setOnInsert: {
        dislikedPhrases: DEFAULT_DISLIKED_PHRASES,
        updatedAt: new Date(),
      },
    },
    { upsert: true, new: true }
  ).lean().exec()
  return { dislikedPhrases: parseDislikedPhrases(config.dislikedPhrases) }
}

export const reqSaveConfig = async (req: Request, res: Response) => {
  if (!Array.isArray(req.body?.dislikedPhrases))
    return res.status(400).json({ message: 'Need dislikedPhrases list' })
  const config = await WritingConfig.findOneAndUpdate(
    { key: 'writing' },
    {
      $set: {
        dislikedPhrases: parseDislikedPhrases(req.body.dislikedPhrases),
        updatedAt: new Date(),
      },
    },
    { upsert: true, new: true }
  ).lean().exec()
  return { dislikedPhrases: parseDislikedPhrases(config.dislikedPhrases) }
}


// Related ideas for a selected sentence: embed the selection with
// the same model/dimensions as note embeddings, rank every note's
// stored embedding by cosine, and surface the ideas carried by
// the closest notes. Notes are the embedded unit; ideas have no
// embedding of their own, so an idea's score is the sum of its
// notes' similarities in the result set.
export function rankRelated(
  cache: Map<string, number[]>,
  queryEmbedding: number[],
  limit: number
): { id: string; score: number }[] {
  const scored: { id: string; score: number }[] = []
  for (const [id, embedding] of cache) {
    if (embedding.length !== queryEmbedding.length) continue
    const score = cosineSimilarity(queryEmbedding, embedding)
    if (Number.isFinite(score) && score > 0.15) scored.push({ id, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit)
}

export function aggregateRelatedIdeas(
  notes: { score: number; ideas?: { id: string; name: string }[] }[]
): { id: string; name: string; count: number; score: number }[] {
  const byId = new Map<string, { id: string; name: string; count: number; score: number }>()
  for (const note of notes) {
    for (const idea of note.ideas || []) {
      const cur = byId.get(idea.id) || { id: idea.id, name: idea.name, count: 0, score: 0 }
      cur.count += 1
      cur.score += note.score
      byId.set(idea.id, cur)
    }
  }
  return [...byId.values()].sort((a, b) => b.score - a.score).slice(0, 12)
}

const excerpt = (text: unknown, max = 280) => {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t
}

// POST /writing/related { text } — selection in, closest notes
// and their ideas out. Embedding failure is an error the client
// shows, never a silent empty list.
export const reqRelated = async (req: Request, res: Response) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 4000) : ''
  if (text.length < 3) return res.status(400).json({ message: 'Select a sentence first' })
  const requested = Number(req.body?.limit)
  const limit = Number.isFinite(requested) && requested > 0 ? Math.min(Math.floor(requested), 30) : 12
  let queryEmbedding: number[]
  try {
    queryEmbedding = await generateEmbedding(text, { timeout: 8000, maxRetries: 1 })
  } catch (err: any) {
    return res.status(502).json({ message: 'Embedding search unavailable: ' + (err?.message || err) })
  }
  const cache = await getEmbeddingCache()
  const ranking = rankRelated(cache, queryEmbedding, limit * 2)
  const found = (await Note.find({ _id: { $in: ranking.map((r) => r.id) } })
    .select('-embedding -ocrText')
    .populate('authors')
    .populate('ideas')
    .populate({ path: 'work', populate: { path: 'authors' } })
    .lean()
    .exec()) as any[]
  const byId = new Map(found.map((n) => [String(n._id), n]))
  const notes = ranking
    .filter((r) => byId.has(r.id))
    .slice(0, limit)
    .map((r) => {
      const n = byId.get(r.id)
      return {
        id: r.id,
        score: r.score,
        title: n.title || '',
        text: excerpt(n.text),
        take: excerpt(n.take, 200),
        authors: (n.authors?.length ? n.authors : n.work?.authors || [])
          .map((a: any) => a?.name).filter(Boolean),
        work: n.work?.name || '',
        ideas: (n.ideas || [])
          .filter((i: any) => i?.name)
          .map((i: any) => ({ id: String(i._id), name: i.name })),
      }
    })
  const ideas = aggregateRelatedIdeas(notes)
  const [noteNicks, ideaNicks] = await Promise.all([
    nickKeysFor('note', notes.map((n) => n.id)),
    nickKeysFor('idea', ideas.map((i) => i.id)),
  ])
  return {
    query: text,
    notes: notes.map((n) => ({ ...n, nick: noteNicks.get(n.id) || null })),
    ideas: ideas.map((i) => ({ ...i, nick: ideaNicks.get(i.id) || null })),
  }
}


// Images in a draft/scrap: uploaded once, stored beside note
// images under writing/, referenced from markdown as
// ![alt](/api/writing/image/<file>). Same 20 MB global upload cap
// and HDR->SDR display rendition as note images.
const WRITING_IMAGE_EXT = new Set(['png','jpg','jpeg','gif','webp','avif','heic','heif','svg'])
export const reqUploadWritingImage = async (req: Request, res: Response) => {
  const field = (req as any).files?.image
  const image = Array.isArray(field) ? field[0] : field
  if (!image) return res.status(400).json({ message: 'No image file' })
  const ext = String(image.name || '').split('.').pop()?.toLowerCase() || ''
  if (!WRITING_IMAGE_EXT.has(ext) || !String(image.mimetype || '').startsWith('image/'))
    return res.status(400).json({ message: 'That file is not an image' })
  const safeName = String(image.name).replace(/[^a-zA-Z0-9._-]/g, '_')
  const filename = new mongoose.Types.ObjectId().toHexString() + '-' + safeName
  const dir = config.imageStorePath + '/writing'
  await fs.promises.mkdir(dir, { recursive: true })
  await image.mv(dir + '/' + filename)
  return res.json({ data: { url: '/api/writing/image/' + filename, filename } })
}
export const reqGetWritingImage = async (req: Request, res: Response) => {
  const filename = String(req.params.filename || '')
  if (!/^[a-zA-Z0-9._-]+$/.test(filename) || filename.includes('..'))
    return res.status(400).json({ message: 'Bad image name' })
  const imagePath = config.imageStorePath + '/writing/' + filename
  res.set('Cache-Control', 'private, max-age=3600')
  const displayJpeg = await sdrDisplayJpeg(imagePath, { onlyIfHdr: true }).catch(() => null)
  if (displayJpeg) return res.type('jpg').send(displayJpeg)
  return res.sendFile(imagePath, (err) => {
    if (err && !res.headersSent) res.status(404).json({ message: 'Image not found' })
  })
}
