import * as constants from './constants'
import * as db from './Database'
import { notePageTitle } from './utils'
import NoteList from './NoteList'
import RelatedNotes from './RelatedNotes'
import Missing, { whatBecameOf } from './Missing'
import { noteStatus } from './noteStatus'
import React from 'react'
import { useParams } from 'react-router'

function NoteView(props: any) {
  const { id = '', nick } = useParams()
  // As loaded, so "opened" is the visit before this one.
  const [note, setNote] = React.useState<any>(null)
  // Set when the note doesn't exist (#388)
  const [missing, setMissing] = React.useState<{ name?: string | null } | null>(null)
  React.useEffect(() => setMissing(null), [id, nick])
  // One counted open per note-page visit (#655): the loader below is
  // re-called by silent refresh and fetch retries, so remember which
  // note this visit already counted. A different note counts again.
  const openedForRef = React.useRef<string | null>(null)

  const getListOfOneNote = async () => {
    let notesResponse: any

    if (!id) {
      // Access by nick - use single request
      if (!nick) return null
      await db
        .getNoteByNick(nick)
        .then((response: any) => {
          notesResponse = response
        })
        .catch((error: any) => {
          console.error(error)
        })
    } else {
      // Access by ID - use existing method
      await db
        .getInfo(db.types.note, id)
        .then((response: any) => {
          notesResponse = response
        })
        .catch((error: any) => {
          console.error(error)
        })
    }

    const note = notesResponse?.data?.data?.[0]
    if (!note) {
      // Loaded, but no such note: say so, naming a deleted one (#388)
      if (notesResponse) {
        const { name } = id ? await whatBecameOf('note', id) : { name: null }
        setMissing({ name })
      }
      return notesResponse
    }
    setNote(note)

    // Count one open per visit: silent refresh and retries re-run
    // this loader, and the server also caps opens at one per day.
    if (openedForRef.current !== note._id) {
      openedForRef.current = note._id
      db.recordOpened(db.types.note, note._id)
    }

    props.setPageTitle(notePageTitle(note))

    return notesResponse
  }

  if (missing) {
    props.setPageTitle('Note does not exist')
    return <Missing type="note" name={missing.name} />
  }

  return (
    <>
      {note && <p className="note-status">{noteStatus(note)}</p>}
      <NoteList
        key={'note' + (id ?? nick)}
        viewMode={constants.view_modes.FULL}
        editFirst={props.edit}
        getListOfNotes={getListOfOneNote}
        fromNoteView={true}
        setPageTitle={props.setPageTitle}
      />
      {note && <RelatedNotes note={note} />}
    </>
  )
}

export default NoteView
