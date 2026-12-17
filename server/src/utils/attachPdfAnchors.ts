import PdfFile from '../resources/pdf/pdf.model.js'
import {
  buildPdfAnchorsByNote,
  type PdfNoteAnchor,
} from './pdfNoteAnchors.js'

// Stamp each Note with pdfAnchors: where it is anchored in an
// attached PDF, page order, one entry per (pdf, page). Empty when
// the Note is not anchored anywhere. One batched query per batch of
// Notes, so every surface that renders Notes can offer Show in PDF
// without its own fetch. A lookup failure leaves empty anchors and
// never breaks loading the Notes themselves.
export async function attachPdfAnchors<T extends { _id: unknown }>(
  notes: T[]
): Promise<T[]> {
  if (!notes?.length) return notes
  const stamped = notes as (T & { pdfAnchors: PdfNoteAnchor[] })[]
  try {
    const pdfs = await PdfFile.find({
      'highlights.note': { $in: notes.map((n) => n._id) as any[] },
    })
      .select('highlights')
      .lean()
      .exec()
    const byNote = buildPdfAnchorsByNote(
      pdfs,
      notes.map((n) => n._id)
    )
    stamped.forEach((note) => {
      note.pdfAnchors = byNote[String(note._id)] ?? []
    })
  } catch (err: any) {
    console.error('[pdf-anchors] lookup failed:', err?.message ?? err)
    stamped.forEach((note) => {
      note.pdfAnchors = []
    })
  }
  return notes
}
