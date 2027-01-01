import { useNavigate, useParams } from 'react-router'
import PileName from './PileName'
import * as constants from './constants'
import * as db from './Database'
import Missing, { isNotFound, whatBecameOf } from './Missing'
import { titleWithNick } from './utils'
import NoteList from './NoteList'
import WorkList from './WorkList'
import YearSpan from './YearSpan'
import { useState, useEffect } from 'react'
import { Link } from 'react-router'
import { formatMinutes } from './Time'
import { useEntityKeyboardShortcuts } from './useEntityKeyboardShortcuts'
import { useEntityEditor } from './useEntityEditor'
import { isEditingFocus, useSilentPoll } from './silentRefresh'
import EntityOverview from './EntityOverview'
import autosize from 'autosize'
import ClickToCopyNick from './ClickToCopyNick'
import {
  TopLevelStandardButtonContainer,
  TopLevelStandardButton,
} from './TopLevelStandardButton'
import { TopLevelFormInput, TopLevelFormContainer, TopLevelFormTextArea } from './TopLevelFormItems'
import {
  TopLevelSubTitle,
  TopLevelTitle,
  TopLevelTitleContainer,
} from './TopLevelHeadings'
import { TopLevelStarButton } from './PinButton'
import { togglePinned } from './pinned'

function Pile(props: any) {
  const { id = '' } = useParams()
  const editor = useEntityEditor(db.types.pile, id, {
    name: '',
    start_year: '' as number | string,
    end_year: '' as number | string,
    text: '',
  })
  const { editing: edit, setEditing: setEdit, values: pending } = editor
  const [nick, setNick] = useState('')
  // Set when the pile doesn't exist (#387)
  const [missing, setMissing] = useState<{ name?: string | null } | null>(null)
  const [timeTotals, setTimeTotals] = useState<{
    reading: number
    writing: number
    total: number
    count: number
  } | null>(null)
  // First paint is final (#641): the header and time summary
  // insert above the works/note lists, and the works list inserts
  // above the note list, so nothing paints until the header and
  // time fetches settle, and the note list waits for the works.
  const [infoLoaded, setInfoLoaded] = useState(false)
  const [timeLoaded, setTimeLoaded] = useState(false)
  const [worksLoaded, setWorksLoaded] = useState(false)
  const navigate = useNavigate()

  const fetchPileInfo = (pileId: any, silent = false) => {
    if (!silent) setMissing(null)
    Promise.all([
      db.getInfo(db.types.pile, pileId),
      db.getPileNick(pileId),
    ]).then(([infoResponse, nickResponse]) => {
      const pile = infoResponse.data.data
      ;(silent ? editor.loadSilent : editor.load)({
        name: pile.name,
        start_year: pile.start_year ?? '',
        end_year: pile.end_year ?? '',
        text: pile.text ?? '',
      })
      setNick(nickResponse.data.data.key)
    }).catch((error: any) => {
      if (!isNotFound(error)) return console.error(error)
      // Gone: say so, with its name if its nick kept one (#387)
      whatBecameOf('pile', pileId).then(({ forwardTo, name }) => {
        if (forwardTo) navigate('/pile/' + forwardTo, { replace: true })
        else setMissing({ name })
      })
    }).finally(() => setInfoLoaded(true))
  }

  useEffect(() => {
    setInfoLoaded(false)
    setTimeLoaded(false)
    setWorksLoaded(false)
    fetchPileInfo(id)
  }, [id])

  // Silent auto-refresh (#530): header fields publish only on
  // change and never while editing (editor.loadSilent guards).
  useSilentPoll(async () => {
    if (edit || isEditingFocus()) return
    fetchPileInfo(id, true)
    db.getTimeEntries({ pile: id, limit: 1000 })
      .then((res: any) => {
        let reading = 0
        let writing = 0
        for (const e of res.data.data ?? []) {
          if (e.kind === 'reading') reading += e.minutes
          else if (e.kind === 'writing') writing += e.minutes
        }
        const next = {
          reading,
          writing,
          total: reading + writing,
          count: (res.data.data ?? []).length,
        }
        setTimeTotals((prev) =>
          prev &&
          prev.reading === next.reading &&
          prev.writing === next.writing &&
          prev.count === next.count
            ? prev
            : next
        )
      })
      .catch(() => {})
  })

  // Reading vs writing time logged against this pile, across all days.
  useEffect(() => {
    setTimeTotals(null)
    db.getTimeEntries({ pile: id, limit: 1000 })
      .then((res: any) => {
        let reading = 0
        let writing = 0
        for (const e of res.data.data ?? []) {
          if (e.kind === 'reading') reading += e.minutes
          else if (e.kind === 'writing') writing += e.minutes
        }
        setTimeTotals({
          reading,
          writing,
          total: reading + writing,
          count: (res.data.data ?? []).length,
        })
      })
      .catch(() => setTimeTotals(null))
      .finally(() => setTimeLoaded(true))
  }, [id])

  const handleDeletePile = async () => {
    if (!confirm(`Do you want to permanently delete '${pending.name}'?`)) {
      return
    }

    await db.deleteRecord(db.types.pile, id)
    navigate('/')
  }

  const getListOfNotes = async (_index: any, page: number) => {
    var notesResponse
    await db
      .getNotesPageForEntity(db.types.pile, id, page)
      .then((response: any) => {
        notesResponse = response
      })
      .catch((error: any) => {
        console.error(error)
      })

    return notesResponse
  }

  const getListOfWorks = async () => {
    var worksResponse
    await db
      .getRecordsWithFilter(db.types.work, db.types.pile, id)
      .then((response: any) => {
        worksResponse = response
      })
      .catch((error: any) => {
        console.error(error)
      })

    return worksResponse
  }

  const handleAcceptUpdates = () => editor.save()

  const createNoteForPile = async () => {
    try {
      const response = await db.createNewNoteFromTitle('')
      const noteId = response?.data?._id
      if (!noteId) {
        console.error('Create note response missing id', response)
        return
      }
      // Add the pile to the new note
      await db.addLinkToRecord(db.types.pile, id, db.types.note, noteId)
      navigate('/note/' + noteId + '/edit')
    } catch (error: any) {
      console.error('Error creating note for pile', error)
    }
  }

  const toggleStar = () => {
    if (!id) return
    togglePinned({
      type: 'pile',
      id,
      label: pending.name,
      href: `/pile/${id}`,
    })
  }

  // Section 3.1 & 3.4: Pile page keyboard shortcuts
  useEntityKeyboardShortcuts({
    isEditing: edit,
    onEdit: () => setEdit(true),
    onSave: handleAcceptUpdates,
    onExitEdit: editor.cancel,
    onNewNote: createNoteForPile,
    onToggleStar: toggleStar,
    onDelete: handleDeletePile,
    onViewNotes: () => navigate(props.showNotes ? '/pile/' + id : '/pile/' + id + '/notes'),
    onNarrow: () => navigate('/filter?piles=' + id),
  })

  if (missing) {
    props.setPageTitle('Pile does not exist')
    return <Missing type="pile" name={missing.name} />
  }

  props.setPageTitle(titleWithNick(pending.name, nick))
  if (!(infoLoaded && timeLoaded)) return null
  return (
    <div>
      {/* Header and Edit */}
      <div key="pile-information">
        {edit ? (
          <TopLevelFormContainer>
            <TopLevelFormInput
              name="Name"
              id="title"
              autoFocus
              defaultValue={pending.name}
              onChange={(e: any) => {
                editor.set('name', e.target.value)
              }}
            />
            <TopLevelFormInput
              name="Start Year"
              id="startYear"
              defaultValue={pending.start_year}
              onChange={(e: any) => {
                editor.set('start_year', e.target.value)
              }}
            />
            <TopLevelFormInput
              name="End Year"
              id="endYear"
              defaultValue={pending.end_year}
              onChange={(e: any) => {
                editor.set('end_year', e.target.value)
              }}
            />
            <TopLevelFormTextArea
              name="Overview"
              id="overview"
              value={pending.text}
              onChange={(e: any) => {
                editor.set('text', e.target.value)
                autosize(document.querySelector('#overview') as HTMLElement)
              }}
            />
            <TopLevelStandardButtonContainer>
              <TopLevelStandardButton name="Done" shortcut="Ctrl+A" position="left" onClick={handleAcceptUpdates} />
              <TopLevelStandardButton name="Cancel" shortcut="Esc" position="right" onClick={editor.cancel} />
            </TopLevelStandardButtonContainer>
          </TopLevelFormContainer>
        ) : (
          <div className="entity-page-header">
            <div className="entity-page-header-left">
              <div className="entity-page-title"><PileName name={pending.name} /></div>
              {(pending.start_year || pending.end_year) && (
                <div className="entity-page-byline">
                  {pending.start_year ? <YearSpan year={pending.start_year} /> : null}
                  {pending.start_year && pending.end_year ? ' • ' : null}
                  {pending.end_year ? <YearSpan year={pending.end_year} /> : null}
                </div>
              )}
              {nick && (
                <div className="entity-page-nick">
                  <ClickToCopyNick nick={nick} />
                </div>
              )}
            </div>
            <div className="entity-page-header-right">
              <TopLevelStandardButtonContainer className="top-level-toolbar">
                <TopLevelStarButton
                  type="pile"
                  id={id}
                  label={pending.name}
                  href={`/pile/${id}`}
                />
                <TopLevelStandardButton
                  name="Edit"
                  shortcut="Ctrl+E"
                  onClick={() => {
                    setEdit(true)
                  }}
                />
                {!props.showNotes ? (
                  <TopLevelStandardButton
                    name="View notes"
                    shortcut="v"
                    href={'/pile/' + id + '/notes'}
                    onClick={() => {
                      navigate('/pile/' + id + '/notes')
                    }}
                  />
                ) : (
                  <TopLevelStandardButton
                    name="View all"
                    shortcut="v"
                    href={'/pile/' + id}
                    onClick={() => {
                      navigate('/pile/' + id)
                    }}
                  />
                )}
                <TopLevelStandardButton name="Add Note" shortcut="Ctrl+N" onClick={createNoteForPile} />
                <TopLevelStandardButton
                  name="Narrow"
                  shortcut="f"
                  href={'/filter?piles=' + id}
                  onClick={() => navigate('/filter?piles=' + id)}
                />
                <TopLevelStandardButton
                  name="Timeline"
                  href={'/timeline?pile=' + id}
                  onClick={() => navigate('/timeline?pile=' + id)}
                />
                <TopLevelStandardButton
                  name="Delete"
                  shortcut="#"
                  onClick={handleDeletePile}
                />
              </TopLevelStandardButtonContainer>
            </div>
          </div>
        )}
      </div>

      {edit ? null : <EntityOverview text={pending.text} />}
      {edit || !timeTotals || !timeTotals.count ? null : (
        <div className="time-pile-summary">
          Time on this pile: {formatMinutes(timeTotals.reading)} reading +{' '}
          {formatMinutes(timeTotals.writing)} writing = {formatMinutes(timeTotals.total)} total
          {' '}({timeTotals.count} {timeTotals.count === 1 ? 'entry' : 'entries'})
          {' '}·{' '}
          <Link to={'/time?subject=' + encodeURIComponent('pile:' + id)}>Open in Time log</Link>
        </div>
      )}
      {/* Note and Work List */}
      {props.showNotes ? (
        <NoteList
          key={'noteList' + id}
          viewMode={props.viewMode}
          getListOfNotes={getListOfNotes}
          pageSize={constants.ENTITY_NOTES_PAGE_SIZE}
        />
      ) : (
        <>
          <WorkList key={'workList' + id} getListOfWorks={getListOfWorks} hidePileId={id} onLoaded={() => setWorksLoaded(true)} />
          {worksLoaded ? (
            <NoteList
              key={'noteList' + id}
              viewMode={constants.view_modes.RESULT}
              getListOfNotes={getListOfNotes}
              pageSize={constants.ENTITY_NOTES_PAGE_SIZE}
            />
          ) : null}
        </>
      )}
    </div>
  )
}

export default Pile
