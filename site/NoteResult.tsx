import React from 'react'
import { Link } from 'react-router'
import note_img from 'url:./icons/write.svg'
import WorkCitationSpan from './WorkCitationSpan'
import PinButton from './PinButton'
import PdfNoteChip from './PdfNoteChip'
import { authorsWithWorkFallback } from './authorsDisplay'
import { wornClass, wornTitle } from './utils'

function snippetAround(text: any, query: any) {
  const idx = text.toLowerCase().indexOf(query.toLowerCase())
  if (idx === -1) return <>{text}</>
  const BEFORE = 40
  const start = Math.max(0, idx - BEFORE)
  const end = Math.min(text.length, idx + query.length + 80)
  return (
    <>
      {start > 0 ? '…' : null}
      {text.slice(start, idx)}
      <mark className="search-highlight">{text.slice(idx, idx + query.length)}</mark>
      {text.slice(idx + query.length, end)}
      {end < text.length ? '…' : null}
    </>
  )
}

class NoteResult extends React.PureComponent<any> {
  render() {
    const note = this.props.note
    const hl = this.props.highlight

    const authors = authorsWithWorkFallback(note.authors, note.work?.authors)
    const workTitle = note.work?.name ?? null
    const workID = note.work?._id ?? null
    const hasAttribution = authors.length > 0 || workTitle

    const title = note.title?.length ? note.title : null
    const body = note.text?.length ? note.text : note.take?.length ? note.take : null

    const titleContainsHl = hl && title && title.toLowerCase().includes(hl.toLowerCase())
    const bodyContainsHl = hl && body && body.toLowerCase().includes(hl.toLowerCase())

    let primaryText = title || body
    let secondaryText = null

    if (title && hl && !titleContainsHl && bodyContainsHl) {
      secondaryText = body
    } else if (!title && body) {
      primaryText = body
    }

    const primaryContent = hl && primaryText
      ? snippetAround(primaryText, hl)
      : primaryText

    const secondaryContent = secondaryText
      ? snippetAround(secondaryText, hl)
      : null

    const labelText = title || body || 'Untitled Note'
    let ideas = note.ideas?.length ? note.ideas : null

    // A note with no title, text or take would otherwise render an empty
    // row (or a citation followed by a dangling ": "). Fall back to its
    // citation alone, then its ideas, then a muted placeholder (#314).
    let fallback = null
    if (!primaryText && !hasAttribution) {
      if (ideas) {
        fallback = ideas.map((i: any) => i.name).join(', ')
        ideas = null
      } else {
        const imageCount = note.images?.length ?? 0
        fallback = (
          <span className="result-box-placeholder">
            {imageCount === 1
              ? 'Image note'
              : imageCount > 1
                ? `Image note (${imageCount} images)`
                : 'Untitled note'}
          </span>
        )
      }
    }

    // Full preview on hover (see .note-hover-preview): the row itself
    // stays one line, so the untruncated title and text live here.
    // The take is the reader's own comment, shown apart from the text
    // the way the note page shows it.
    const previewText = note.text?.length ? note.text : null
    const previewTake =
      note.take?.length && note.take !== previewText ? note.take : null
    const opened = wornTitle(note.openCount)
    const hasPreview = hasAttribution || title || previewText || previewTake

    // The row is not one big link: Show in PDF is its own link beside
    // the note link (nested anchors are invalid), the way the pin
    // button already sits beside it. Snippet and ideas keep linking
    // to the note, out of the tab order.
    return (
      <div className={'result-box' + wornClass(note.openCount)} key={'note-list-' + note._id}>
        <div className="result-box header">
          <Link to={`/note/${note._id}`} className="note-result-main" data-note-id={note._id}>
            <img src={note_img} />
            <span className="truncate">
              {hasAttribution ? (
                <>
                  <WorkCitationSpan
                    authors={authors}
                    workTitle={workTitle}
                    workID={workID}
                    spaceAfter={false}
                    plain={true}
                  />
                  {primaryContent ? ': ' : null}
                </>
              ) : null}
              {primaryContent}
              {fallback}
            </span>
          </Link>
          {this.props.semantic ? <span className="semantic-badge">~</span> : null}
          <PdfNoteChip anchors={note.pdfAnchors} />
          <PinButton
            type="note"
            id={note._id}
            label={labelText}
            href={`/note/${note._id}`}
            compact={true}
            className="pin-button-inline"
          />
        </div>
        {secondaryContent || ideas ? (
          <Link to={`/note/${note._id}`} className="note-result-more" tabIndex={-1}>
            {secondaryContent ? (
              <div className="result-box-snippet">{secondaryContent}</div>
            ) : null}
            {ideas ? (
              <div className="result-box-ideas">
                {ideas.map((i: any) => (
                  <span key={i._id} className="idea">{i.name}</span>
                ))}
              </div>
            ) : null}
          </Link>
        ) : null}
        {hasPreview ? (
          <div className="note-hover-preview" aria-hidden="true">
            {hasAttribution ? (
              <div className="note-hover-preview-citation">
                <WorkCitationSpan
                  authors={authors}
                  workTitle={workTitle}
                  workID={workID}
                  spaceAfter={false}
                  plain={true}
                />
              </div>
            ) : null}
            {title ? <div className="note-hover-preview-title">{title}</div> : null}
            {previewText ? (
              <div className="note-hover-preview-text">{previewText}</div>
            ) : null}
            {previewTake ? (
              <div className="note-hover-preview-take">{previewTake}</div>
            ) : null}
            {opened ? <div className="note-hover-preview-meta">{opened}</div> : null}
          </div>
        ) : null}
      </div>
    )
  }
}

export default NoteResult
