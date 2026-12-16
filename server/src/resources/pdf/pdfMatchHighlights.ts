import fs from 'fs/promises'
import { Types } from 'mongoose'
import PdfFile from './pdf.model.js'
import Work from '../work/work.model.js'
import Note from '../note/note.model.js'
import config from '../../config/index.js'
import { pdfPathForHash, type PdfRect } from '../../utils/pdfStorage.js'
import {
  MARKUP_SUBTYPES,
  colorName,
  quadPointsToRects,
  quoteUnderRects,
  rectsNearIdentical,
  type TextItemBox,
} from '../../utils/pdfAnnotations.js'
import {
  matchQuoteToNotes,
  type QuoteMatchScore,
} from '../../utils/pdfHighlightMatch.js'

// Match the highlight annotations baked into a Work's attached
// PDFs against the Notes already on that Work, and anchor each
// confident match to its existing Note. This is the reverse of
// pdfImportHighlights: it NEVER creates a Note. A highlight with
// no confident, unambiguous Note is held in the report for a
// human. The PDF files are read only.
//
// Idempotent: a highlight that already has an anchor (same page,
// near-identical rects) is counted as already and skipped, so
// reruns, upload-time calls, and bulk passes are safe.
//
// dryRun defaults to true: report only, write nothing. Callers
// that mean to write pass { dryRun: false } explicitly.

export interface BakedHighlight {
  page: number
  rects: PdfRect[]
  quote: string
  color: string
  subtype: string
}

export interface MatchHeld {
  pdfId: string
  page: number
  quote: string
  reason: 'no-match' | 'ambiguous' | 'too-short' | 'no-notes' | 'no-text'
  score: QuoteMatchScore
}

export interface MatchApplied {
  pdfId: string
  page: number
  quote: string
  noteId: string
  score: QuoteMatchScore
  /** Present only when applied (not dry-run). */
  anchorId?: string
}

export interface MatchWorkHighlightsResult {
  workId: string
  dryRun: boolean
  pdfs: number
  annotations: number
  matched: number
  held: number
  already: number
  skippedNoText: number
  matches: MatchApplied[]
  heldList: MatchHeld[]
}

// Read every markup annotation baked into one stored PDF, with
// the quote under its rects. Read-only on the file.
export async function extractBakedHighlights(pdf: {
  sha256: string
}): Promise<{ pages: number; highlights: BakedHighlight[]; noText: number }> {
  const bytes = await fs.readFile(pdfPathForHash(config.pdfStorePath, pdf.sha256))
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  })
  const doc = await loadingTask.promise
  const highlights: BakedHighlight[] = []
  let noText = 0
  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum)
      const annots = (await page.getAnnotations()).filter((a: any) =>
        (MARKUP_SUBTYPES as readonly string[]).includes(a.subtype)
      )
      if (annots.length === 0) continue
      const viewport = page.getViewport({ scale: 1 })
      const textContent = await page.getTextContent()
      const items: TextItemBox[] = []
      for (const item of textContent.items as any[]) {
        if (!item.str || !item.transform) continue
        const [x1, y1] = viewport.convertToViewportPoint(
          item.transform[4],
          item.transform[5] + (item.height || 0)
        )
        const [x2, y2] = viewport.convertToViewportPoint(
          item.transform[4] + (item.width || 0),
          item.transform[5]
        )
        items.push({
          str: item.str,
          x: Math.min(x1, x2) / viewport.width,
          y: Math.min(y1, y2) / viewport.height,
          w: Math.abs(x2 - x1) / viewport.width,
          h: Math.abs(y2 - y1) / viewport.height,
        })
      }
      for (const annot of annots) {
        const rects = quadPointsToRects(
          annot.quadPoints,
          (x, y) => viewport.convertToViewportPoint(x, y),
          viewport.width,
          viewport.height
        )
        const quote =
          rects.length === 0
            ? ''
            : quoteUnderRects(rects, items).slice(0, 20000)
        if (rects.length === 0 || !quote) {
          noText++
          continue
        }
        highlights.push({
          page: pageNum,
          rects,
          quote,
          color: colorName(annot.color),
          subtype: annot.subtype,
        })
      }
    }
  } finally {
    await loadingTask.destroy().catch(() => {})
  }
  return { pages: doc.numPages, highlights, noText }
}

export async function matchWorkHighlights(
  workId: string,
  opts: { dryRun?: boolean } = {}
): Promise<MatchWorkHighlightsResult> {
  const dryRun = opts.dryRun !== false
  if (!Types.ObjectId.isValid(workId)) throw new Error('Invalid work id')
  const work = await Work.findById(workId).select('_id').lean()
  if (!work) throw new Error('Work not found')

  const [pdfs, notes] = await Promise.all([
    PdfFile.find({ works: new Types.ObjectId(workId) }).lean(),
    Note.find({ work: new Types.ObjectId(workId) }).select('text').lean(),
  ])

  const result: MatchWorkHighlightsResult = {
    workId,
    dryRun,
    pdfs: pdfs.length,
    annotations: 0,
    matched: 0,
    held: 0,
    already: 0,
    skippedNoText: 0,
    matches: [],
    heldList: [],
  }

  for (const pdf of pdfs) {
    const { highlights, noText } = await extractBakedHighlights(pdf)
    result.annotations += highlights.length + noText
    result.skippedNoText += noText
    const existing = [...(pdf.highlights ?? [])]
    for (const h of highlights) {
      if (
        existing.some(
          (a) => a.page === h.page && rectsNearIdentical(a.rects, h.rects)
        )
      ) {
        result.already++
        continue
      }
      const m = matchQuoteToNotes(h.quote, notes as any[])
      if (!m.ok || !m.note) {
        result.held++
        result.heldList.push({
          pdfId: String(pdf._id),
          page: h.page,
          quote: h.quote,
          reason: m.reason === 'matched' ? 'no-match' : m.reason,
          score: m.score,
        })
        continue
      }
      const applied: MatchApplied = {
        pdfId: String(pdf._id),
        page: h.page,
        quote: h.quote,
        noteId: String(m.note._id),
        score: m.score,
      }
      if (!dryRun) {
        const anchor = {
          _id: new Types.ObjectId(),
          note: new Types.ObjectId(applied.noteId),
          work: new Types.ObjectId(workId),
          page: h.page,
          rects: h.rects,
          quote: h.quote,
          color: h.color,
          kind: 'text' as const,
          createdAt: new Date(),
        }
        await PdfFile.updateOne(
          { _id: pdf._id },
          { $push: { highlights: anchor } }
        )
        existing.push(anchor as any)
        applied.anchorId = String(anchor._id)
      }
      result.matched++
      result.matches.push(applied)
    }
  }
  return result
}

// Upload-time matching: background, never blocks or fails the
// upload. Anchors confident matches to existing Notes; held
// highlights stay unanchored for a later match run or a human.
// Never creates a Note.
export function matchWorkHighlightsInBackground(workId: string) {
  void matchWorkHighlights(workId, { dryRun: false })
    .then((r) => {
      if (r.matched > 0 || r.held > 0) {
        console.log(
          `pdf highlight match: ${r.matched} anchored, ${r.held} held, ${r.already} already (work ${workId})`
        )
      }
    })
    .catch((e) => console.error('pdf highlight match failed', e))
}
