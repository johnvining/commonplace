import PileName from './PileName'
import PdfNoteChip, { PdfNoteAnchor } from './PdfNoteChip'

// Pieces shared by the compact note views (slim, grid, tile), which all
// take the same props from NoteList (#155):
//   note, id, index, selected, deleted, tabIndex,
//   markChecked(index), markShiftChecked(index)
export interface CompactNoteProps {
  note: any
  id: string
  index: number
  selected?: boolean
  deleted?: boolean
  tabIndex?: number
  markChecked: (index: number) => void
  markShiftChecked: (index: number) => void
  // This Note's PDF anchors (Work page passes them per Note; other
  // lists fall back to note.pdfAnchors), and whether the Work has a
  // PDF at all (Work page only; drives "not in PDF").
  pdfAnchors?: PdfNoteAnchor[]
  hasPdf?: boolean
}

// The circle that selects a note for multi-select; Shift extends the
// selection from the last one touched. Standard selection circle
// (Not Busy): 18px circle/check_circle in a 28px hit area, opacity
// .55 unchecked, 1 on hover/selected, checked accent-filled.
export function SelectToggle(props: CompactNoteProps) {
  return (
    <button
      onClick={(e) => (e.shiftKey ? props.markShiftChecked(props.index) : props.markChecked(props.index))}
      className={'button grid-button' + (props.selected ? ' is-selected' : '')}
      title="Select (x)"
      tabIndex={-1}
      aria-pressed={!!props.selected}
    >
      {props.selected ? (
        <svg className="select-circle" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r="8" fill="currentColor" />
          <path d="m5.5 9.5 2.5 2.5 4.5-5" fill="none" stroke="var(--background)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        <svg className="select-circle" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      )}
    </button>
  )
}

// "[2 images] ", or nothing
export function imageCountLabel(count: number | undefined) {
  if (!count) return null
  return '[' + count + ' image' + (count == 1 ? '' : 's') + '] '
}

// The chip renders only when the caller passes anchors: tile does
// (its tags sit outside the tile links), slim does not (its tags are
// inside the row link, and it renders its own chip outside it).
export function NoteTags({ note, id, pdfAnchors, hasPdf }: { note: any; id: string; pdfAnchors?: PdfNoteAnchor[]; hasPdf?: boolean }) {
  return (
    <>
      <PdfNoteChip anchors={pdfAnchors} hasPdf={hasPdf} tabIndex={-1} />
      {note.piles?.map((pile: any, idx: any) => (
        <span className="pile" key={'pile-' + id + idx}>
          <PileName name={pile.name} />
        </span>
      ))}
      {note.ideas?.map((idea: any, idx: any) => (
        <span className="idea" key={'idea-' + id + idx}>
          {idea.name}
        </span>
      ))}
    </>
  )
}
