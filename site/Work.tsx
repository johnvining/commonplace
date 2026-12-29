import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useKeyboardShortcuts, shortcuts } from './KeyboardContext'
import * as db from './Database'
import { titleWithNick } from './utils'
import * as constants from './constants'
import Autocomplete from './Autocomplete'
import NoteList from './NoteList'
import PileListForItem from './PileListForItem'
import YearSpan from './YearSpan'
import { useState, useEffect, useRef } from 'react'
import autosize from 'autosize'
import WorkCitationSpan from './WorkCitationSpan'
import { renderMarkdown } from './safeMarkdown'
import { useEntityKeyboardShortcuts } from './useEntityKeyboardShortcuts'
import { useEntityEditor } from './useEntityEditor'
import AuthorsChipList from './AuthorsChipList'
import PilesPillList from './PilesPillList'
import IdeasPillList from './IdeasPillList'
import ClickToCopyNick from './ClickToCopyNick'
import Missing, { isNotFound, whatBecameOf } from './Missing'
import ImageUploader from './ImageUploader'
import {
  TopLevelStandardButtonContainer,
  TopLevelStandardButton,
} from './TopLevelStandardButton'
import {
  TopLevelFormInput,
  TopLevelFormTextArea,
  TopLevelFormContainer,
} from './TopLevelFormItems'
import {
  TopLevelTitleContainer,
  TopLevelTitle,
  TopLevelPostButtonContent,
} from './TopLevelHeadings'
import { TopLevelStarButton } from './PinButton'
import ReadArticleLink from './ReadArticleLink'
import { WorkPdfsList, WorkPdfsAdd } from './WorkPdfs'
import { togglePinned } from './pinned'
import { isEditingFocus, publishIfChanged, useSilentPoll } from './silentRefresh'

function Work(props: any) {
  const { id = '' } = useParams()
  const [importMode, setImportMode] = useState(false)
  const [pendingImportText, setPendingImportText] = useState('')
  const [editPiles, setEditPiles] = useState(false)
  const [editIdeas, setEditIdeas] = useState(false)
  // TODO: Create pending object
  const editor = useEntityEditor(db.types.work, id, {
    name: '',
    original_name: '',
    url: '',
    year: '' as number | string,
    // Edited as author records; sent as ids.
    authors: [] as import('./authorsDisplay').AuthorLike[],
    // Credited apart from the authors (#358)
    editors: [] as import('./authorsDisplay').AuthorLike[],
    translators: [] as import('./authorsDisplay').AuthorLike[],
    summary: '',
    citation_information: '',
  })
  const { editing: edit, setEditing: setEdit, values: pending } = editor
  const [piles, setPiles] = useState<any[]>([])
  const [ideas, setIdeas] = useState<any[]>([])
  const [nick, setNick] = useState<any>()
  const [notesRefreshKey, setNotesRefreshKey] = useState(0)
  const [scans, setScans] = useState<any[]>([])
  const [workPdfs, setWorkPdfs] = useState<any[]>([])
  // Per-Note PDF anchors + linked counts from the Work payload;
  // pdfCount null until it loads, so no chip flashes either way.
  const [pdfAnchors, setPdfAnchors] = useState<Record<string, any[]>>({})
  const [pdfCount, setPdfCount] = useState<number | null>(null)
  const [pdfNoteCounts, setPdfNoteCounts] = useState<{ total: number; linked: number } | null>(null)
  const [pdfFilter, setPdfFilter] = useState<'all' | 'linked' | 'unlinked'>('all')
  const [outlet, setOutlet] = useState('')
  const [scansLoaded, setScansLoaded] = useState(false)
  // First paint is final (#641): header/piles/ideas, scans, and
  // PDFs arrive separately and insert above the note list, so
  // nothing paints until all three initial fetches have settled.
  // Silent polls never re-arm this gate.
  const [infoLoaded, setInfoLoaded] = useState(false)
  const [pdfsLoaded, setPdfsLoaded] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
  const scanParamHandled = useRef('')
  // Set when the work doesn't exist (#384)
  const [missing, setMissing] = useState<{ name?: string | null } | null>(null)
  const navigate = useNavigate()

  // Function to handle nick navigation

  // Function to process HTML string and convert nicks to links (including in code blocks)
  const processHtmlForNicks = (html: any) => {
    if (!html) return html
    // Match nick patterns: letter (n, w, i, p) followed by digits
    const nickPattern = /\b([nwipa]\d+)\b/g

    // Process the HTML string, replacing nicks with anchor tags
    // We need to handle both regular text and text inside code/pre tags
    return html.replace(nickPattern, (match: any) => {
      // Create an anchor tag with a special data attribute
      return `<a href="/${match}" data-nick="${match}" class="nick-link">${match}</a>`
    })
  }

  const fetchWorkInfo = (workId: any, silent = false) => {
    if (!silent) setMissing(null)
    Promise.all([
      db.getInfo(db.types.work, workId),
      db.getWorkNick(workId),
    ]).then(([infoResponse, nickResponse]) => {
      const work = infoResponse.data.data
      ;(silent ? editor.loadSilent : editor.load)({
        name: work.name,
        original_name: work.original_name ?? '',
        url: work.url ?? '',
        year: work.year ?? '',
        authors: Array.isArray(work.authors) ? work.authors : [],
        editors: Array.isArray(work.editors) ? work.editors : [],
        translators: Array.isArray(work.translators) ? work.translators : [],
        summary: work.summary ?? '',
        citation_information: work.citation_information ?? '',
      })
      if (silent) {
        publishIfChanged(setPiles, work.piles)
        publishIfChanged(setIdeas, work.ideas ?? [])
        publishIfChanged(setPdfAnchors, work.pdfAnchors ?? {})
        publishIfChanged(setPdfNoteCounts, work.pdfNoteCounts ?? null)
      } else {
        setPiles(work.piles)
        setIdeas(work.ideas ?? [])
        setPdfAnchors(work.pdfAnchors ?? {})
        setPdfNoteCounts(work.pdfNoteCounts ?? null)
      }
      setOutlet((prev) => (prev === (work.outlet ?? '') ? prev : work.outlet ?? ''))
      setPdfCount((prev) => {
        const next = typeof work.pdfCount === 'number' ? work.pdfCount : 0
        return prev === next ? prev : next
      })
      setNick(nickResponse.data.data.key)
    }).catch((error: any) => {
      if (!isNotFound(error)) return console.error(error)
      // Gone: follow a merge to the kept work, else say so (#384)
      whatBecameOf('work', workId).then(({ forwardTo, name }) => {
        if (forwardTo) navigate('/work/' + forwardTo, { replace: true })
        else setMissing({ name })
      })
    }).finally(() => setInfoLoaded(true))
  }

  useEffect(() => {
    setPdfFilter('all')
    setPdfCount(null)
    setPdfAnchors({})
    setPdfNoteCounts(null)
    setInfoLoaded(false)
    setPdfsLoaded(false)
    fetchWorkInfo(id)
  }, [id])

  // Silent auto-refresh (#530): header/piles/ideas/PDF state
  // publish only on change, never while editing the work, its
  // piles/ideas, or importing notes.
  useSilentPoll(async () => {
    if (edit || editPiles || editIdeas || importMode || isEditingFocus()) return
    fetchWorkInfo(id, true)
    loadWorkPdfs()
    db.getScansForWork(id)
      .then((res) => publishIfChanged(setScans, res.data.data ?? []))
      .catch(() => {})
  })

  useEffect(() => {
    if (!id) return
    setScansLoaded(false)
    db.getScansForWork(id)
      .then((res) => publishIfChanged(setScans, res.data.data ?? []))
      .catch(console.error)
      .finally(() => setScansLoaded(true))
  }, [id])

  // QuickBar `scan <work>` lands here with ?scan=1: resume the
  // in-progress review when there is one, else start a new scan
  // by opening the page picker. The param is consumed either way.
  useEffect(() => {
    if (searchParams.get('scan') !== '1') {
      scanParamHandled.current = ''
      return
    }
    if (!id || !scansLoaded) return
    if (scanParamHandled.current === id) return
    scanParamHandled.current = id
    setSearchParams({}, { replace: true })
    const inProgress = scans.find((s: any) => s.status !== 'done' || s.pendingDrafts > 0)
    if (inProgress) {
      navigate(`/work/${id}/scan/${inProgress._id}`)
    } else {
      document.getElementById('scanFileUploadInput')?.click()
    }
  }, [id, scansLoaded, scans, searchParams])

  useEffect(() => {
    if (id) db.recordOpened(db.types.work, id)
  }, [id])

  const loadWorkPdfs = () => {
    if (!id) return
    db.listPdfsForWork(id)
      .then((pdfs: any) => publishIfChanged(setWorkPdfs, pdfs))
      .catch(() => {})
      .finally(() => setPdfsLoaded(true))
  }

  useEffect(loadWorkPdfs, [id])

  const removeWorkPdf = async (pdf: any) => {
    if (
      !window.confirm(
        `Remove ${pdf.filename} from Commonplace? Highlight notes are kept.`,
      )
    ) {
      return
    }
    try {
      await db.deletePdf(pdf._id)
      setWorkPdfs((prev: any[]) => prev.filter((p: any) => p._id !== pdf._id))
      fetchWorkInfo(id)
    } catch {
      // Toasted by the Database interceptor.
    }
  }

  // Nick links in the summary are real links to /<nick>, which NickView
  // resolves. A plain click navigates in-app at once (modified clicks open
  // a tab), and hovering starts the lookup so it's usually done by then.
  useEffect(() => {
    const nickOf = (e: any) => e.target?.closest?.('.nick-link')?.dataset?.nick
    const handleNickLinkClick = (e: any) => {
      const nick = nickOf(e)
      if (!nick || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
      e.preventDefault()
      navigate('/' + nick)
    }
    const prefetchNick = (e: any) => {
      const nick = nickOf(e)
      if (nick) db.getNick(nick).catch(() => {})
    }
    document.addEventListener('click', handleNickLinkClick)
    document.addEventListener('mouseover', prefetchNick)
    return () => {
      document.removeEventListener('click', handleNickLinkClick)
      document.removeEventListener('mouseover', prefetchNick)
    }
  }, [navigate])

  useEffect(() => {
    if (edit) {
      // Use setTimeout to ensure the DOM has updated
      setTimeout(() => {
        const summaryElement = document.querySelector('#summary')
        if (summaryElement) {
          autosize(summaryElement)
        }
      }, 0)
    }
  }, [edit, pending.summary])

  const getListOfNotes = async (_index: any, page: number) => {
    var notesResponse
    await db
      .getNotesPageForEntity(db.types.work, id, page, {
        pdf: pdfFilter === 'all' ? undefined : pdfFilter,
      })
      .then((response: any) => {
        notesResponse = response
      })
      .catch((error: any) => {
        console.error(error)
      })

    return notesResponse
  }

  const deleteWork = async () => {
    if (!confirm(`Do you want to permanently delete '${pending.name}'?`)) {
      return
    }

    await db.deleteRecord(db.types.work, id)
    navigate('/')
  }

  const handleAcceptUpdates = () =>
    editor.save((v) => ({
      ...v,
      authors: v.authors.map((a) => a._id).filter(Boolean),
      editors: v.editors.map((a) => a._id).filter(Boolean),
      translators: v.translators.map((a) => a._id).filter(Boolean),
    }))

  const handleImport = async () => {
    let importText = pendingImportText
    setPendingImportText('')
    db.importNotesForWork(importText, id).then(() => {
      fetchWorkInfo(id)
      setImportMode(false)
    })
  }

  const handleNewPile = async (pile: any) => {
    db.addLinkToRecord(db.types.pile, pile, db.types.work, id).then(() => {
      fetchWorkInfo(id)
    })
  }

  const handleCreatePileAndAssign = (pileName: any) => {
    db.createAndLinkToRecord(db.types.pile, pileName, db.types.work, id).then(
      () => {
        fetchWorkInfo(id)
      },
    )
  }

  // Leaves any edit mode; an unsaved edit of the work's fields is dropped.
  const handleFinishEditing = async () => {
    editor.cancel()
    setEditPiles(false)
    setEditIdeas(false)
  }

  const handleNewIdea = (ideaId: any) => {
    db.addLinkToRecord(db.types.idea, ideaId, db.types.work, id).then(() => {
      fetchWorkInfo(id)
    })
  }

  const handleCreateIdeaAndAssign = (ideaName: any) => {
    db.createAndLinkToRecord(db.types.idea, ideaName, db.types.work, id).then(
      () => {
        fetchWorkInfo(id)
      },
    )
  }

  const handleIdeaRemove = (ideaId: any) => {
    db.removeFromRecord(db.types.idea, ideaId, db.types.work, id).then(() => {
      fetchWorkInfo(id)
    })
  }

  const handlePileRemove = async (pileId: any) => {
    db.removeFromRecord(db.types.pile, pileId, db.types.work, id).then(() => {
      fetchWorkInfo(id)
    })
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

  const createNotesForWorkFromImages = async (images: any, onProgress: any) => {
    if (!images?.length) {
      return
    }

    let completed = 0
    for (const image of images) {
      try {
        const response = await db.createNewNoteForWork(id)
        const noteId = response?.data?._id
        if (!noteId) {
          console.error('Create note response missing id', response)
          completed += 1
          if (onProgress) onProgress(completed, images.length)
          continue
        }
        // The upload reads the image into the note's text (auto OCR).
        await db.addImageToNote(noteId, image)
        completed += 1
        if (onProgress) onProgress(completed, images.length)
      } catch (error: any) {
        console.error('Error creating note from image', error)
        completed += 1
        if (onProgress) onProgress(completed, images.length)
      }
    }

    setNotesRefreshKey((prev: any) => prev + 1)
  }

  // Photographed pages → a scan batch. Extraction splits each page
  // into draft notes by its pencil marks; the review page works
  // through them before any notes exist.
  const createScanFromImages = async (images: any, onProgress: any) => {
    if (!images?.length) return
    const created = await db.createScanBatch(id)
    const batchId = created.data.data?._id
    if (!batchId) {
      console.error('Create scan response missing id', created)
      return
    }
    let completed = 0
    for (const image of images) {
      try {
        await db.addPageToScan(batchId, image)
      } catch (error: any) {
        console.error('Error adding page to scan', error)
      }
      completed += 1
      if (onProgress) onProgress(completed, images.length)
    }
    await db.extractScan(batchId)
    navigate(`/work/${id}/scan/${batchId}`)
  }

  const toggleStar = () => {
    if (!id) return
    togglePinned({
      type: 'work',
      id,
      label: pending.name,
      href: `/work/${id}`,
    })
  }

  // Section 3.1 & 3.2: Work page keyboard shortcuts
  useEntityKeyboardShortcuts({
    isEditing: edit || editPiles || editIdeas,
    onEdit: () => {
      setEdit(true)
      setEditPiles(false)
      setEditIdeas(false)
    },
    onSave: handleAcceptUpdates,
    onExitEdit: handleFinishEditing,
    onNewNote: createNoteForWork,
    onEditPiles: () => {
      setEdit(false)
      setEditIdeas(false)
      setEditPiles(true)
    },
    onJumpPile: () => {
      if (piles?.length) navigate('/pile/' + piles[0]._id)
    },
    onToggleStar: toggleStar,
    onEditIdeas: () => {
      setEdit(false)
      setEditPiles(false)
      setEditIdeas(true)
    },
    onDelete: deleteWork,
    onRead: () => navigate('/read/' + id),
    onImport: () => setImportMode(!importMode),
    onUploadImages: () =>
      (document.querySelector('.work-add-row input[type=file]') as HTMLInputElement | null)?.click(),
  })

  // Ctrl+Enter finishes an import, even while typing in its text box.
  useKeyboardShortcuts(constants.keyboardScopes.ENTITY_EDIT, (event: any) => {
    if (!importMode || !shortcuts.form.submit(event)) return false
    handleImport()
    return true
  })

  if (missing) {
    props.setPageTitle('Work does not exist')
    return <Missing type="work" name={missing.name} />
  }

  props.setPageTitle(titleWithNick(pending.name, nick))

  if (!(infoLoaded && scansLoaded && pdfsLoaded)) return null
  return (
    <>
      {edit ? (
        <TopLevelFormContainer>
          <TopLevelFormInput
            name="Title"
            id="title"
            autoFocus
            defaultValue={pending.name}
            onChange={(e: any) => {
              editor.set('name', e.target.value)
            }}
          />
          <TopLevelFormInput
            name="Original title (if Title is a translation)"
            id="originalTitle"
            defaultValue={pending.original_name}
            onChange={(e: any) => {
              editor.set('original_name', e.target.value)
            }}
          />
          <label htmlFor="add-author" className="top-level form-label">Authors</label>
          <AuthorsChipList
            value={pending.authors}
            onChange={(authors) => editor.set('authors', authors)}
            onExit={handleFinishEditing}
            inputId="add-author"
            dontAutofocus
          />
          <label htmlFor="add-editor" className="top-level form-label">Editors</label>
          <AuthorsChipList
            value={pending.editors}
            onChange={(editors) => editor.set('editors', editors)}
            onExit={handleFinishEditing}
            inputId="add-editor"
            dontAutofocus
          />
          <label htmlFor="add-translator" className="top-level form-label">Translators</label>
          <AuthorsChipList
            value={pending.translators}
            onChange={(translators) => editor.set('translators', translators)}
            onExit={handleFinishEditing}
            inputId="add-translator"
            dontAutofocus
          />
          <TopLevelFormInput
            name="Citation Information"
            id="citation-info"
            defaultValue={pending.citation_information}
            onChange={(e: any) => {
              editor.set('citation_information', e.target.value)
            }}
          />
          {/* TODO: Create a mode for smaller input */}
          <TopLevelFormInput
            name="URL"
            id="url"
            defaultValue={pending.url}
            onChange={(e: any) => {
              editor.set('url', e.target.value)
            }}
          />
          <TopLevelFormInput
            name="Year"
            id="year"
            defaultValue={pending.year}
            onChange={(e: any) => {
              editor.set('year', e.target.value)
            }}
          />
          <TopLevelFormTextArea
            name="Summary"
            id="summary"
            value={pending.summary}
            onChange={(e: any) => {
              editor.set('summary', e.target.value)
              autosize(document.querySelector('#summary') as HTMLElement)
            }}
          />
        </TopLevelFormContainer>
      ) : (
        <>
          <div className="entity-page-header work-page-header">
            <div className="entity-page-title">
              <WorkCitationSpan workTitle={pending.name} workID={null} />
            </div>
            {pending.original_name && (
              <div className="work-meta-line work-original-name">
                {pending.original_name}
              </div>
            )}
            {(pending.authors.length > 0 ||
              pending.editors.length > 0 ||
              pending.translators.length > 0 ||
              pending.year ||
              pending.url ||
              outlet ||
              nick) && (
              <div className="work-meta-line">
                {pending.authors.length > 0 && (
                  <span className="work-meta-item">
                    <WorkCitationSpan authors={pending.authors} />
                  </span>
                )}
                {pending.editors.length > 0 && (
                  <span className="work-meta-item">
                    Edited by <WorkCitationSpan authors={pending.editors} />
                  </span>
                )}
                {pending.translators.length > 0 && (
                  <span className="work-meta-item">
                    Translated by{' '}
                    <WorkCitationSpan authors={pending.translators} />
                  </span>
                )}
                {pending.year && (
                  <span className="work-meta-item">
                    <YearSpan year={pending.year} />
                  </span>
                )}
                {(pending.url || outlet) && (
                  <span className="work-meta-item">
                    {pending.url ? (
                      <a
                        className="work-meta-link"
                        href={pending.url}
                        title={pending.url}
                      >
                        {outlet || 'link'}
                      </a>
                    ) : (
                      outlet
                    )}
                  </span>
                )}
                {nick && (
                  <span className="work-meta-item work-meta-nick">
                    <ClickToCopyNick nick={nick} />
                  </span>
                )}
              </div>
            )}
            {editPiles ? (
              <div className="work-pills-edit">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <PilesPillList
                    value={piles ?? []}
                    onAddExisting={(pile) => handleNewPile(pile._id)}
                    onCreateNew={(name) => handleCreatePileAndAssign(name)}
                    onRemove={(id) => handlePileRemove(id)}
                    onExit={() => setEditPiles(false)}
                    inputId="work-work-pile"
                    compact
                  />
                </div>
                <TopLevelStandardButton name="Done" shortcut="Esc" onClick={handleFinishEditing} />
              </div>
            ) : editIdeas ? (
              <div className="work-pills-edit">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <IdeasPillList
                    value={ideas}
                    onAddExisting={(idea) => handleNewIdea(idea._id)}
                    onCreateNew={(name) => handleCreateIdeaAndAssign(name)}
                    onRemove={(ideaId) => handleIdeaRemove(ideaId)}
                    onExit={() => setEditIdeas(false)}
                    inputId="work-idea"
                  />
                </div>
                <TopLevelStandardButton name="Done" shortcut="Esc" onClick={handleFinishEditing} />
              </div>
            ) : (
              <div className="work-pills-line">
                {piles && piles.length > 0 && (
                  <PileListForItem piles={piles} allowTabbing={true} />
                )}
                {ideas.map((idea: any) => (
                  <Link to={'/idea/' + idea._id} key={idea._id} tabIndex={-1}>
                    <button className="idea label">{idea.name}</button>
                  </Link>
                ))}
                <button
                  className="work-quiet-action"
                  title="Piles (Ctrl+P)"
                  aria-keyshortcuts="Ctrl+P"
                  onClick={() => {
                    setEdit(false)
                    setEditIdeas(false)
                    setEditPiles(true)
                  }}
                >
                  Piles
                </button>
                <button
                  className="work-quiet-action"
                  title="Ideas (Ctrl+T)"
                  aria-keyshortcuts="Ctrl+T"
                  onClick={() => {
                    setEdit(false)
                    setEditPiles(false)
                    setEditIdeas(true)
                  }}
                >
                  Ideas
                </button>
              </div>
            )}
            <div className="work-action-row">
              <div className="work-reading-row">
                <ReadArticleLink workId={id} />
                {workPdfs.length === 1 && (
                  <Link
                    className="button compact"
                    to={`/pdf/${workPdfs[0]._id}`}
                    title={workPdfs[0].filename}
                  >
                    Read PDF
                  </Link>
                )}
                <TopLevelStandardButton
                  name="Read notes"
                  shortcut="r"
                  onClick={() => {
                    navigate('/read/' + id)
                  }}
                />
              </div>
              <div className="work-quiet-actions">
                <TopLevelStarButton
                  type="work"
                  id={id}
                  label={pending.name}
                  href={`/work/${id}`}
                />
                <button
                  className="work-quiet-action"
                  title="Edit (Ctrl+E)"
                  aria-keyshortcuts="Ctrl+E"
                  onClick={() => {
                    setEdit(true)
                    setEditPiles(false)
                    setEditIdeas(false)
                  }}
                >
                  Edit
                </button>
                <button
                  className="work-quiet-action"
                  title="Delete (#)"
                  aria-keyshortcuts="#"
                  onClick={deleteWork}
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
          {(pending.citation_information || pending.summary) && (
            <details className="work-summary-collapse">
              <summary>Summary</summary>
              <div className="work-summary-content">
                {pending.citation_information}
                {pending.citation_information && pending.summary && <br />}
                {pending.citation_information && pending.summary && <br />}
                <div
                  className="work-summary"
                  dangerouslySetInnerHTML={{
                    __html: processHtmlForNicks(renderMarkdown(pending.summary)),
                  }}
                />
              </div>
            </details>
          )}
        </>
      )}
      {edit && (
        <div style={{ marginBottom: '4px' }}>
          <TopLevelStandardButtonContainer>
            <TopLevelStandardButton name="Done" shortcut="Ctrl+A" position="left" onClick={handleAcceptUpdates} />
            <TopLevelStandardButton name="Cancel" shortcut="Esc" position="right" onClick={handleFinishEditing} />
          </TopLevelStandardButtonContainer>
        </div>
      )}
      {!edit && (
        <>
          <WorkPdfsList pdfs={workPdfs} onRemove={removeWorkPdf} />
          {scans.filter((s: any) => s.status !== 'done' || s.pendingDrafts > 0)
            .length > 0 && (
            <div className="scan-batches">
              {scans
                .filter((s: any) => s.status !== 'done' || s.pendingDrafts > 0)
                .map((s: any) => (
                  <Link key={s._id} to={`/work/${id}/scan/${s._id}`}>
                    <button className="button label">
                      Page scan — {s.pendingDrafts ?? 0} draft
                      {s.pendingDrafts === 1 ? '' : 's'} to review, {s.pageCount ?? 0}{' '}
                      page{s.pageCount === 1 ? '' : 's'}
                    </button>
                  </Link>
                ))}
            </div>
          )}
          <div className="work-add-row">
            <TopLevelStandardButton
              name="Add Note"
              shortcut="Ctrl+N"
              onClick={createNoteForWork}
            />
            <ImageUploader
              onImagesUpload={createNotesForWorkFromImages}
              allowMultiple={true}
              buttonClassName="button left-right"
              shortcut="Ctrl+U"
            />
            <ImageUploader
              onImagesUpload={createScanFromImages}
              allowMultiple={true}
              buttonClassName="button left-right"
              label="Scan Pages"
              inputId="scanFileUploadInput"
            />
            <TopLevelStandardButton
              name="Import"
              shortcut="i"
              onClick={() => {
                setImportMode(!importMode)
              }}
            />
            <WorkPdfsAdd workId={id} onUploaded={() => { loadWorkPdfs(); fetchWorkInfo(id) }} />
          </div>
        </>
      )}
      {importMode ? (
        <TopLevelFormContainer>
          <TopLevelFormTextArea
            name="Import Notes"
            id="import-text"
            value={pendingImportText}
            onChange={(e: any) => {
              setPendingImportText(e.target.value)
              autosize(document.querySelector('#import-text') as HTMLElement)
            }}
          />
          <TopLevelStandardButtonContainer>
            <TopLevelStandardButton name="Done" shortcut="Ctrl+Enter" onClick={handleImport} />
          </TopLevelStandardButtonContainer>
        </TopLevelFormContainer>
      ) : (
        <>
          {(pdfCount ?? 0) > 0 && pdfNoteCounts ? (
            <div className="work-pdf-filter" role="group" aria-label="Notes in PDF">
              {(
                [
                  ['all', 'All'],
                  ['linked', `In PDF (${pdfNoteCounts.linked})`],
                  ['unlinked', `Not in PDF (${pdfNoteCounts.total - pdfNoteCounts.linked})`],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  className={'button compact' + (pdfFilter === value ? ' work-pdf-filter-on' : '')}
                  aria-pressed={pdfFilter === value}
                  onClick={() => setPdfFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          <NoteList
            key={`work-${id}-${notesRefreshKey}-${pdfFilter}`}
            viewMode={props.viewMode}
            getListOfNotes={getListOfNotes}
            pageSize={constants.ENTITY_NOTES_PAGE_SIZE}
            hideCitation
            pdfAnchors={pdfAnchors}
            hasPdf={pdfCount !== null && pdfCount > 0}
          />
        </>
      )}
    </>
  )
}

export default Work
