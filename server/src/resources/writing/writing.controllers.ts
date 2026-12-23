import type { Request, Response } from 'express'
import WritingPiece, { WritingConfig } from './writing.model.js'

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
  const pieces = await WritingPiece.find({}).sort({ updatedAt: -1 }).lean().exec()
  return pieces.map(toPiece)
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
