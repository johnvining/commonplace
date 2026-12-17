// Per-Note PDF anchor pages: which Notes are linked back into an
// attached PDF, and where. Pure: callers pass lean PdfFile docs
// (only _id + highlights are read).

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
// pieces of one Note on the same page still read as one chip entry.
function collectAnchors(
  pdfs: PdfLike[],
  include: (anchor: AnchorLike, noteId: string) => boolean
): Record<string, PdfNoteAnchor[]> {
  const byNote = new Map<string, Map<string, PdfNoteAnchor>>()
  for (const pdf of pdfs ?? []) {
    const pdfId = String(pdf._id)
    for (const anchor of pdf.highlights ?? []) {
      if (anchor.note == null) continue
      const noteId = String(anchor.note)
      if (!include(anchor, noteId)) continue
      const page = Number(anchor.page)
      if (!Number.isFinite(page) || page < 1) continue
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

// Anchors for one Work's page chips. Anchors filed under a different
// Work are skipped (a file can link several Works); anchors with no
// Work recorded count, as older imports did not always set it.
export function buildPdfNoteAnchors(
  pdfs: PdfLike[],
  workId: string
): Record<string, PdfNoteAnchor[]> {
  return collectAnchors(
    pdfs,
    (anchor) => anchor.work == null || String(anchor.work) === workId
  )
}

// Anchors for a batch of Notes, wherever they are shown. An anchor
// pointing at the Note counts even if its recorded Work is stale
// (the Note may have moved since the highlight was made). When
// noteIds is given, only those Notes are included.
export function buildPdfAnchorsByNote(
  pdfs: PdfLike[],
  noteIds?: Iterable<unknown>
): Record<string, PdfNoteAnchor[]> {
  const wanted = noteIds ? new Set([...noteIds].map(String)) : null
  return collectAnchors(pdfs, (_anchor, noteId) => !wanted || wanted.has(noteId))
}
