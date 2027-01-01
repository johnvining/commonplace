import React from 'react'
import { Link } from 'react-router'
import work_img from 'url:./icons/work.svg'
import PileListForItem from './PileListForItem'
import PinButton from './PinButton'
import { joinAuthorNames } from './authorsDisplay'
import { ageAtYear, formatYear, wornClass, wornTitle } from './utils'

class ResultWork extends React.Component<any, any> {
  state: any = {}

  render() {
    var work = this.props.work
    const authorAge = ageAtYear(this.props.authorBirthYear, work.year, this.props.authorDeathYear)
    var pilesToShow = this.props.work.piles
      ?.filter(
        (pile: any) =>
          pile.name?.includes('Location: ') ||
          pile.name?.includes('Status: ') ||
          pile.name?.includes('Piece: ') ||
          pile.name?.includes('Reading: '),
      )
      // On a pile's own page its tag would only repeat the page title.
      .filter((pile: any) => pile._id !== this.props.hidePileId)
      .sort((a: any, b: any) => (a.name > b.name ? 1 : b.name > a.name ? -1 : 0))

    // The row is not one big link: the pin and the pile tags are
    // their own controls beside the work link (nested anchors and
    // buttons inside an anchor break Cmd/Ctrl/middle-click), the
    // way NoteResult already lays its row out.
    return (
      <div className={'result-box' + wornClass(work.openCount)} title={wornTitle(work.openCount)}>
        <div className="result-box header">
          <Link to={`/work/${work._id}`} className="result-row-main">
            <img src={work_img} />
            <span>
              {work.authors?.length ? <>{joinAuthorNames(work.authors)},&nbsp;</> : null}
              <em>{work.name}</em>
              {work.original_name ? <span className="work-original-name"> ({work.original_name})</span> : null}
              {work.year ? <span className="result-year">{formatYear(work.year)}</span> : null}
              {work.year && authorAge !== null ? (
                <span className="result-author-age">· age {authorAge}</span>
              ) : null}
            </span>
          </Link>
          <PinButton
            type="work"
            id={work._id}
            label={work.name}
            href={`/work/${work._id}`}
            compact={true}
            className="pin-button-inline"
          />
        </div>
        {work.note_count || pilesToShow?.length || work.ideas?.length ? (
          // One wrapping line under the title: note count, then tags.
          <div className="result-meta">
            {work.note_count ? (
              <Link to={`/work/${work._id}`} tabIndex={-1} className="result-count">
                {work.note_count} {work.note_count === 1 ? 'note' : 'notes'}
              </Link>
            ) : null}
            <PileListForItem allowTabbing={false} piles={pilesToShow} />
            {work.ideas?.map((idea: any) => (
              <Link to={`/idea/${idea._id}`} tabIndex={-1} className="idea label" key={idea._id}>
                {idea.name}
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    )
  }
}

export default ResultWork
