import fs from 'fs'
import path from 'path'
import mongoose from 'mongoose'
import sharp from 'sharp'
import type { Request, Response } from 'express'
import config from '../../config'
import Work from '../work/work.model.js'
import Note from '../note/note.model.js'
import { ScanBatch, ScanPage, ScanDraft } from './scan.model.js'
import { pickAllowed } from '../../utils/pickAllowed.js'
import { isOcrConfigured } from '../../utils/autoOcr.js'
import { sdrDisplayJpeg } from '../../utils/imageDisplay.js'
import {
  extractPageWithVision,
  MAX_SCAN_FEEDBACK_CHARS,
  normalizeExtraction,
  type NormalizedExtraction,
  type PageExtractor,
} from '../../utils/scanExtraction.js'
import {
  bboxToPixels,
  inferPageLabels,
  joinContinuation,
  pageRangeLabel,
  pageTextSimilarity,
  stitchPages,
  type BBox,
  type PageSegment,
} from '../../utils/scanStitch.js'

const httpError = (status: number, message: string) =>
  Object.assign(new Error(message), { status })

const scansRoot = () => path.join(config.imageStorePath, 'scans')

// Pages in one batch are independent until stitching, so three
// are extracted at once. Each page's annotation and OCR calls
// already overlap, so this caps the burst at about six vision
// calls instead of firing a whole sitting at the provider.
export const SCAN_PAGE_CONCURRENCY = 3

export const reqCreateScanBatch = async (req: Request) => {
  const body = pickAllowed<{ work: string }>(req.body, ['work'])
  if (!body.work || !mongoose.isValidObjectId(body.work)) {
    throw httpError(400, 'A work id is required')
  }
  const work = await Work.findById(body.work, { _id: 1 }).lean()
  if (!work) throw httpError(404, 'Work not found')
  return ScanBatch.create({ work: body.work })
}

export const reqListScansForWork = async (req: Request) => {
  const batches = await ScanBatch.find({ work: req.params.workId })
    .sort({ createdAt: -1 })
    .lean()
  return Promise.all(
    batches.map(async (batch) => ({
      ...batch,
      pageCount: await ScanPage.countDocuments({ batch: batch._id }),
      pendingDrafts: await ScanDraft.countDocuments({
        batch: batch._id,
        status: 'pending',
      }),
    }))
  )
}

const loadBatch = async (batchId: string) => {
  const batch = await ScanBatch.findById(batchId).lean()
  if (!batch) throw httpError(404, 'Scan batch not found')
  const [pages, drafts] = await Promise.all([
    ScanPage.find({ batch: batch._id }).sort({ order: 1 }).lean(),
    ScanDraft.find({ batch: batch._id }).sort({ order: 1 }).lean(),
  ])
  return { batch, pages, drafts }
}

export const reqGetScan = async (req: Request) => loadBatch(req.params.id)

export const reqDeleteScan = async (req: Request) => {
  const batch = await ScanBatch.findById(req.params.id).lean()
  if (!batch) throw httpError(404, 'Scan batch not found')
  await Promise.all([
    ScanDraft.deleteMany({ batch: batch._id }),
    ScanPage.deleteMany({ batch: batch._id }),
    ScanBatch.deleteOne({ _id: batch._id }),
  ])
  // Approved notes keep their own copied crops under <noteId>/, so the
  // batch's page photos can go with it.
  await fs.promises
    .rm(path.join(scansRoot(), String(batch._id)), { recursive: true, force: true })
    .catch(() => {})
  return null
}

// PUT /scan/:id/pages — one photograph, appended in reading order.
// Direct res handler like reqAddImageToNote (multipart upload).
export const reqAddPageToScan = async (req: Request, res: Response) => {
  try {
    const batch = await ScanBatch.findById(req.params.id).lean()
    if (!batch) {
      res.status(404).json({ message: 'Scan batch not found' })
      return
    }
    const imageField = req.files?.image
    const image = Array.isArray(imageField) ? imageField[0] : imageField
    if (!image) {
      res.status(400).json({ message: 'No file' })
      return
    }
    const batchId = String(batch._id)
    const safeName = image.name.replace(/[^a-zA-Z0-9._-]/g, '_')
    const localPath = `scans/${batchId}/${new mongoose.Types.ObjectId().toHexString()}-${safeName}`
    const fullPath = path.join(config.imageStorePath, localPath)
    await fs.promises.mkdir(path.dirname(fullPath), { recursive: true })
    await image.mv(fullPath)

    let width: number | undefined
    let height: number | undefined
    try {
      const meta = await sharp(fullPath).metadata()
      width = meta.width
      height = meta.height
    } catch {
      // Not a readable image (yet) — dimensions are a crop-time
      // convenience, never a reason to reject the upload.
    }

    const order = await ScanPage.countDocuments({ batch: batch._id })
    const page = await ScanPage.create({
      batch: batch._id,
      work: batch.work,
      order,
      image: localPath,
      width,
      height,
    })
    res.status(201).json({ data: page })
  } catch (e) {
    console.error(e)
    res.status(400).json({
      message:
        'Could not save the page: ' + (e instanceof Error ? e.message : String(e)),
    })
  }
}

export const reqGetScanPageImage = async (req: Request, res: Response) => {
  try {
    const page = await ScanPage.findOne(
      { _id: req.params.pageId, batch: req.params.id },
      { image: 1 }
    ).lean()
    if (!page) {
      res.status(404).json({ message: 'Page not found' })
      return
    }
    res.set('Cache-Control', 'private, max-age=3600')
    const imagePath = path.join(config.imageStorePath, page.image)
    // The stored photo stays untouched for extraction, but the
    // review screen gets its SDR base rendition: an HDR gain
    // map renders far brighter than the page around it.
    const displayJpeg = await sdrDisplayJpeg(imagePath)
    if (displayJpeg) {
      res.type('jpg').send(displayJpeg)
      return
    }
    res.sendFile(imagePath)
  } catch (e) {
    console.error(e)
    res.status(400).json({ message: 'Could not read the image' })
  }
}

function applyExtractionResult(
  page: InstanceType<typeof ScanPage>,
  result: NormalizedExtraction,
  { preserveRaw = false }: { preserveRaw?: boolean } = {}
) {
  if (!preserveRaw) page.rawExtraction = result.raw ?? result
  page.segments = result.segments
  page.pageLabel = result.pageLabel ?? undefined
  page.pageGuessed = false
  page.extractionDoubts = result.doubts ?? []
  page.extractionModel = result.model ?? undefined
  page.extractionPipeline = result.pipeline ?? undefined
  page.extractionEscalated = Boolean(result.escalated)
}

// Rebuild pending drafts from every extracted page in reading
// order. Page numbers the camera missed are inferred from their
// neighbours, and a repeated folio or near-identical page text is
// flagged as a likely duplicate photograph.
export async function rebuildScanDrafts(batchId: string) {
  const batch = await ScanBatch.findById(batchId)
  if (!batch) throw httpError(404, 'Scan batch not found')
  const fresh = await ScanPage.find({ batch: batch._id }).sort({ order: 1 })
  const guesses = inferPageLabels(fresh.map((p) => p.pageLabel ?? null))
  for (let i = 0; i < fresh.length; i++) {
    const guess = guesses[i]
    if (guess.label && !fresh[i].pageLabel) {
      fresh[i].pageLabel = guess.label
      fresh[i].pageGuessed = true
    }
    const sameLabel =
      i > 0 && Boolean(fresh[i].pageLabel) && fresh[i].pageLabel === fresh[i - 1].pageLabel
    const sameText =
      i > 0 &&
      pageTextSimilarity(
        (fresh[i - 1].segments ?? []) as unknown as PageSegment[],
        (fresh[i].segments ?? []) as unknown as PageSegment[]
      ) >= 0.9
    fresh[i].duplicateSuspected = Boolean(sameLabel || sameText)
    await fresh[i].save()
  }

  const stitched = stitchPages(
    fresh
      .filter((p) => p.extractionStatus === 'extracted')
      .map((p) => ({
        pageId: String(p._id),
        pageLabel: p.pageLabel ?? null,
        pageGuessed: Boolean(p.pageGuessed),
        segments: (p.segments ?? []) as unknown as PageSegment[],
      }))
  )
  // Rebuilding drafts must never eat notes already approved — only
  // the still-pending drafts are extraction's to replace.
  await ScanDraft.deleteMany({ batch: batch._id, status: 'pending' })
  const kept = await ScanDraft.countDocuments({ batch: batch._id })
  if (stitched.length) {
    await ScanDraft.insertMany(
      stitched.map((d, i) => ({
        batch: batch._id,
        order: kept + i,
        kind: d.kind,
        text: d.text,
        take: d.take,
        pageLabel: d.pageLabel ?? undefined,
        pageGuessed: d.pageGuessed,
        pages: d.pages.map((ref) => ({ page: ref.page, bbox: ref.bbox })),
      }))
    )
  }

  batch.status = fresh.some((p) => p.extractionStatus === 'extracted')
    ? 'review'
    : 'uploading'
  await batch.save()
  return loadBatch(batchId)
}

// Run extraction over a batch's un-extracted pages, then rebuild
// the pending drafts from the stitched result. Pages are
// independent until they are re-read in reading order for
// stitching, so a bounded worker pool can extract them in
// parallel without later pages waiting behind one slow photo.
// Exported with the extractor injectable so tests never touch
// the real API.
export async function runScanExtraction(
  batchId: string,
  extractor: PageExtractor = extractPageWithVision,
  { rerun = false }: { rerun?: boolean } = {}
) {
  const batch = await ScanBatch.findById(batchId)
  if (!batch) throw httpError(404, 'Scan batch not found')
  batch.status = 'extracting'
  await batch.save()

  const pages = await ScanPage.find({ batch: batch._id }).sort({ order: 1 })
  const extractOnePage = async (page: (typeof pages)[number]) => {
    if (!rerun && page.extractionStatus === 'extracted') {
      // A stored true-raw extraction (paragraphs and lines, not
      // the old normalized stand-in) is re-normalized on rebuild,
      // so normalization fixes reach existing batches without
      // another vision call.
      const raw = page.rawExtraction as { paragraphs?: unknown } | null
      if (raw && typeof raw === 'object' && Array.isArray(raw.paragraphs)) {
        applyExtractionResult(page, normalizeExtraction(raw), { preserveRaw: true })
        await page.save()
      }
      return
    }
    page.extractionStatus = 'extracting'
    page.extractionError = undefined
    await page.save()
    try {
      const result = await extractor(path.join(config.imageStorePath, page.image))
      applyExtractionResult(page, result)
      page.extractionStatus = 'extracted'
    } catch (e) {
      page.extractionStatus = 'failed'
      page.extractionError = e instanceof Error ? e.message : String(e)
    }
    await page.save()
  }

  let nextPageIndex = 0
  const worker = async () => {
    while (nextPageIndex < pages.length) {
      const page = pages[nextPageIndex]
      nextPageIndex += 1
      await extractOnePage(page)
    }
  }
  await Promise.all(
    Array.from(
      { length: Math.min(SCAN_PAGE_CONCURRENCY, pages.length) },
      () => worker()
    )
  )

  return rebuildScanDrafts(batchId)
}

export function normalizeRescanFeedback(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw httpError(400, 'Feedback must be text')
  const clean = value.trim()
  if (clean.length > MAX_SCAN_FEEDBACK_CHARS) {
    throw httpError(400, `Feedback is limited to ${MAX_SCAN_FEEDBACK_CHARS} characters`)
  }
  return clean
}

// Re-extract one page with reader feedback. A successful rescan
// rebuilds pending drafts because stitching can change at either
// page edge. A failed rescan keeps the prior extraction and drafts,
// and records the failure on the page for review.
export async function runScanPageRescan(
  batchId: string,
  pageId: string,
  feedbackInput: unknown = '',
  extractor: PageExtractor = extractPageWithVision,
  { started = false }: { started?: boolean } = {}
) {
  const feedback = normalizeRescanFeedback(feedbackInput)
  const batch = await ScanBatch.findById(batchId)
  if (!batch) throw httpError(404, 'Scan batch not found')
  const page = await ScanPage.findOne({ _id: pageId, batch: batch._id })
  if (!page) throw httpError(404, 'Scan page not found')
  if (!started && (batch.status === 'extracting' || page.extractionStatus === 'extracting')) {
    throw httpError(409, 'This scan is already extracting')
  }
  const hadSegments = Boolean(page.segments?.length)
  if (!started) {
    batch.status = 'extracting'
    page.extractionStatus = 'extracting'
    page.extractionError = undefined
    page.extractionFeedback = feedback || undefined
    await Promise.all([batch.save(), page.save()])
  }
  try {
    const result = await extractor(path.join(config.imageStorePath, page.image), {
      feedback,
    })
    applyExtractionResult(page, result)
    page.extractionStatus = 'extracted'
    page.extractionError = undefined
    page.extractionFeedback = feedback || undefined
    await page.save()
    return rebuildScanDrafts(batchId)
  } catch (e) {
    page.extractionStatus = hadSegments ? 'extracted' : 'failed'
    page.extractionError = `Rescan failed: ${e instanceof Error ? e.message : String(e)}`
    page.extractionFeedback = feedback || undefined
    await page.save()
    const anyExtracted = await ScanPage.exists({
      batch: batch._id,
      extractionStatus: 'extracted',
    })
    batch.status = anyExtracted ? 'review' : 'uploading'
    await batch.save()
    return loadBatch(batchId)
  }
}

export const reqRescanScanPage = async (req: Request) => {
  if (!isOcrConfigured()) {
    throw httpError(400, 'No OpenAI API key configured — extraction unavailable')
  }
  const feedback = normalizeRescanFeedback(req.body?.feedback)
  const batch = await ScanBatch.findById(req.params.id)
  if (!batch) throw httpError(404, 'Scan batch not found')
  const page = await ScanPage.findOne({ _id: req.params.pageId, batch: batch._id })
  if (!page) throw httpError(404, 'Scan page not found')
  if (batch.status === 'extracting' || page.extractionStatus === 'extracting') {
    throw httpError(409, 'This scan is already extracting')
  }
  batch.status = 'extracting'
  page.extractionStatus = 'extracting'
  page.extractionError = undefined
  page.extractionFeedback = feedback || undefined
  await Promise.all([batch.save(), page.save()])
  // Fire and forget after the extracting state is durable: the
  // client polls GET /scan/:id for the rebuilt drafts.
  void runScanPageRescan(req.params.id, req.params.pageId, feedback, extractPageWithVision, {
    started: true,
  }).catch((e) => console.error('[scan] page rescan failed for batch', req.params.id, e))
  return loadBatch(req.params.id)
}

export const reqExtractScan = async (req: Request) => {
  if (!isOcrConfigured()) {
    throw httpError(400, 'No OpenAI API key configured — extraction unavailable')
  }
  const batch = await ScanBatch.findById(req.params.id, { _id: 1 }).lean()
  if (!batch) throw httpError(404, 'Scan batch not found')
  const rerun = req.body?.rerun === true
  // Fire and forget: the client polls GET /scan/:id for progress.
  void runScanExtraction(req.params.id, extractPageWithVision, { rerun }).catch((e) =>
    console.error('[scan] extraction failed for batch', req.params.id, e)
  )
  return loadBatch(req.params.id)
}

const loadDraft = async (draftId: string) => {
  const draft = await ScanDraft.findById(draftId)
  if (!draft) throw httpError(404, 'Draft not found')
  return draft
}

const reindexDrafts = async (batchId: unknown) => {
  const drafts = await ScanDraft.find({ batch: batchId }).sort({ order: 1, createdAt: 1 })
  await Promise.all(
    drafts.map((d, i) => (d.order === i ? null : ScanDraft.updateOne({ _id: d._id }, { order: i })))
  )
}

export const reqUpdateScanDraft = async (req: Request) => {
  const draft = await loadDraft(req.params.draftId)
  if (draft.status !== 'pending') throw httpError(400, 'This draft is already resolved')
  const body = pickAllowed<{ text: string; take: string; pageLabel: string }>(
    req.body,
    ['text', 'take', 'pageLabel']
  )
  if (body.text !== undefined) draft.text = body.text
  if (body.take !== undefined) draft.take = body.take
  if (body.pageLabel !== undefined) {
    draft.pageLabel = body.pageLabel.trim() || undefined
    // A number the reader typed is no longer a guess.
    draft.pageGuessed = false
  }
  await draft.save()
  return draft
}

// Split one draft into two at a character offset (the review UI
// sends the textarea cursor). The take stays with the first half.
export const reqSplitScanDraft = async (req: Request) => {
  const draft = await loadDraft(req.params.draftId)
  if (draft.status !== 'pending') throw httpError(400, 'This draft is already resolved')
  const at = req.body?.at
  if (!Number.isInteger(at) || at <= 0 || at >= draft.text.length) {
    throw httpError(400, 'Split point must fall inside the text')
  }
  const left = draft.text.slice(0, at).trim()
  const right = draft.text.slice(at).trim()
  if (!left || !right) throw httpError(400, 'Both halves of a split need text')
  draft.text = left
  await draft.save()
  const second = await ScanDraft.create({
    batch: draft.batch,
    order: draft.order + 0.5,
    kind: draft.kind,
    text: right,
    take: '',
    pageLabel: draft.pageLabel,
    pageGuessed: draft.pageGuessed,
    pages: draft.pages,
  })
  await reindexDrafts(draft.batch)
  return [await ScanDraft.findById(draft._id).lean(), await ScanDraft.findById(second._id).lean()]
}

// Merge a draft with the next pending one — the fix for a bracket
// the machine split at a page turn, or within a page.
export const reqMergeScanDraft = async (req: Request) => {
  const draft = await loadDraft(req.params.draftId)
  if (draft.status !== 'pending') throw httpError(400, 'This draft is already resolved')
  const next = await ScanDraft.findOne({
    batch: draft.batch,
    status: 'pending',
    order: { $gt: draft.order },
  }).sort({ order: 1 })
  if (!next) throw httpError(400, 'There is no next draft to merge with')
  draft.text = joinContinuation(draft.text, next.text)
  draft.take = [draft.take, next.take].filter((t) => t?.trim()).join('\n\n')
  const firstLabel = draft.pageLabel?.split('–')[0] ?? null
  const nextParts = next.pageLabel?.split('–') ?? []
  draft.pageLabel =
    pageRangeLabel(firstLabel, nextParts[nextParts.length - 1] ?? null) ?? undefined
  draft.pageGuessed = Boolean(draft.pageGuessed || next.pageGuessed)
  draft.pages = [...draft.pages, ...next.pages] as typeof draft.pages
  if (draft.kind === 'marginalia') draft.kind = next.kind
  await draft.save()
  await ScanDraft.deleteOne({ _id: next._id })
  await reindexDrafts(draft.batch)
  return ScanDraft.findById(draft._id).lean()
}

export const reqDiscardScanDraft = async (req: Request) => {
  const draft = await loadDraft(req.params.draftId)
  if (draft.status !== 'pending') throw httpError(400, 'This draft is already resolved')
  draft.status = 'discarded'
  await draft.save()
  return draft
}

// The note's image: a crop of the passage's region when the model
// gave us a box, else a copy of the whole page. Copies live under
// <imageStore>/<noteId>/ like every other note image, so note
// deletion already cleans them up.
async function makeNoteImage(
  noteId: string,
  pageImage: string,
  bbox: BBox | null | undefined
): Promise<string> {
  const src = path.join(config.imageStorePath, pageImage)
  const destDir = path.join(config.imageStorePath, noteId)
  await fs.promises.mkdir(destDir, { recursive: true })
  const stem = new mongoose.Types.ObjectId().toHexString()
  if (bbox) {
    const localPath = `${noteId}/${stem}-crop.jpg`
    try {
      // Boxes are in displayed coordinates, so bake any EXIF
      // rotation in before measuring or cutting.
      const oriented = await sharp(src).rotate().toBuffer()
      const meta = await sharp(oriented).metadata()
      if (!meta.width || !meta.height) throw new Error('no dimensions')
      await sharp(oriented)
        .extract(bboxToPixels(bbox, meta.width, meta.height))
        .jpeg()
        .toFile(path.join(config.imageStorePath, localPath))
      return localPath
    } catch {
      // Fall through to the full page — a wrong crop must never
      // block the note; the page itself is kept on the batch too.
    }
  }
  const ext = path.extname(pageImage).replace(/[^a-zA-Z0-9.]/g, '') || '.jpg'
  const localPath = `${noteId}/${stem}-page${ext}`
  await fs.promises.copyFile(src, path.join(config.imageStorePath, localPath))
  return localPath
}

async function approveDraft(
  draft: InstanceType<typeof ScanDraft>,
  { allowNoPage = false }: { allowNoPage?: boolean } = {}
) {
  if (draft.status !== 'pending') throw httpError(400, 'This draft is already resolved')
  const text = draft.text.trim()
  const take = draft.take.trim()
  if (!text && !take) throw httpError(400, 'An empty draft cannot become a note')
  if (!draft.pageLabel?.trim() && !allowNoPage) {
    throw httpError(400, 'This draft has no page number — add one or approve without it explicitly')
  }
  const batch = await ScanBatch.findById(draft.batch).lean()
  if (!batch) throw httpError(404, 'Scan batch not found')

  const note = await Note.create({
    work: batch.work,
    text,
    take: take || undefined,
    page: draft.pageLabel?.trim() || undefined,
    ocrText: text,
    // Extraction wrote this text, so record it as OCR's (#379): the
    // reader's later edits flip the source through the model hooks.
    textSource: 'ocr',
    images: [],
  })
  const noteId = String(note._id)

  // One image per source page, in order, first box per page.
  const seen = new Set<string>()
  const images: string[] = []
  for (const ref of draft.pages) {
    const pageKey = String(ref.page)
    if (seen.has(pageKey)) continue
    seen.add(pageKey)
    const page = await ScanPage.findById(ref.page, { image: 1 }).lean()
    if (!page) continue
    try {
      images.push(await makeNoteImage(noteId, page.image, ref.bbox ?? null))
    } catch (e) {
      console.error('[scan] could not make note image from page', pageKey, e)
    }
  }
  if (images.length) {
    note.images = images
    await note.save()
  }

  draft.status = 'approved'
  draft.note = note._id
  await draft.save()
  return { draft: draft.toObject(), note: note.toObject() }
}

export const reqApproveScanDraft = async (req: Request) => {
  const draft = await loadDraft(req.params.draftId)
  return approveDraft(draft, { allowNoPage: req.body?.allowNoPage === true })
}

// Approve every pending draft that can be approved; ones without a
// page number are skipped and reported, never silently dropped.
export const reqApproveAllScanDrafts = async (req: Request) => {
  const batch = await ScanBatch.findById(req.params.id).lean()
  if (!batch) throw httpError(404, 'Scan batch not found')
  const pending = await ScanDraft.find({ batch: batch._id, status: 'pending' }).sort({
    order: 1,
  })
  const approved: string[] = []
  const skipped: { draftId: string; reason: string }[] = []
  for (const draft of pending) {
    try {
      const { note } = await approveDraft(draft, {
        allowNoPage: req.body?.allowNoPage === true,
      })
      approved.push(String(note._id))
    } catch (e) {
      skipped.push({
        draftId: String(draft._id),
        reason: e instanceof Error ? e.message : String(e),
      })
    }
  }
  const remaining = await ScanDraft.countDocuments({
    batch: batch._id,
    status: 'pending',
  })
  if (remaining === 0) {
    await ScanBatch.updateOne({ _id: batch._id }, { status: 'done' })
  }
  return { approved, skipped, remaining }
}
