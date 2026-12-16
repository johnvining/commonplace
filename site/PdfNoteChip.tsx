import { Link } from 'react-router'

// One Note's anchors into attached PDFs, as the Work payload sends
// them (server buildPdfNoteAnchors): page order, one per pdf+page.
export interface PdfNoteAnchor {
  pdfId: string
  anchorId: string
  page: number
}

export type PdfAnchorsByNote = Record<string, PdfNoteAnchor[]>

// "p. 46" / "p. 46, 112" — pages only, even across several PDFs.
export function pdfChipLabel(anchors: PdfNoteAnchor[]): string {
  const pages = [...new Set(anchors.map(a => a.page))].sort((a, b) => a - b)
  return 'p. ' + pages.join(', ')
}

// Reader deep link: opens at the first anchor's page, mark flashed.
export function pdfChipHref(anchors: PdfNoteAnchor[]): string {
  const first = anchors[0]
  return `/pdf/${first.pdfId}?page=${first.page}&highlight=${first.anchorId}`
}

// Whether a Note links back into an attached PDF, shown on the Work
// page: a page chip that opens the reader there, or a faint
// "not in PDF" so the absence is explicit. Works with no PDF pass
// hasPdf=false and get nothing.
export default function PdfNoteChip(props: {
  anchors?: PdfNoteAnchor[]
  hasPdf?: boolean
  tabIndex?: number
}) {
  if (!props.hasPdf) return null
  const anchors = props.anchors ?? []
  if (!anchors.length) {
    return (
      <span className="pdf-note-chip pdf-note-chip-unlinked" title="This note is not anchored in the attached PDF">
        not in PDF
      </span>
    )
  }
  return (
    <Link
      className="pdf-note-chip"
      to={pdfChipHref(anchors)}
      tabIndex={props.tabIndex}
      title="Open in PDF at this highlight"
      onClick={e => e.stopPropagation()}
    >
      {pdfChipLabel(anchors)}
    </Link>
  )
}
