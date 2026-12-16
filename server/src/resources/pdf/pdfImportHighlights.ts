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

// Import highlight annotations already baked into the PDF file
// (made in another reader) as Commonplace anchors + Notes, the
// same records native highlighting creates. The file is read only:
// never rewritten, stripped, or re-saved. Idempotent — anchors
// already present (same page, near-identical rects) are skipped,
// so reruns and the upload-time auto-import are safe.
//
// Marks whose page has no usable text layer are skipped and
// counted (no OCR in this pass); they stay in the file and a later
// rerun can pick them up if a text layer ever appears.

export interface ImportHighlightsResult {
  pdfId: string
  workId: string
  pages: number
  annotations: number
  imported: number
  deduped: number
  skippedNoText: number
  highlights: Array<{
    page: number
    quote: string
    noteId: string
    subtype: string
  }>
}

export async function importPdfHighlights(
  pdfId: string,
  workIdHint?: string
): Promise<ImportHighlightsResult> {
  const pdf = await PdfFile.findById(pdfId).lean()
  if (!pdf) throw new Error('PDF not found')
  const linkedWorkIds = (pdf.works ?? []).map(String)
  const workId =
    workIdHint && linkedWorkIds.includes(workIdHint)
      ? workIdHint
      : linkedWorkIds[0]
  if (!workId) throw new Error('PDF is not attached to a Work')
  const work = await Work.findById(workId).select('authors year').lean()

  const bytes = await fs.readFile(pdfPathForHash(config.pdfStorePath, pdf.sha256))
  // Legacy build: the Node-friendly entry, no worker/DOM needed for
  // annotation + text extraction.
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  })
  const doc = await loadingTask.promise

  const existing = [...(pdf.highlights ?? [])]
  const result: ImportHighlightsResult = {
    pdfId: String(pdf._id),
    workId,
    pages: doc.numPages,
    annotations: 0,
    imported: 0,
    deduped: 0,
    skippedNoText: 0,
    highlights: [],
  }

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
        result.annotations++
        const rects: PdfRect[] = quadPointsToRects(
          annot.quadPoints,
          (x, y) => viewport.convertToViewportPoint(x, y),
          viewport.width,
          viewport.height
        )
        if (rects.length === 0) {
          result.skippedNoText++
          continue
        }
        if (
          existing.some(
            (h) => h.page === pageNum && rectsNearIdentical(h.rects, rects)
          )
        ) {
          result.deduped++
          continue
        }
        const quote = quoteUnderRects(rects, items).slice(0, 20000)
        if (!quote) {
          result.skippedNoText++
          continue
        }
        const comment = (
          annot.contentsObj?.str ??
          annot.contents ??
          ''
        ).trim()
        const note = await Note.create({
          text: quote,
          work: new Types.ObjectId(workId),
          authors: work?.authors ?? [],
          year: work?.year,
          page: String(pageNum),
          take: comment || undefined,
        })
        const highlight = {
          _id: new Types.ObjectId(),
          note: note._id,
          work: new Types.ObjectId(workId),
          page: pageNum,
          rects,
          quote,
          color: colorName(annot.color),
          kind: 'text' as const,
          createdAt: new Date(),
        }
        await PdfFile.updateOne(
          { _id: pdf._id },
          { $push: { highlights: highlight } }
        )
        existing.push(highlight as any)
        result.imported++
        result.highlights.push({
          page: pageNum,
          quote,
          noteId: String(note._id),
          subtype: annot.subtype,
        })
      }
    }
  } finally {
    await loadingTask.destroy().catch(() => {})
  }

  await PdfFile.updateOne(
    { _id: pdf._id },
    { $set: { highlightsImportedAt: new Date() } }
  )
  return result
}

// Upload-time auto-import: background, once per file (the endpoint
// remains for explicit reruns). Failures only log — an upload must
// never fail because an old annotation would not parse.
export function autoImportPdfHighlights(pdfId: string, workId: string) {
  void (async () => {
    const pdf = await PdfFile.findById(pdfId)
      .select('highlightsImportedAt')
      .lean()
    if (!pdf || (pdf as any).highlightsImportedAt) return
    const r = await importPdfHighlights(pdfId, workId)
    if (r.imported > 0) {
      console.log(
        `pdf highlight import: ${r.imported} imported, ${r.deduped} deduped, ${r.skippedNoText} no-text (pdf ${pdfId})`
      )
    }
  })().catch((e) => console.error('pdf highlight auto-import failed', e))
}
