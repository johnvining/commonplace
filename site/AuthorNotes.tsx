import { useNavigate, useParams } from 'react-router'
import * as db from './Database'
import * as constants from './constants'
import NoteList from './NoteList'
import { useState, useEffect } from 'react'
import {
  TopLevelStandardButtonContainer,
  TopLevelStandardButton,
} from './TopLevelStandardButton'
import {
  TopLevelSubTitle,
  TopLevelTitle,
  TopLevelTitleContainer,
} from './TopLevelHeadings'
import { useEntityKeyboardShortcuts } from './useEntityKeyboardShortcuts'

function AuthorNotes(props: any) {
  const { id = '' } = useParams()
  const [authorName, setAuthorName] = useState('')
  const navigate = useNavigate()

  const fetchAuthorInfo = (id: any) => {
    db.getInfo(db.types.auth, id)
      .then((response: any) => {
        setAuthorName(response.data.data.name)
      })
      .catch((error: any) => {
        console.error(error)
      })
  }

  const getAllNotesForAuthor = (_index: any, page: number) =>
    db.getAllNotesForAuthor(id, page)

  useEffect(() => {
    fetchAuthorInfo(id)
  }, [id])

  useEntityKeyboardShortcuts({ onBack: () => navigate(`/auth/${id}`) })

  props.setPageTitle(`${authorName} - Notes`)

  return (
    <div>
      <TopLevelTitleContainer>
        <TopLevelTitle>{authorName}</TopLevelTitle>
        <TopLevelSubTitle>Notes</TopLevelSubTitle>
      </TopLevelTitleContainer>

      <TopLevelStandardButtonContainer>
        <TopLevelStandardButton
          name="Back to Author"
          shortcut="b"
          href={`/auth/${id}`}
          onClick={() => navigate(`/auth/${id}`)}
        />
      </TopLevelStandardButtonContainer>

      <NoteList
        key={'all-author-notes-' + id}
        viewMode={props.viewMode}
        useGroupings={true}
        getListOfNotes={getAllNotesForAuthor}
        pageSize={constants.ENTITY_NOTES_PAGE_SIZE}
      />
    </div>
  )
}

export default AuthorNotes
