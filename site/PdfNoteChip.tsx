import { Link } from 'react-router'

// One Note's anchors into attached PDFs, as note payloads send them
// (note.pdfAnchors) and the Work payload sends them per Note
// (server buildPdfNoteAnchors): page order, one per pdf+page.
export interface PdfNoteAnchor {
  pdfId: string
  anchorId: string
  page: number
}

export type PdfAnchorsByNote = Record<string, PdfNoteAnchor[]>

// "Show in PDF · p. 46" / "Show in PDF · p. 46, 112" — pages only,
// even across several PDFs.
export function pdfChipLabel(anchors: PdfNoteAnchor[]): string {
  const pages = [...new Set(anchors.map(a => a.page))].sort((a, b) => a - b)
  return 'Show in PDF · p. ' + pages.join(', ')
}

// Reader deep link: opens at the first anchor's page, mark flashed.
export function pdfChipHref(anchors: PdfNoteAnchor[]): string {
  const first = anchors[0]
  return `/pdf/${first.pdfId}?page=${first.page}&highlight=${first.anchorId}`
}

// Whether a Note links back into an attached PDF. An anchored Note
// gets a Show in PDF chip wherever it is shown. On the Work page
// (hasPdf set) an unanchored Note instead gets a faint "not in PDF"
// so the absence is explicit there; elsewhere unanchored Notes get
// nothing.
export default function PdfNoteChip(props: {
  anchors?: PdfNoteAnchor[]
  hasPdf?: boolean
  tabIndex?: number
}) {
  const anchors = props.anchors ?? []
  if (!anchors.length) {
    if (!props.hasPdf) return null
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
      title="Show in PDF at this highlight"
      onClick={e => e.stopPropagation()}
    >
      {pdfChipLabel(anchors)}
    </Link>
  )
}
