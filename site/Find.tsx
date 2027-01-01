import * as constants from './constants'
import * as db from './Database'
import NoteList from './NoteList'
import NoteResult from './NoteResult'
import WorkList from './WorkList'
import IdeaList from './IdeaList'
import AuthorList from './AuthorList'
import PileList from './PileList'
import React from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useKeyboardShortcuts, shortcuts } from './KeyboardContext'
import { joinAuthorNames } from './authorsDisplay'
import work_img from 'url:./icons/work.svg'
import author_img from 'url:./icons/author.svg'
import idea_img from 'url:./icons/idea.svg'
import pile_img from 'url:./icons/stack.svg'
import PinButton from './PinButton'
import PdfPassageResult from './PdfPassageResult'
import left from 'url:./icons/left.svg'
import right from 'url:./icons/right.svg'
import {
  TopLevelStandardButtonContainer,
  TopLevelStandardButton,
} from './TopLevelStandardButton'
import {
  TopLevelSubTitle,
  TopLevelTitle,
  TopLevelTitleContainer,
} from './TopLevelHeadings'
import { formatYear, wornClass, wornTitle } from './utils'
import { publishIfChanged, useSilentPoll } from './silentRefresh'

function highlight(text: any, query: any) {
  if (!text || !query) return text
  const idx = text.toLowerCase().indexOf(query.toLowerCase())
  if (idx === -1) return text
  return (
    <>
      {text.slice(0, idx)}
      <mark className="search-highlight">{text.slice(idx, idx + query.length)}</mark>
      {text.slice(idx + query.length)}
    </>
  )
}

const PAGE_SIZE = 20


function UnifiedResult({ entry, query }: any) {
  const { type, item } = entry

  if (type === 'note') {
    return <NoteResult note={item} highlight={query} semantic={item._semantic} />
  }

  if (type === 'work') {
    return (
      <div className={'result-box' + wornClass(item.openCount)} title={wornTitle(item.openCount)}>
        <div className="result-box header">
          <Link to={`/work/${item._id}`} className="result-row-main">
            <img src={work_img} />
            <span className="truncate">
              {item.authors?.length ? <>{highlight(joinAuthorNames(item.authors), query)},&nbsp;</> : null}
              <em>{highlight(item.name, query)}</em>
              {item.year ? <span className="date">&nbsp;{formatYear(item.year)}</span> : null}
            </span>
          </Link>
          <PinButton type="work" id={item._id} label={item.name} href={`/work/${item._id}`} compact={true} className="pin-button-inline" />
        </div>
      </div>
    )
  }

  if (type === 'auth') {
    return (
      <div className="result-box">
        <div className="result-box header">
          <Link to={`/auth/${item._id}`} className="result-row-main">
            <img src={author_img} />
            <span className="truncate">{highlight(item.name, query)}</span>
          </Link>
          <PinButton type="auth" id={item._id} label={item.name} href={`/auth/${item._id}`} compact={true} className="pin-button-inline" />
        </div>
        {item.synonyms?.length ? (
          <Link to={`/auth/${item._id}`} tabIndex={-1} className="result-box content">Also: {item.synonyms.join('; ')}</Link>
        ) : null}
      </div>
    )
  }

  if (type === 'idea') {
    return (
      <div className="result-box">
        <div className="result-box header">
          <Link to={`/idea/${item._id}`} className="result-row-main">
            <img src={idea_img} />
            <span className="truncate">{highlight(item.name, query)}</span>
          </Link>
          <PinButton type="idea" id={item._id} label={item.name} href={`/idea/${item._id}`} compact={true} className="pin-button-inline" />
        </div>
      </div>
    )
  }

  if (type === 'pile') {
    return (
      <div className="result-box">
        <div className="result-box header">
          <Link to={`/pile/${item._id}`} className="result-row-main">
            <img src={pile_img} />
            <span className="truncate">{highlight(item.name, query)}</span>
          </Link>
          <PinButton type="pile" id={item._id} label={item.name} href={`/pile/${item._id}`} compact={true} className="pin-button-inline" />
        </div>
      </div>
    )
  }

  if (type === 'pdf') {
    return <PdfPassageResult item={item} query={query} />
  }

  return null
}

function Find(props: any) {
  const { search = '', category } = useParams()
  const [results, setResults] = React.useState<any>(null)
  const [page, setPage] = React.useState(1)
  const navigate = useNavigate()
  const resultsRef = React.useRef<HTMLDivElement>(null)

  // Results page keys: [ / ] page through results, v opens the notes
  // among them for tagging.
  useKeyboardShortcuts(constants.keyboardScopes.ENTITY_PAGE, (event: any) => {
    if (category || !results) return false
    const totalPages = Math.ceil(results.length / PAGE_SIZE)
    if (shortcuts.noteList.prevPage(event)) {
      setPage((p) => Math.max(1, p - 1))
      return true
    }
    if (shortcuts.noteList.nextPage(event)) {
      setPage((p) => Math.min(totalPages, p + 1))
      return true
    }
    if (shortcuts.entity.viewNotes(event) && results.some((r: any) => r.type === 'note')) {
      navigate('/find/' + encodeURIComponent(search) + '/notes')
      return true
    }
    return false
  })

  // Start keyboard work on the first result when results first
  // arrive or the page changes (#310). A silent-refresh publish
  // (#530) must not move focus back to the first result.
  const focusedPageRef = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (!results?.length) return
    const key = search + ':' + page
    if (focusedPageRef.current === key) return
    focusedPageRef.current = key
    const id = requestAnimationFrame(() => {
      resultsRef.current?.querySelector<HTMLElement>('a[href]')?.focus()
    })
    return () => cancelAnimationFrame(id)
  }, [results, page, search])

  React.useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller

    setResults(null)
    setPage(1)

    db.unifiedSearch(search, 50, signal)
      .then(res => { if (!signal.aborted) setResults(res.data.data) })
      .catch(() => { if (!signal.aborted) setResults([]) })

    return () => controller.abort()
  }, [search])

  // Silent auto-refresh (#530): unified results publish only
  // on change; page and focus stay where they are. Category
  // views poll through their shared lists.
  const searchRef = React.useRef(search)
  searchRef.current = search
  useSilentPoll(async () => {
    if (category || !results) return
    const asked = search
    const res = await db.unifiedSearch(asked, 50)
    // The search changed while this poll was in flight; its
    // results belong to the old query and must not paint.
    if (searchRef.current !== asked) return
    publishIfChanged(setResults, res.data.data)
  })

  // The notes from the unified search, as a normal note list, so they can
  // be selected and tagged together (#319). Same results as the main
  // search page, unlike the old $text search this view used before.
  const getListOfNotes = async () => {
    const res = await db.unifiedSearch(search, 200)
    const notes = (res.data.data ?? []).filter((r: any) => r.type === 'note').map((r: any) => r.item)
    return { data: { data: notes } }
  }
  const getListOfWorks = async () => db.getSuggestions(db.types.work, search, true)
  const getListOfIdeas = async () => db.getSuggestions(db.types.idea, search, true)
  const getListOfAuthors = async () => db.getSuggestions(db.types.auth, search, true)
  const getListOfPiles = async () => db.getSuggestions(db.types.pile, search, false)

  props.setPageTitle('Find: ' + search)

  // Category-specific full views
  if (category === 'notes') {
    // Tagging needs the select circles, so keep the chosen view when it
    // has them and use slim otherwise (#155).
    const tagViewMode = constants.compact_view_modes.includes(props.viewMode)
      ? props.viewMode
      : constants.view_modes.SLIM
    return (
      <div>
        <TopLevelTitleContainer>
          <TopLevelTitle>{search}</TopLevelTitle>
          <TopLevelSubTitle>Notes</TopLevelSubTitle>
        </TopLevelTitleContainer>
        <div className="search-tag-hint">
          Select notes (click the circles, or Select All), then add an idea,
          work, author or pile to all of them.
        </div>
        <NoteList
          key={'notes-all-' + search}
          viewMode={tagViewMode}
          getListOfNotes={getListOfNotes}
        />
      </div>
    )
  }
  if (category === 'work') {
    return (
      <div>
        <TopLevelTitleContainer>
          <TopLevelTitle>{search}</TopLevelTitle>
          <TopLevelSubTitle>Works</TopLevelSubTitle>
        </TopLevelTitleContainer>
        <WorkList key={'works-all-' + search} getListOfWorks={getListOfWorks} />
      </div>
    )
  }
  if (category === 'idea') {
    return (
      <div>
        <TopLevelTitleContainer>
          <TopLevelTitle>{search}</TopLevelTitle>
          <TopLevelSubTitle>Ideas</TopLevelSubTitle>
        </TopLevelTitleContainer>
        <IdeaList key={'ideas-all-' + search} getListOfIdeas={getListOfIdeas} />
      </div>
    )
  }
  if (category === 'auth') {
    return (
      <div>
        <TopLevelTitleContainer>
          <TopLevelTitle>{search}</TopLevelTitle>
          <TopLevelSubTitle>Authors</TopLevelSubTitle>
        </TopLevelTitleContainer>
        <AuthorList key={'authors-all-' + search} getListOfAuthors={getListOfAuthors} />
      </div>
    )
  }
  if (category === 'pile') {
    return (
      <div>
        <TopLevelTitleContainer>
          <TopLevelTitle>{search}</TopLevelTitle>
          <TopLevelSubTitle>Piles</TopLevelSubTitle>
        </TopLevelTitleContainer>
        <PileList key={'piles-all-' + search} getListOfPiles={getListOfPiles} />
      </div>
    )
  }

  // Main unified search page. One ranked list: the server weights
  // notes and actively highlighted material above raw PDF passages,
  // and relevant passages surface in the same list.
  const totalPages = results ? Math.ceil(results.length / PAGE_SIZE) : 0
  const pageItems = results ? results.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : []

  return (
    <div>
      <TopLevelTitleContainer>
        <TopLevelTitle>{search}</TopLevelTitle>
      </TopLevelTitleContainer>

      {results === null ? (
        <div className="search-loading-state">Loading...</div>
      ) : results.length === 0 ? (
        <div className="search-no-results">No results for "{search}"</div>
      ) : (
        <>
          {results.some((r: any) => r.type === 'note') ? (
            <TopLevelStandardButtonContainer>
              <TopLevelStandardButton
                name="Tag notes in these results"
                shortcut="v"
                href={'/find/' + encodeURIComponent(search) + '/notes'}
                onClick={() => navigate('/find/' + encodeURIComponent(search) + '/notes')}
              />
            </TopLevelStandardButtonContainer>
          ) : null}
          <div ref={resultsRef}>
            {pageItems.map((entry: any) => (
              <UnifiedResult key={entry.type + '-' + String(entry.item._id)} entry={entry} query={search} />
            ))}
          </div>

          {totalPages > 1 && (
            <TopLevelStandardButtonContainer>
              <TopLevelStandardButton
                position={page === 1 ? 'hidden' : 'left'}
                label="Previous page"
                shortcut="["
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page === 1}
              >
                <img src={left} />
              </TopLevelStandardButton>
              <TopLevelStandardButton
                position={page === totalPages ? 'right' : 'left-right'}
                label="Next page"
                shortcut="]"
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
              >
                <img src={right} />
              </TopLevelStandardButton>
            </TopLevelStandardButtonContainer>
          )}

        </>
      )}
    </div>
  )
}

export default Find
