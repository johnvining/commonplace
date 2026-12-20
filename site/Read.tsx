import { useNavigate, useParams } from 'react-router'
import * as db from './Database'
import { titleWithNick } from './utils'
import { useState, useEffect } from 'react'
import YearUrlComboSpan from './YearUrlComboSpan'
import * as constants from './constants'
import ImageUploader from './ImageUploader'
import NoteList from './NoteList'
import WorkCitationSpan from './WorkCitationSpan'
import {
  TopLevelStandardButtonContainer,
  TopLevelStandardButton,
} from './TopLevelStandardButton'
import { TopLevelTitle, TopLevelTitleContainer } from './TopLevelHeadings'
import { useEntityKeyboardShortcuts } from './useEntityKeyboardShortcuts'
import ReadArticleLink from './ReadArticleLink'
import { useSilentPoll } from './silentRefresh'

function Read(props: any) {
  const { id = '' } = useParams()
  const [workTitle, setWorkTitle] = useState('')
  const [authorName, setAuthorName] = useState('')
  const [authorId, setAuthorId] = useState<any>(null)
  const [nick, setNick] = useState<any>()
  const [url, setUrl] = useState('')
  const [year, setYear] = useState('')
  const navigate = useNavigate()

  const fetchWorkInfo = (workId: any) => {
    Promise.all([
      db.getInfo(db.types.work, workId),
      db.getWorkNick(workId),
    ]).then(([infoResponse, nickResponse]) => {
      const work = infoResponse.data.data
      setWorkTitle(work.name)
      setAuthorName(work.authors?.[0]?.name)
      setAuthorId(work.authors?.[0]?._id)
      setUrl(work.url)
      setYear(work.year)
      setNick(nickResponse.data.data.key)
    }).catch((error: any) => {
      console.error(error)
    })
  }

  useEffect(() => {
    fetchWorkInfo(id)
  }, [id])

  // Silent auto-refresh (#530): header fields are primitives,
  // so unchanged values publish nothing; notes poll in the
  // shared list below.
  useSilentPoll(async () => {
    fetchWorkInfo(id)
  })

  useEffect(() => {
    if (id) db.recordOpened(db.types.work, id)
  }, [id])

  const getListOfNotes = async (_index: any, page: number) => {
    var notesResponse
    await db
      .getNotesPageForEntity(db.types.work, id, page, { reverse: true })
      .then((response: any) => {
        notesResponse = response
      })
      .catch((error: any) => {
        console.error(error)
      })

    return notesResponse
  }

  // One "Quick Photo Note" per image; the upload reads each image into its
  // note's text. Reload once at the end so the new notes show.
  const createNotesWithImagesForWork = async (images: any[], onProgress: any) => {
    let done = 0
    for (const image of images) {
      const now = new Date()
      const title =
        'Quick Photo Note — ' + now.toDateString() + ' ' + now.toLocaleTimeString('en-US')
      try {
        await db.createNewNoteWithImageForWork(id, image, title)
      } catch (error: any) {
        console.error('Error creating note from image', error)
      }
      done += 1
      if (onProgress) onProgress(done, images.length)
    }

    // TODO: Janky
    window.location.reload()
  }

  const createNoteForWork = async () => {
    try {
      const response = await db.createNewNoteForWork(id)
      const noteId = response?.data?._id
      if (!noteId) {
        console.error('Create note response missing id', response)
        return
      }
      navigate('/note/' + noteId + '/edit')
    } catch (error: any) {
      console.error('Error creating note', error)
    }
  }

  // Section 3.1 & 3.3: Read page keyboard shortcuts
  // Read page is a simplified view, so only Ctrl+N (new note) is needed
  useEntityKeyboardShortcuts({
    isEditing: false,
    onNewNote: createNoteForWork,
  })

  props.setPageTitle(titleWithNick(workTitle, nick))

  return (
    <>
      <TopLevelTitleContainer>
        <TopLevelTitle>
          <WorkCitationSpan
            authorName={authorName}
            authorID={authorId}
            workTitle={workTitle}
            workID={id}
            spaceAfter={year || url}
          />
          <YearUrlComboSpan year={year} url={url} />
        </TopLevelTitle>
      </TopLevelTitleContainer>
      <TopLevelStandardButtonContainer nick={nick}>
        <ReadArticleLink workId={id} />
        <TopLevelStandardButton name="Add Note" shortcut="Ctrl+N" onClick={createNoteForWork} />
        <ImageUploader
          onImagesUpload={createNotesWithImagesForWork}
          allowMultiple={true}
          buttonClassName="button left-right"
        />
      </TopLevelStandardButtonContainer>
      <NoteList
        key={'work' + id}
        viewMode={constants.view_modes.RESULT}
        getListOfNotes={getListOfNotes}
        pageSize={constants.ENTITY_NOTES_PAGE_SIZE}
      />
    </>
  )
}

export default Read
