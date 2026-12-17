import { createReadStream } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { isValidObjectId, Types } from 'mongoose'
import type { Request, Response } from 'express'
import type { UploadedFile } from 'express-fileupload'
import PdfFile, { type PdfFileDoc } from './pdf.model.js'
import Work from '../work/work.model.js'
import Note from '../note/note.model.js'
import config from '../../config/index.js'
import { httpError } from '../article/article.controllers.js'
import { findOrCreateIdea } from '../idea/idea.controllers.js'
import { findOrCreatePile } from '../pile/pile.controllers.js'
import { deleteEntity } from '../../utils/deleteEntity.js'
import { pickAllowed } from '../../utils/pickAllowed.js'
import { importPdfHighlights } from './pdfImportHighlights.js'
import {
  matchWorkHighlights,
  matchWorkHighlightsInBackground,
} from './pdfMatchHighlights.js'
import PdfChunk from './pdfChunk.model.js'
import {
  indexAllPdfText,
  indexPdfText,
  indexPdfTextInBackground,
} from './pdfTextIndex.js'
import { removePdfChunksFromCache } from '../../utils/pdfChunkCache.js'
import {
  PDF_MAX_BYTES,
  countPdfPages,
  hasPdfMagic,
  isSameHighlight,
  parseByteRange,
  pdfPathForHash,
  sha256OfFile,
  shouldApplyReadingPosition,
  strokeBoundsRect,
  validateHighlightInput,
  validateReadingPositionInput,
  validateStrokes,
} from '../../utils/pdfStorage.js'

// PDFs attached to Works (see pdf.model.ts). Bytes on disk under
// config.pdfStorePath, content-addressed; highlights in Mongo as
// Note anchors, drawn by clients as an overlay. Auth is the global
// reqAuthenticate, like every other /api router.

function currentUserId(res: Response): Types.ObjectId | undefined {
  const user = (res.locals as any)?.session?.user
  const id = user?._id ?? user?.id
  return id && isValidObjectId(id) ? new Types.ObjectId(String(id)) : undefined
}

type LeanPdf = PdfFileDoc & { _id: Types.ObjectId }

function serialize(pdf: LeanPdf, { highlights = false } = {}) {
  const { highlights: anchors, ...rest } = pdf
  return {
    ...rest,
    highlightCount: anchors?.length ?? 0,
    ...(highlights ? { highlights: anchors } : {}),
  }
}

async function getPdfOr404(id: string): Promise<LeanPdf> {
  if (!isValidObjectId(id)) throw httpError(404, 'PDF not found')
  const pdf = await PdfFile.findById(id).lean()
  if (!pdf) throw httpError(404, 'PDF not found')
  return pdf as LeanPdf
}

function uploadedPdf(req: Request): UploadedFile | null {
  const field = req.files?.pdf ?? req.files?.file
  const file = Array.isArray(field) ? field[0] : field
  return file ?? null
}

// POST /pdf — multipart: pdf=<file>, workId=<work id>.
// Same bytes again (same user) returns the existing record with
// existed:true and links the Work if it was not linked yet.
export const reqUploadPdf = async (req: Request, res: Response) => {
  const file = uploadedPdf(req)
  if (!file) throw httpError(400, 'No PDF file uploaded (field: pdf)')
  const workId = typeof req.body?.workId === 'string' ? req.body.workId : ''
  if (!isValidObjectId(workId)) throw httpError(400, 'workId is required')
  const work = await Work.findById(workId).select('_id').lean()
  if (!work) throw httpError(404, 'Work not found')
  if (file.size <= 0) throw httpError(400, 'PDF file is empty')
  if (file.size > PDF_MAX_BYTES) {
    throw httpError(413, `PDF is larger than ${PDF_MAX_BYTES / (1024 * 1024)} MB`)
  }
  if (!file.tempFilePath) throw httpError(500, 'Upload was not stored to disk')

  const tempPath = file.tempFilePath
  try {
    const head = Buffer.alloc(8)
    const handle = await fs.open(tempPath, 'r')
    try {
      await handle.read(head, 0, head.length, 0)
    } finally {
      await handle.close()
    }
    if (!hasPdfMagic(head)) throw httpError(400, 'File is not a PDF')

    const sha256 = await sha256OfFile(tempPath)
    const user = currentUserId(res)
    const filename = path.basename(file.name || 'document.pdf').slice(0, 255)

    const existing = await PdfFile.findOne({ sha256, user }).lean()
    if (existing) {
      const linked = (existing.works ?? []).some((w) => String(w) === workId)
      if (!linked) {
        await PdfFile.updateOne(
          { _id: existing._id },
          { $addToSet: { works: new Types.ObjectId(workId) } }
        )
        existing.works = [...(existing.works ?? []), new Types.ObjectId(workId)]
      }
      matchWorkHighlightsInBackground(workId)
      indexPdfTextInBackground(String(existing._id))
      res.status(200).json({
        data: { pdf: serialize(existing as LeanPdf), existed: true },
      })
      return
    }

    // Move bytes into the content-addressed store. If a record for
    // another user already stored these bytes, the file is there and
    // the temp copy is simply dropped.
    const dest = pdfPathForHash(config.pdfStorePath, sha256)
    await fs.mkdir(path.dirname(dest), { recursive: true })
    const alreadyStored = await fs
      .access(dest)
      .then(() => true)
      .catch(() => false)
    if (!alreadyStored) {
      try {
        await fs.rename(tempPath, dest)
      } catch {
        // Cross-device temp dir: copy, then the finally-block unlink
        // removes the temp file.
        await fs.copyFile(tempPath, dest)
      }
    }

    // Cheap page count only for modest files; the viewer reports the
    // true count on open for the rest (PUT /pdf/:id {pageCount}).
    let pageCount: number | null = null
    if (file.size <= 32 * 1024 * 1024) {
      pageCount = countPdfPages(await fs.readFile(dest))
    }

    try {
      const created = await PdfFile.create({
        sha256,
        filename,
        size: file.size,
        pageCount,
        works: [new Types.ObjectId(workId)],
        user,
        highlights: [],
      })
      matchWorkHighlightsInBackground(workId)
      indexPdfTextInBackground(String(created._id))
      return { pdf: serialize(created.toObject() as LeanPdf), existed: false }
    } catch (e: any) {
      // Lost a race with a concurrent upload of the same bytes: the
      // unique {sha256,user} index fired. Return the winner.
      if (e?.code === 11000) {
        const winner = await PdfFile.findOne({ sha256, user }).lean()
        if (winner) {
          await PdfFile.updateOne(
            { _id: winner._id },
            { $addToSet: { works: new Types.ObjectId(workId) } }
          )
          matchWorkHighlightsInBackground(workId)
          indexPdfTextInBackground(String(winner._id))
          res.status(200).json({
            data: { pdf: serialize(winner as LeanPdf), existed: true },
          })
          return
        }
      }
      throw e
    }
  } finally {
    await fs.unlink(tempPath).catch(() => {})
  }
}

// GET /pdf/by-work/:workId — PDFs attached to a Work, newest first.
export const reqListPdfsForWork = async (req: Request) => {
  if (!isValidObjectId(req.params.workId)) return []
  const pdfs = await PdfFile.find({ works: req.params.workId })
    .sort({ createdAt: -1 })
    .lean()
  return pdfs.map((pdf) => serialize(pdf as LeanPdf))
}

// GET /pdf/:id — metadata, with linked Work names for the viewer.
export const reqGetPdf = async (req: Request) => {
  const pdf = await getPdfOr404(req.params.id)
  const works = await Work.find({ _id: { $in: pdf.works ?? [] } })
    .select('name')
    .lean()
  return { ...serialize(pdf), workRecords: works }
}

// PUT /pdf/:id {pageCount} — the viewer reports the true page count
// after opening (upload-time counting is best-effort).
export const reqUpdatePdf = async (req: Request) => {
  const pdf = await getPdfOr404(req.params.id)
  const body = pickAllowed(req.body, ['pageCount'])
  const pageCount = body.pageCount
  if (
    typeof pageCount !== 'number' ||
    !Number.isInteger(pageCount) ||
    pageCount < 1 ||
    pageCount > 100000
  ) {
    throw httpError(400, 'pageCount must be a positive integer')
  }
  await PdfFile.updateOne({ _id: pdf._id }, { $set: { pageCount } })
  return { ...serialize(pdf), pageCount }
}

// GET /pdf/:id/position — where reading stopped, for resume on
// any device. Also carried on the PDF record itself (GET /pdf/:id),
// so a client that already fetched the record need not call this.
export const reqGetPdfPosition = async (req: Request) => {
  const pdf = await getPdfOr404(req.params.id)
  return { position: pdf.readingPosition ?? null }
}

// PUT /pdf/:id/position {page, updatedAt?} — report where reading
// stopped. updatedAt is the client's stamp (epoch ms or ISO;
// omitted = server now, 0 = age unknown). Latest stamp wins: a
// stale write is refused and the winning position returned with
// applied:false, so the caller can adopt it on next open instead
// of yanking a reader mid-session. The conditional update keeps
// two devices racing from letting the older stamp land last.
export const reqUpdatePdfPosition = async (req: Request) => {
  const pdf = await getPdfOr404(req.params.id)
  const input = validateReadingPositionInput(req.body, {
    pageCount: pdf.pageCount,
  })
  if (typeof input === 'string') throw httpError(400, input)
  if (!shouldApplyReadingPosition(pdf.readingPosition, input)) {
    return { position: pdf.readingPosition ?? null, applied: false }
  }
  const result = await PdfFile.updateOne(
    {
      _id: pdf._id,
      $or: [
        { readingPosition: null },
        { readingPosition: { $exists: false } },
        { 'readingPosition.updatedAt': { $lte: input.updatedAt } },
      ],
    },
    { $set: { readingPosition: input } }
  )
  if (result.matchedCount === 0) {
    const winner = await getPdfOr404(req.params.id)
    return { position: winner.readingPosition ?? null, applied: false }
  }
  return { position: input, applied: true }
}

// GET /pdf/:id/file — the bytes, with Range + ETag. PDF.js fetches
// page ranges as needed; the ETag is the content hash, so a cached
// copy is valid forever.
export const reqGetPdfFile = async (req: Request, res: Response) => {
  const pdf = await getPdfOr404(req.params.id)
  const filePath = pdfPathForHash(config.pdfStorePath, pdf.sha256)
  let size: number
  try {
    size = (await fs.stat(filePath)).size
  } catch {
    throw httpError(404, 'PDF file is missing from storage')
  }
  const etag = `"${pdf.sha256}"`
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('ETag', etag)
  // no-transform keeps the compression middleware off the bytes,
  // which would otherwise break Range offsets.
  res.setHeader('Cache-Control', 'private, no-transform')
  const safeName = pdf.filename.replace(/["\r\n]/g, '_')
  res.setHeader('Content-Disposition', `inline; filename="${safeName}"`)

  if (req.headers['if-none-match'] === etag && !req.headers.range) {
    res.status(304).end()
    return
  }

  const range = parseByteRange(req.headers.range, size)
  if (range === 'invalid') {
    res.setHeader('Content-Range', `bytes */${size}`)
    res.status(416).json({ message: 'Range not satisfiable' })
    return
  }
  if (range) {
    res.status(206)
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
    res.setHeader('Content-Length', String(range.end - range.start + 1))
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    res.flushHeaders()
    createReadStream(filePath, range).pipe(res)
    return
  }
  res.status(200)
  res.setHeader('Content-Length', String(size))
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  res.flushHeaders()
  createReadStream(filePath).pipe(res)
}

// DELETE /pdf/:id — removes the record and its highlight anchors.
// Notes the highlights created are kept (they are Notes first; only
// the geometry goes). Bytes are unlinked only when no other record
// references the same hash.
export const reqDeletePdf = async (req: Request) => {
  const pdf = await getPdfOr404(req.params.id)
  await PdfFile.deleteOne({ _id: pdf._id })
  // The search index is derived from the file; it goes with it.
  await PdfChunk.deleteMany({ pdf: pdf._id })
  removePdfChunksFromCache(String(pdf._id))
  const stillReferenced = await PdfFile.exists({ sha256: pdf.sha256 })
  let fileDeleted = false
  if (!stillReferenced) {
    fileDeleted = await fs
      .unlink(pdfPathForHash(config.pdfStorePath, pdf.sha256))
      .then(() => true)
      .catch(() => false)
  }
  return { deleted: true, id: pdf._id, fileDeleted }
}

// --- Highlights --------------------------------------------------------

function idArray(value: unknown, field: string): string[] {
  if (value == null) return []
  if (!Array.isArray(value) || value.some((v) => !isValidObjectId(v))) {
    throw httpError(400, `${field} must be an array of ids`)
  }
  return value.map(String)
}

function stringArray(value: unknown, field: string): string[] {
  if (value == null) return []
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw httpError(400, `${field} must be an array of strings`)
  }
  return value
}

// GET /pdf/:id/highlights — anchors in page order, with the Note's
// take/ideas/piles so the reader bar can edit in place. Anchors
// whose Note was deleted elsewhere are filtered out (not deleted:
// cleanup stays a deliberate act).
export const reqListPdfHighlights = async (req: Request) => {
  const pdf = await getPdfOr404(req.params.id)
  const anchors = [...(pdf.highlights ?? [])].sort(
    (a, b) => a.page - b.page || (a.piece ?? 0) - (b.piece ?? 0) || String(a._id).localeCompare(String(b._id))
  )
  if (anchors.length === 0) return []
  const notes = await Note.find({ _id: { $in: anchors.map((a) => a.note) } })
    .select('take ideas piles')
    .populate('ideas', 'name')
    .populate('piles', 'name')
    .lean()
  const byId = new Map(notes.map((n) => [String(n._id), n]))
  return anchors
    .filter((anchor) => byId.has(String(anchor.note)))
    .map((anchor) => {
      const note: any = byId.get(String(anchor.note))
      return {
        ...anchor,
        note: anchor.note,
        take: note?.take ?? '',
        ideas: note?.ideas ?? [],
        piles: note?.piles ?? [],
      }
    })
}

// POST /pdf/:id/highlight {page, rects, quote, color?, kind?, strokes?,
// workId?,
// noteId?, take?, ideaIds?, newIdeaNames?, pileIds?, newPileNames?}
// Creates the Note (quote as text, filed under the Work, page kept
// in Note.page) and the anchor, like read-later highlight creation.
// Selecting the same passage again returns the existing highlight.
// With noteId (the OCR flow: Note created first, image attached and
// read by auto-OCR on upload), the anchor attaches to that Note
// instead of creating a second one. The Note must belong to a Work
// this PDF is linked to.
export const reqCreatePdfHighlight = async (req: Request, res: Response) => {
  const pdf = await getPdfOr404(req.params.id)
  const input = validateHighlightInput(req.body)
  if (typeof input === 'string') throw httpError(400, input)

  const existing =
    input.kind === 'ocr' || input.kind === 'ink' || req.body?.noteId
      ? undefined
      : (pdf.highlights ?? []).find((h) => isSameHighlight(h, input))
  if (existing) {
    res.status(200).json({ data: { highlight: existing, existed: true } })
    return
  }

  const body = pickAllowed(req.body, [
    'page', 'rects', 'quote', 'color', 'kind', 'strokes', 'noteId', 'piece',
    'workId', 'take', 'ideaIds', 'newIdeaNames', 'pileIds', 'newPileNames',
  ])
  const linkedWorkIds = (pdf.works ?? []).map(String)
  const workId =
    typeof body.workId === 'string' && linkedWorkIds.includes(body.workId)
      ? body.workId
      : linkedWorkIds[0]
  if (!workId) throw httpError(400, 'PDF is not attached to a Work')

  const ideaIds = new Set(idArray(body.ideaIds, 'ideaIds'))
  for (const name of stringArray(body.newIdeaNames, 'newIdeaNames')) {
    const idea = await findOrCreateIdea(name.trim())
    if (idea) ideaIds.add(String(idea._id))
  }
  const pileIds = new Set(idArray(body.pileIds, 'pileIds'))
  for (const name of stringArray(body.newPileNames, 'newPileNames')) {
    const pile = await findOrCreatePile(name.trim())
    if (pile) pileIds.add(String(pile._id))
  }

  let note
  if (typeof body.noteId === 'string' && body.noteId) {
    if (!Types.ObjectId.isValid(body.noteId)) {
      throw httpError(400, 'noteId is not a valid id')
    }
    note = await Note.findById(body.noteId)
    if (!note) throw httpError(404, 'Note not found')
    if (!linkedWorkIds.includes(String(note.work))) {
      throw httpError(400, 'Note does not belong to a Work this PDF is attached to')
    }
    const work = await Work.findById(note.work).select('authors year').lean()
    if (!note.page) note.page = String(input.page)
    if (!note.authors?.length && work?.authors?.length) note.authors = work.authors
    if (!note.year && work?.year) note.year = work.year
    await note.save()
  } else {
    const work = await Work.findById(workId).select('authors year').lean()
    note = await Note.create({
      text: input.quote,
      work: new Types.ObjectId(workId),
      authors: work?.authors ?? [],
      year: work?.year,
      page: String(input.page),
      take:
        typeof body.take === 'string' && body.take.trim()
          ? body.take.trim()
          : undefined,
      ideas: [...ideaIds],
      piles: [...pileIds],
    })
  }
  const highlight = {
    _id: new Types.ObjectId(),
    note: note._id,
    work: new Types.ObjectId(workId),
    page: input.page,
    rects: input.rects,
    quote: input.quote,
    color: input.color,
    kind: input.kind,
    ...(input.kind === 'ink' ? { strokes: input.strokes } : {}),
    piece: input.piece,
    createdAt: new Date(),
  }
  await PdfFile.updateOne(
    { _id: pdf._id },
    { $push: { highlights: highlight } }
  )
  return { highlight, note: { _id: note._id }, existed: false }
}

// PUT /pdf/:id/highlight/:highlightId { quote?, noteId?, strokes? } — OCR
// anchors are created before the text is read; quote fills in when
// it arrives (or when he edits it in the bar). noteId repoints the
// anchor at a different Note on a Work this PDF is attached to
// (reverse attach: a baked-in highlight matched to a Note that
// already exists, instead of the duplicate the import created).
// The old Note is not touched; deleting it is a separate act.
// strokes grows an ink anchor: the client sends the full stroke
// list as more strokes join the same mark; rects is re-derived.
export const reqUpdatePdfHighlight = async (req: Request) => {
  const pdf = await getPdfOr404(req.params.id)
  const highlight = (pdf.highlights ?? []).find(
    (h) => String(h._id) === String(req.params.highlightId)
  )
  if (!highlight) throw httpError(404, 'Highlight not found')
  const set: Record<string, unknown> = {}
  if (req.body?.quote !== undefined) {
    if (typeof req.body.quote !== 'string' || req.body.quote.length > 20000) {
      throw httpError(400, 'quote must be a string')
    }
    set['highlights.$.quote'] = req.body.quote
  }
  let strokes: ReturnType<typeof validateStrokes> | undefined
  if (req.body?.strokes !== undefined) {
    if (highlight.kind !== 'ink') {
      throw httpError(400, 'strokes only belong on an ink highlight')
    }
    strokes = validateStrokes(req.body.strokes)
    if (typeof strokes === 'string') throw httpError(400, strokes)
    set['highlights.$.strokes'] = strokes
    set['highlights.$.rects'] = [strokeBoundsRect(strokes)]
  }
  let noteId: string | undefined
  if (req.body?.noteId !== undefined) {
    if (typeof req.body.noteId !== 'string' || !Types.ObjectId.isValid(req.body.noteId)) {
      throw httpError(400, 'noteId is not a valid id')
    }
    const note = await Note.findById(req.body.noteId).select('work').lean()
    if (!note) throw httpError(404, 'Note not found')
    const linkedWorkIds = (pdf.works ?? []).map(String)
    if (!linkedWorkIds.includes(String(note.work))) {
      throw httpError(400, 'Note does not belong to a Work this PDF is attached to')
    }
    noteId = req.body.noteId
    set['highlights.$.note'] = new Types.ObjectId(noteId)
    set['highlights.$.work'] = note.work
  }
  if (Object.keys(set).length === 0) {
    throw httpError(400, 'quote, noteId, or strokes required')
  }
  await PdfFile.updateOne(
    { _id: pdf._id, 'highlights._id': highlight._id },
    { $set: set }
  )
  return {
    highlight: {
      ...highlight,
      ...(set['highlights.$.quote'] !== undefined
        ? { quote: set['highlights.$.quote'] }
        : {}),
      ...(noteId ? { note: noteId } : {}),
      ...(Array.isArray(strokes)
        ? { strokes, rects: [strokeBoundsRect(strokes)] }
        : {}),
    },
  }
}

// DELETE /pdf/:id/highlight/:highlightId — removes the anchor and,
// by default, the Note it created (undo and delete are the same act
// here). ?deleteNote=0 keeps the Note, removing only the mark. The
// Note deleted is always the anchor's own.
export const reqDeletePdfHighlight = async (req: Request) => {
  const pdf = await getPdfOr404(req.params.id)
  const highlight = (pdf.highlights ?? []).find(
    (h) => String(h._id) === String(req.params.highlightId)
  )
  if (!highlight) throw httpError(404, 'Highlight not found')
  const keepNote =
    req.query.deleteNote === '0' || req.query.deleteNote === 'false'
  let noteDeleted = false
  if (!keepNote) {
    noteDeleted = await deleteEntity('note', String(highlight.note))
  }
  await PdfFile.updateOne(
    { _id: pdf._id },
    { $pull: { highlights: { _id: highlight._id } } }
  )
  return {
    deleted: true,
    highlightId: highlight._id,
    note: highlight.note,
    noteDeleted,
  }
}

// GET /pdf — every attached PDF (metadata only), newest first.
// For inventory/import tooling; the Work page uses by-work.
export const reqListAllPdfs = async () => {
  const pdfs = await PdfFile.find({}).sort({ createdAt: -1 }).lean()
  return pdfs.map((pdf) => serialize(pdf as LeanPdf))
}

// POST /pdf/:id/import-highlights {workId?, confirmCreateNotes:true}
// — import highlight annotations baked into the file as anchors +
// NEW Notes. This duplicates passages already held as Notes, so it
// is gated: without explicit confirmCreateNotes it refuses and
// points at match-highlights, which anchors to existing Notes and
// never creates one. Upload uses the matcher, never this.
export const reqImportPdfHighlights = async (req: Request) => {
  if (req.body?.confirmCreateNotes !== true) {
    throw httpError(
      400,
      'import-highlights creates new Notes and can duplicate existing ones; pass confirmCreateNotes:true to proceed, or use POST /pdf/by-work/:workId/match-highlights to anchor to existing Notes'
    )
  }
  const pdf = await getPdfOr404(req.params.id)
  const workId =
    typeof req.body?.workId === 'string' ? req.body.workId : undefined
  try {
    return await importPdfHighlights(String(pdf._id), workId)
  } catch (e: any) {
    throw httpError(400, e?.message || 'Highlight import failed')
  }
}

// POST /pdf/by-work/:workId/match-highlights {dryRun?} — match
// baked-in highlights in the Work's attached PDFs to existing
// Notes and anchor confident matches. Never creates a Note;
// no-match highlights are held in the report. dryRun defaults
// true (report only); pass {dryRun:false} to write anchors.
export const reqMatchWorkHighlights = async (req: Request) => {
  const dryRun = req.body?.dryRun !== false
  try {
    return await matchWorkHighlights(String(req.params.workId), { dryRun })
  } catch (e: any) {
    throw httpError(400, e?.message || 'Highlight match failed')
  }
}

// POST /pdf/index-text {pdfId?, dryRun?, force?, limit?} — chunk
// and embed attached PDFs' text layers for search (no OCR; a PDF
// with no text layer indexes to zero chunks). Uploads index
// themselves in the background; this is the backfill for files
// attached before the feature, and the re-index after a chunking
// change. dryRun defaults true (extract + count + cost estimate,
// no writes, no embedding calls); pass {dryRun:false} to write.
// Without pdfId it covers every not-yet-indexed PDF (force: all);
// the CLI (npm run index-pdf-text) is the same pass without an
// HTTP request holding it open.
export const reqIndexPdfText = async (req: Request) => {
  const dryRun = req.body?.dryRun !== false
  try {
    if (typeof req.body?.pdfId === 'string' && req.body.pdfId) {
      return await indexPdfText(req.body.pdfId, { dryRun })
    }
    const limit =
      typeof req.body?.limit === 'number' && req.body.limit > 0
        ? Math.floor(req.body.limit)
        : undefined
    return await indexAllPdfText({
      dryRun,
      force: req.body?.force === true,
      limit,
    })
  } catch (e: any) {
    throw httpError(400, e?.message || 'PDF text indexing failed')
  }
}
