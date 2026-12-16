// Per-Note PDF anchor pages for a Work: which Notes are linked back
// into an attached PDF, and where. Pure: callers pass lean PdfFile
// docs (only _id + highlights are read).

export interface PdfNoteAnchor {
  pdfId: string
  anchorId: string
  page: number
}

interface AnchorLike {
  _id: unknown
  note: unknown
  work?: unknown
  page: number
}

interface PdfLike {
  _id: unknown
  highlights?: AnchorLike[] | null
}

// noteId -> anchors, page order, one entry per (pdf, page): several
// pieces of one Note on the same page still read as one page chip.
// Anchors filed under a different Work are skipped (a file can link
// several Works); anchors with no Work recorded count, as older
// imports did not always set it.
export function buildPdfNoteAnchors(
  pdfs: PdfLike[],
  workId: string
): Record<string, PdfNoteAnchor[]> {
  const byNote = new Map<string, Map<string, PdfNoteAnchor>>()
  for (const pdf of pdfs ?? []) {
    const pdfId = String(pdf._id)
    for (const anchor of pdf.highlights ?? []) {
      if (anchor.work != null && String(anchor.work) !== workId) continue
      const page = Number(anchor.page)
      if (!Number.isFinite(page) || page < 1) continue
      const noteId = String(anchor.note)
      let perNote = byNote.get(noteId)
      if (!perNote) {
        perNote = new Map()
        byNote.set(noteId, perNote)
      }
      const key = `${pdfId}:${page}`
      if (!perNote.has(key)) {
        perNote.set(key, { pdfId, anchorId: String(anchor._id), page })
      }
    }
  }
  const out: Record<string, PdfNoteAnchor[]> = {}
  for (const [noteId, perNote] of byNote) {
    out[noteId] = [...perNote.values()].sort(
      (a, b) => a.page - b.page || a.pdfId.localeCompare(b.pdfId)
    )
  }
  return out
}
