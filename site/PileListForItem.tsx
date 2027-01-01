import { Link } from 'react-router'
import PileName, { splitPileName } from './PileName'

// A record's piles as tags that link to each pile. "Prefix: Name" piles
// show the prefix as a key (see PileName). Editing piles is PilesPillList's
// job. The tags are plain anchors with real hrefs, so Cmd/Ctrl/middle-
// click opens the pile (or the queue) in a background tab.
function PileListForItem(props: { piles?: any[]; allowTabbing?: boolean }) {
  const names = (props.piles ?? []).map((pile: any) => pile.name)
  const readingStatus = names.includes('Read Later')
    ? 'Unread'
    : names.includes('Read Later: Archive')
      ? 'Archived'
      : null
  return (
    <>
      {readingStatus ? (
        <Link
          className="pile label reading-status"
          to="/articles"
          tabIndex={!props.allowTabbing ? -1 : undefined}
        >
          {readingStatus}
        </Link>
      ) : null}
      {props.piles?.map((pile: any) => {
        const keyed = !!splitPileName(pile.name).pre
        return (
          <Link
            key={'/pile/' + pile._id}
            className={'pile label' + (keyed ? ' keyed' : '')}
            to={'/pile/' + pile._id}
            tabIndex={!props.allowTabbing ? -1 : undefined}
          >
            <PileName name={pile.name} />
          </Link>
        )
      })}
    </>
  )
}

export default PileListForItem
