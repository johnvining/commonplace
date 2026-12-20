import React from 'react'
import Note from './Note'
import NoteSlim from './NoteSlim'
import NoteGrid from './NoteGrid'
import NoteTile from './NoteTile'
import NoteResult from './NoteResult'
import * as db from './Database'
import { notePageTitle } from './utils'
import Autocomplete from './Autocomplete'
import * as constants from './constants'
import left from 'url:./icons/left.svg'
import right from 'url:./icons/right.svg'
import autosize from 'autosize'
import {
  TopLevelStandardButtonContainer,
  TopLevelStandardButton,
} from './TopLevelStandardButton'
import { useKeyboardShortcuts, shortcuts } from './KeyboardContext'
import { useNavigate } from 'react-router'
import { isEditingFocus, sameData, startSilentPoll } from './silentRefresh'

// The views that select notes with circles and share one set of props
// (see NoteCompactParts; constants.compact_view_modes lists the same
// modes); the others are full (Note) and result.
const COMPACT_VIEWS: Record<number, React.ComponentType<any>> = {
  [constants.view_modes.SLIM]: NoteSlim,
  [constants.view_modes.GRID]: NoteGrid,
  [constants.view_modes.TILE]: NoteTile,
}

class NoteList extends React.Component<any, any> {
  _imageObserver: IntersectionObserver | null = null
  _stopSilentPoll: (() => void) | null = null
  state: any = {
    focusType: constants.note_modes.NO_SELECTION,
    selectedNote: '',
    notes: undefined,
    selectedArray: [],
    deleted: [],
    anchorIndex: 0,
    lastTouchedIndex: 0,
    useGridView: 1,
    page: 1,
    pageLoading: false,
    // Set when the first page couldn't be fetched
    loadFailed: false,
    // Set when an open-ended list turned out to have no next page.
    atEnd: false,
    // Full match count when the list endpoint reports one (entity pages);
    // null for lists that don't, which keep open-ended paging.
    total: null,
  }

  getActiveNoteId(event: any) {
    const target = event?.target || document.activeElement
    if (!target || typeof target.closest !== 'function') return null
    const noteElement = target.closest('[data-note-id]')
    return noteElement?.dataset?.noteId || null
  }

  // Most getListOfNotes implementations log a failed request and resolve
  // undefined. Try twice, then show an error with a retry button rather
  // than "Loading..." forever (#353).
  async fetchPage(page: number) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await this.props.getListOfNotes(this.props.index, page)
        if (response?.data) return response
      } catch (error) {
        console.error(error)
      }
    }
    return null
  }

  componentDidMount() {
    this.loadFirstPage()
    // Silent auto-refresh (#530): re-fetch the current page on
    // the shared poll; publish only on change (below).
    this._stopSilentPoll = startSilentPoll(() => this.silentRefreshPage())
  }

  // One silent poll cycle. Never touches loading/selection/
  // focus state: an unchanged page publishes nothing at all,
  // and a changed page keeps the selected note, the multi-
  // select set (remapped by id), and locally loaded image
  // URLs. Skipped while editing, bulk-acting, paging, or
  // while the focused note would disappear from under the
  // keyboard (that cycle is deferred, not forced).
  async silentRefreshPage() {
    const { notes, page, pageLoading, focusType, deleted, addSomething } =
      this.state
    if (!notes || pageLoading || addSomething) return
    if (deleted?.length) return
    if (
      [
        constants.note_modes.EDIT,
        constants.note_modes.EDIT_IDEAS,
        constants.note_modes.EDIT_PILES,
        constants.note_modes.EDIT_LINKS,
      ].includes(focusType)
    ) {
      return
    }
    if (isEditingFocus()) return
    let response: any
    try {
      response = await this.props.getListOfNotes(this.props.index, page)
    } catch {
      return
    }
    if (!response?.data) return
    // The page may have changed while the fetch was in flight.
    if (this.state.page !== page || !this.state.notes) return
    const fresh: any[] = response.data.data ?? []
    const total = db.notePageTotal(response)
    const stripLocal = (list: any[]) =>
      list.map((note: any) => {
        const { imageUrls, ...rest } = note
        return rest
      })
    if (
      sameData(stripLocal(this.state.notes), stripLocal(fresh)) &&
      sameData(this.state.total, total)
    ) {
      return
    }
    const freshIds = new Set(fresh.map((n: any) => n._id))
    const focusedId =
      (document.activeElement as HTMLElement | null)?.closest?.(
        '[data-note-id]'
      )?.getAttribute('data-note-id') ?? null
    if (focusedId && !freshIds.has(focusedId)) return
    const byId = new Map<string, any>(this.state.notes.map((n: any) => [n._id, n]))
    const merged = fresh.map((n: any) => {
      const prev = byId.get(n._id)
      return prev?.imageUrls ? { ...n, imageUrls: prev.imageUrls } : n
    })
    const selectedIds = new Set(
      this.state.notes
        .filter((_: any, i: number) => this.state.selectedArray[i])
        .map((n: any) => n._id)
    )
    const anchorId = this.state.notes[this.state.anchorIndex]?._id
    const anchorIndex = Math.max(
      0,
      merged.findIndex((n: any) => n._id === anchorId)
    )
    this.setState(
      {
        notes: merged,
        total,
        selectedArray: merged.map((n: any) => selectedIds.has(n._id)),
        anchorIndex,
        selectedNote: freshIds.has(this.state.selectedNote)
          ? this.state.selectedNote
          : '',
      },
      () => this.setupImageObserver()
    )
  }

  async loadFirstPage() {
    this.setState({ loadFailed: false })
    const response = await this.fetchPage(this.state.page)
    if (!response) {
      this.setState({ loadFailed: true })
      return
    }

    this.setState(
      {
        notes: response.data.data ?? [],
        total: db.notePageTotal(response),
      },
      () => {
        this.setupImageObserver()
        this.clearSelection()
        this.focusFirstNote()

        const firstNoteId = this.state.notes?.[0]?._id
        if (!firstNoteId) {
          return
        }

        if (this.props.editFirst) {
          this.setNoteMode(firstNoteId, constants.note_modes.EDIT)
          autosize(document.querySelector('#text') as HTMLElement)
          autosize(document.querySelector('#take') as HTMLElement)
          return
        }

        // Every list starts with a note selected, so j/k, Enter and note
        // shortcuts work right away (#310).
        this.selectFirstNote()
      }
    )
  }

  // Section 4: Note List keyboard shortcuts - called from wrapper
  handleKeyboardShortcut(event: any) {
    // [ and ] page in any view that shows the pager.
    if ((shortcuts.noteList.prevPage(event) || shortcuts.noteList.nextPage(event)) && this.pages()) {
      const forward = shortcuts.noteList.nextPage(event)
      const last = this.lastPage()
      if (this.state.pageLoading) return true
      if (forward && !this.state.atEnd && (last === null || this.state.page < last)) this.incPage()
      if (!forward && this.state.page > 1) this.decPage()
      return true
    }

    // Slim, grid and tile views: select notes and act on the selection,
    // matching the buttons in the bar above the list.
    if (
      this.props.viewMode !== constants.view_modes.FULL &&
      this.props.viewMode !== constants.view_modes.RESULT
    ) {
      return this.handleSelectionShortcut(event)
    }

    // Only handle shortcuts in Full view mode
    if (this.props.viewMode !== constants.view_modes.FULL) {
      return false
    }

    if (
      [
        constants.note_modes.EDIT,
        constants.note_modes.EDIT_IDEAS,
        constants.note_modes.EDIT_PILES,
        constants.note_modes.EDIT_LINKS,
      ].includes(this.state.focusType)
    ) {
      return false
    }

    // Section 4.2: Quick Edit shortcuts (Ctrl+key)
    if (event.ctrlKey) {
      if (
        this.state.focusType !== constants.note_modes.SELECTED ||
        !this.state.selectedNote
      ) {
        return false
      }

      const activeNoteId = this.state.selectedNote
      switch (event.keyCode) {
        case constants.keyCodes.edit:
          this.setNoteMode(activeNoteId, constants.note_modes.EDIT)
          autosize(document.querySelector('#text') as HTMLElement)
          autosize(document.querySelector('#take') as HTMLElement)
          return true
        case constants.keyCodes.ideas:
          this.setNoteMode(activeNoteId, constants.note_modes.EDIT_IDEAS)
          return true
        case constants.keyCodes.piles: {
          // Ctrl+P jumps to the note's first pile (plain p edits
          // piles — SHORTCUT_SYSTEM §6, #457)
          const note = (this.state.notes ?? []).find(
            (n: any) => n._id === activeNoteId
          )
          const pileId = note?.piles?.[0]?._id ?? note?.piles?.[0]?.id
          if (pileId && this.props.navigate) {
            this.props.navigate('/pile/' + pileId)
            return true
          }
          return false
        }
      }
    }

    // Section 4.1: Moving through the list (j/k), opening (o), editing (e)
    if (shortcuts.noteList.next(event) || shortcuts.noteList.prev(event)) {
      return this.moveSelection(shortcuts.noteList.next(event) ? 1 : -1, event)
    }

    const currentId = this.getActiveNoteId(event) || this.state.selectedNote
    if (shortcuts.noteList.open(event) && currentId && this.props.navigate) {
      this.props.navigate('/note/' + currentId)
      return true
    }
    if (shortcuts.noteList.editKey(event) && currentId) {
      this.setNoteMode(currentId, constants.note_modes.EDIT)
      return true
    }
    // Plain p edits the focused note's piles (#457)
    if (shortcuts.noteList.editPiles(event) && currentId) {
      this.setNoteMode(currentId, constants.note_modes.EDIT_PILES)
      return true
    }

    // Section 4.1: Selection shortcuts. Enter selects the focused note;
    // Enter on the note that's already selected opens it (like o). Links
    // and buttons inside a note keep their own Enter.
    if (shortcuts.noteList.select(event)) {
      if ((event.target as HTMLElement)?.closest?.('a, button')) return false
      let activeNoteId = this.getActiveNoteId(event) || this.state.selectedNote
      if (!activeNoteId && this.state.notes?.length) {
        activeNoteId = this.state.notes[0]._id
      }
      const alreadySelected =
        activeNoteId === this.state.selectedNote &&
        this.state.focusType === constants.note_modes.SELECTED
      if (alreadySelected && this.props.navigate && !this.props.fromNoteView) {
        this.props.navigate('/note/' + activeNoteId)
        return true
      }
      if (activeNoteId) {
        this.setNoteMode(activeNoteId, constants.note_modes.SELECTED)
        return true
      }
    }

    // Only claim Escape when there's a selection to clear; otherwise let
    // it through, e.g. to close the entity editor on an idea or work page.
    const hasSelection =
      this.state.selectedNote || this.state.selectedArray.some((x: any) => x)
    if (shortcuts.noteList.deselect(event) && hasSelection) {
      if (this.state.selectedNote) {
        var divToFocus = document.getElementById(this.state.selectedNote)
        if (divToFocus) divToFocus.focus()
      }
      this.setNoteMode('', constants.note_modes.NO_SELECTION)
      this.setState({ selectedArray: [] })
      return true
    }

    return false
  }

  // x toggles the focused note, * selects all or none; with notes
  // selected, the bar's actions: # delete, Ctrl+T idea, w work, @ author,
  // p pile, Ctrl+R OCR, Ctrl+S suggest titles, y copy list, Esc clear.
  handleSelectionShortcut(event: any) {
    if (this.state.addSomething) return false
    const anySelected = this.state.selectedArray.some((x: any) => x)
    if (shortcuts.noteList.toggleSelect(event)) {
      const id = this.getActiveNoteId(event)
      const index = (this.state.notes ?? []).findIndex((note: any) => note._id == id)
      if (index === -1) return false
      this.markChecked(index)
      return true
    }
    if (shortcuts.noteList.selectAll(event)) {
      anySelected ? this.clearSelection() : this.selectAll()
      return true
    }
    if (!anySelected) return false
    const add = (toAdd: string) => this.setState({ addSomething: true, toAdd })
    const actions: [(e: KeyboardEvent) => boolean, () => unknown][] = [
      [shortcuts.noteList.deleteSelected, () => this.delete()],
      [shortcuts.noteList.addIdea, () => add(db.types.idea)],
      [shortcuts.noteList.addWork, () => add(db.types.work)],
      [shortcuts.noteList.addAuthor, () => add(db.types.auth)],
      [shortcuts.noteList.addPile, () => add(db.types.pile)],
      [shortcuts.noteList.ocrSelected, () => this.bulkOcr()],
      [shortcuts.noteList.suggestSelected, () => this.bulkSuggestTitles()],
      [shortcuts.noteList.copySelected, () => this.bulkExportToMarkdown()],
      [shortcuts.noteList.deselect, () => this.clearSelection()],
    ]
    for (const [matches, run] of actions) {
      if (matches(event)) {
        run()
        return true
      }
    }
    return false
  }

  // Select the note `step` away from the current one (or the first note,
  // if none is current). Past either end of the page, move to the next or
  // previous page; at the very ends, return false so the key falls through.
  moveSelection(step: number, event: any) {
    const notes = this.state.notes ?? []
    if (!notes.length) return false
    const currentId = this.getActiveNoteId(event) || this.state.selectedNote
    const index = notes.findIndex((note: any) => note._id == currentId)
    const next = index === -1 ? 0 : index + step
    if (next >= notes.length) {
      const last = this.lastPage()
      if (!this.pages() || this.state.pageLoading || this.state.atEnd || (last !== null && this.state.page >= last)) return false
      this.goToPage(this.state.page + 1, 'first')
      return true
    }
    if (next < 0) {
      if (!this.pages() || this.state.pageLoading || this.state.page <= 1) return false
      this.goToPage(this.state.page - 1, 'last')
      return true
    }
    this.setNoteMode(notes[next]._id, constants.note_modes.SELECTED)
    return true
  }

  // Lists that only ever have one page of their own: flip, a note's page.
  pages() {
    return !this.props.noPaging && !this.props.fromNoteView
  }

  // The last page when the list reports a total; null when open-ended.
  lastPage(): number | null {
    return this.state.total === null || !this.props.pageSize
      ? null
      : Math.max(1, Math.ceil(this.state.total / this.props.pageSize))
  }

  incPage() {
    return this.goToPage(this.state.page + 1)
  }

  decPage() {
    return this.goToPage(this.state.page - 1)
  }

  // Load `page`; then select its first or last note if asked (j/k paging),
  // or else its first note. Returns false, staying
  // put, when an open-ended list has no further page.
  async goToPage(page: number, selectAt: 'first' | 'last' | null = null) {
    this.setState({ pageLoading: true })
    const response = await this.fetchPage(page)
    if (!response) {
      this.setState({ pageLoading: false })
      return false
    }
    const notes = response.data.data ?? []
    if (!notes.length && page > this.state.page) {
      this.setState({ pageLoading: false, atEnd: true })
      return false
    }
    window.scrollTo({ top: 0, behavior: 'instant' })
    this.setState(
      {
        notes,
        total: db.notePageTotal(response),
        page,
        atEnd: false,
        selectedArray: [],
        selectedNote: '',
        focusType: constants.note_modes.NO_SELECTION,
        pageLoading: false,
      },
      () => {
        this.setupImageObserver()
        const target = selectAt === 'last' ? notes[notes.length - 1] : selectAt === 'first' ? notes[0] : null
        if (target) this.setNoteMode(target._id, constants.note_modes.SELECTED)
        else this.selectFirstNote()
      }
    )
    this.focusFirstNote()
    return true
  }

  // Select the first note (only Full view has a selected note).
  selectFirstNote() {
    const firstNoteId = this.state.notes?.[0]?._id
    if (!firstNoteId) return
    if (this.props.viewMode != constants.view_modes.FULL) return
    this.setNoteMode(firstNoteId, constants.note_modes.SELECTED)
  }

  focusFirstNote() {
    const firstNoteId = this.state.notes?.[0]?._id
    if (!firstNoteId) {
      return
    }
    // Every note view marks its focusable element with data-note-id, so
    // the first Tab moves on to the second note in any view.
    requestAnimationFrame(() => {
      const element = document.querySelector(
        `[data-note-id="${firstNoteId}"]`
      ) as HTMLElement | null
      if (element) {
        element.focus()
      }
    })
  }

  async refetchNoteAtIndex(index: any) {
    var notes = this.state.notes
    const response = await db.getInfo(db.types.note, notes[index]._id)
    var note = response.data.data[0]
    note.imageUrls = this.state.notes[index].imageUrls
    notes[index] = note
    this.setState({ notes: notes })

    if (this.props.fromNoteView) {
      this.props.setPageTitle(notePageTitle(notes[0]))
    }
  }

  componentDidUpdate(prevProps: any) {
    // A different view renders different elements; watch the new ones.
    if (prevProps.viewMode !== this.props.viewMode && this.state.notes) {
      this.setupImageObserver()
      // Switching into Full keeps a selected note, or else selects the first.
      if (!this.state.selectedNote) this.selectFirstNote()
    }
  }

  setupImageObserver() {
    if (this._imageObserver) {
      this._imageObserver.disconnect()
    }
    this._imageObserver = new IntersectionObserver(
      (entries: any) => {
        entries.forEach((entry: any) => {
          if (entry.isIntersecting) {
            const index = parseInt((entry.target as HTMLElement).dataset.noteIndex || '', 10)
            if (!isNaN(index)) {
              this.getImagesForNoteAtIndex(index, false)
              this._imageObserver?.unobserve(entry.target)
            }
          }
        })
      },
      { rootMargin: '200px' }
    )
    // Full notes carry their id; every view (tile, grid, slim) marks its
    // note with data-note-id, so fall back to that.
    this.state.notes.forEach((note: any, index: number) => {
      const el =
        document.getElementById(note._id) ??
        (document.querySelector(`[data-note-id="${note._id}"]`) as HTMLElement | null)
      if (el) {
        el.dataset.noteIndex = String(index)
        this._imageObserver?.observe(el)
      }
    })
  }


  async getImagesForNoteAtIndex(index: any, refetch: any) {
    if (refetch) {
      // Need to refetch so we have the correct number of images to fetch
      await this.refetchNoteAtIndex(index)
    }

    var notes = this.state.notes
    var noteAtIndex = notes?.[index]
    if (!noteAtIndex) return
    var numberImages = noteAtIndex.images?.length

    if (numberImages == 0) return

    const noteId = noteAtIndex._id
    const imagePromises: Array<Promise<{ data: Blob } | null>> = []
    for (let i = 1; i <= numberImages; i++) {
      imagePromises.push(
        db.getImagesForNote(noteId, i).catch((error: any) => {
          if (error?.response?.status !== 404) {
            console.error('Error fetching image', error)
          }
          return null
        })
      )
    }

    await Promise.all(imagePromises).then((responses: any) => {
      const imagesArray: string[] = []
      responses.forEach((response: any) => {
        if (response?.data) {
          imagesArray.push(URL.createObjectURL(response.data))
        }
      })
      // Use the updater form: several notes load at once, and each
      // completion must build on the latest state, not the array this
      // call captured when it started. Otherwise the last one to
      // finish wipes the images the earlier ones loaded.
      this.setState((prevState: any) => {
        const prevNotes = prevState.notes
        const prevIndex = prevNotes.findIndex((n: any) => n._id === noteId)
        if (prevIndex === -1) {
          for (const u of imagesArray) URL.revokeObjectURL(u)
          return null
        }
        const prevNote = prevNotes[prevIndex]
        // Revoke the previous batch's URLs before overwriting — blob URLs hold
        // refs to the underlying Blob forever otherwise.
        if (Array.isArray(prevNote.imageUrls)) {
          for (const u of prevNote.imageUrls) URL.revokeObjectURL(u)
        }
        // Copy the note and the array: NoteTile is a PureComponent, so
        // mutating the same note object in the same array never re-renders
        // and the tile keeps its empty image space.
        const updatedNote = { ...prevNote, imageUrls: imagesArray }
        const updatedNotes = [...prevNotes]
        updatedNotes[prevIndex] = updatedNote
        return { notes: updatedNotes }
      })
    })
  }

  componentWillUnmount() {
    this._stopSilentPoll?.()
    if (this._imageObserver) this._imageObserver.disconnect()
    for (const note of this.state.notes ?? []) {
      if (Array.isArray(note.imageUrls)) {
        for (const u of note.imageUrls) URL.revokeObjectURL(u)
      }
    }
  }

  setNoteMode(noteId: any, mode: any) {
    this.setState(
      {
        selectedNote: noteId,
        focusType: mode,
      },
      () => {
        if (mode === constants.note_modes.EDIT) {
          requestAnimationFrame(() => {
            const textArea = document.querySelector('#text')
            const takeArea = document.querySelector('#take')
            if (textArea) autosize(textArea)
            if (takeArea) autosize(takeArea)
          })
        }

        if (mode === constants.note_modes.SELECTED) {
          requestAnimationFrame(() => {
            const divToFocus = document.getElementById(noteId)
            if (divToFocus) divToFocus.focus()
          })
        }
      }
    )
  }

  clearSelection() {
    const tempSelectedArray: boolean[] = []
    for (let i = 0; i < this.state.notes.length; i++) {
      tempSelectedArray[i] = false
    }
    this.setState({ selectedArray: tempSelectedArray, anchorIndex: 0 })
  }

  // Arrow functions so the compact views get the same function each
  // render and can skip re-rendering.
  markChecked = (noteIndex: any) => {
    const tempSelectedArray = [...this.state.selectedArray]
    tempSelectedArray[noteIndex] = !tempSelectedArray[noteIndex]
    this.setState({ selectedArray: tempSelectedArray, anchorIndex: noteIndex })
  }

  markShiftChecked = (noteIndex: any) => {
    const tempSelectedArray = [...this.state.selectedArray]
    if (noteIndex > this.state.anchorIndex) {
      if (noteIndex > this.state.lastTouchedIndex) {
        for (let i = this.state.anchorIndex; i <= noteIndex; i++) {
          tempSelectedArray[i] = true
        }
      } else {
        for (let i = noteIndex; i <= this.state.lastTouchedIndex; i++) {
          tempSelectedArray[i] = false
        }
      }
    } else {
      // TODO: Support selecting above the anchor
    }

    this.setState({
      selectedArray: tempSelectedArray,
      lastTouchedIndex: noteIndex,
    })
  }

  selectAll() {
    const selected: boolean[] = []
    for (let i = 0; i < this.state.notes.length; i++) {
      selected[i] = true
    }
    this.setState({ selectedArray: selected })
  }

  getSelectedIndices() {
    const selectedIndices: number[] = []
    for (let i = 0; i < this.state.selectedArray.length; i++) {
      if (this.state.selectedArray[i]) {
        selectedIndices.push(i)
      }
    }

    return selectedIndices
  }

  delete() {
    let indicesToBeDeleted = this.getSelectedIndices()

    if (
      !confirm(
        `Do you want to permanently delete ${indicesToBeDeleted.length} notes?`
      )
    ) {
      return
    }

    for (var i = 0; i < indicesToBeDeleted.length; i++) {
      var noteId = this.state.notes[indicesToBeDeleted[i]]._id
      db.deleteRecord(db.types.note, noteId)
    }

    this.setState({ deleted: indicesToBeDeleted })
    this.clearSelection()
  }

  handleAddNew(idToAdd: any) {
    var linkType = this.state.toAdd

    let indicesToBeModified = this.getSelectedIndices()
    for (let i = 0; i < indicesToBeModified.length; i++) {
      var noteId = this.state.notes[indicesToBeModified[i]]._id
      db.addLinkToRecord(linkType, idToAdd, db.types.note, noteId).then(
        (response: any) => {
          const tempNotes = this.state.notes
          const note = response.data.data
          tempNotes[indicesToBeModified[i]] = note
          this.setState({ notes: tempNotes })
        }
      )
    }
  }

  async handleCreateAndAdd(name: any) {
    var newIdToAssign = await db.createRecord(this.state.toAdd, name)
    this.handleAddNew(newIdToAssign.data.data._id)
  }

  async bulkOcr() {
    let indicesToBeProcessed = this.getSelectedIndices()

    if (indicesToBeProcessed.length === 0) {
      alert('No notes selected for OCR processing')
      return
    }

    if (
      !confirm(
        `Process ${indicesToBeProcessed.length} notes with OCR? This will update notes that have no text.`
      )
    ) {
      return
    }

    let noteIds = indicesToBeProcessed.map(
      (index: any) => this.state.notes[index]._id
    )

    try {
      const response = await db.bulkOcrForNotes(noteIds)
      const results = response.data.data

      let updatedNotes = [...this.state.notes]
      let updatedCount = 0

      results.forEach((result: any) => {
        if (result.success && result.textUpdated) {
          const noteIndex = updatedNotes.findIndex(
            (note: any) => note._id === result.noteId
          )
          if (noteIndex !== -1) {
            updatedNotes[noteIndex].text = result.ocrText
            updatedCount++
          }
        }
      })

      this.setState({ notes: updatedNotes })
    } catch (error: any) {
      console.error('Bulk OCR error:', error)
      alert('Error processing OCR. Please try again.')
    }

    this.clearSelection()
  }

  async bulkSuggestTitles() {
    let indicesToBeProcessed = this.getSelectedIndices()

    if (indicesToBeProcessed.length === 0) {
      alert('No notes selected for title suggestion')
      return
    }

    if (!confirm(`Suggest titles for ${indicesToBeProcessed.length} notes?`)) {
      return
    }

    let noteIds = indicesToBeProcessed.map(
      (index: any) => this.state.notes[index]._id
    )

    try {
      const response = await db.bulkSuggestTitlesForNotes(noteIds)
      const results = response.data.data

      let updatedNotes = [...this.state.notes]
      let updatedCount = 0

      results.forEach((result: any) => {
        if (result.success && result.titleUpdated) {
          const noteIndex = updatedNotes.findIndex(
            (note: any) => note._id === result.noteId
          )
          if (noteIndex !== -1) {
            updatedNotes[noteIndex].title = result.suggestedTitle
            updatedCount++
          }
        }
      })

      this.setState({ notes: updatedNotes })
    } catch (error: any) {
      console.error('Bulk Suggest Titles error:', error)
      alert('Error suggesting titles. Please try again.')
    }

    this.clearSelection()
  }

  async bulkExportToMarkdown() {
    let indicesToBeProcessed = this.getSelectedIndices()

    if (indicesToBeProcessed.length === 0) {
      alert('No notes selected for markdown export')
      return
    }

    let noteIds = indicesToBeProcessed.map(
      (index: any) => this.state.notes[index]._id
    )

    try {
      const response = await db.bulkGetNotesForMarkdown(noteIds)
      const results = response.data.data

      const successfulResults = results.filter((result: any) => result.success)

      if (successfulResults.length === 0) {
        alert('No notes could be processed for markdown export')
        return
      }

      const markdownLines = successfulResults.map(
        (result: any) => `- \`${result.nick}\` ${result.title}`
      )

      const markdownText = markdownLines.join('\n')

      await navigator.clipboard.writeText(markdownText)

      alert(
        `Exported ${successfulResults.length} notes to clipboard as markdown`
      )
    } catch (error: any) {
      console.error('Bulk Markdown Export error:', error)
      alert('Error exporting notes to markdown. Please try again.')
    }

    this.clearSelection()
  }

  renderPager(lastPage: number | null, onLastPage: boolean) {
    return (
      <>
        <div>
          p. {this.state.pageLoading ? '…' : this.state.page}
          {lastPage === null ? null : ` of ${lastPage}`}
          {this.state.total === null || lastPage === 1
            ? null
            : ` · ${this.state.total.toLocaleString()} notes`}
        </div>

        <TopLevelStandardButtonContainer>
          <TopLevelStandardButton
            onClick={this.decPage.bind(this)}
            label="Previous page"
            shortcut="["
            multiSelect={true}
            position={this.state.page == 1 ? 'hidden' : onLastPage ? 'left-right' : 'left'}
            disabled={this.state.pageLoading}
          >
            <img src={left} />
          </TopLevelStandardButton>
          <TopLevelStandardButton
            onClick={this.incPage.bind(this)}
            label="Next page"
            shortcut="]"
            multiSelect={true}
            position={onLastPage ? 'hidden' : this.state.page == 1 ? 'left-right' : 'right'}
            disabled={this.state.pageLoading}
          >
            <img src={right} />
          </TopLevelStandardButton>
        </TopLevelStandardButtonContainer>
      </>
    )
  }

  render() {
    // Slim, grid and tile select notes with circles and act on them from
    // the multi-select bar; full and result views don't.
    const CompactView = COMPACT_VIEWS[this.props.viewMode] ?? null
    var isTileView = this.props.viewMode == constants.view_modes.TILE
    const lastPage = this.lastPage()
    const onLastPage = (lastPage !== null && this.state.page >= lastPage) || this.state.atEnd
    // Full view shows the pager whenever there may be more than one page:
    // entity pages know their count; open-ended lists (home, recent) don't.
    const fullPager =
      this.props.viewMode == constants.view_modes.FULL &&
      this.pages() &&
      (lastPage === null ? this.state.page > 1 || (this.state.notes?.length ?? 0) > 1 : lastPage > 1)
    return (
      <div className="multi-select">
        {!CompactView ? (
          // Full/Result views have no multi-select bar, but still need the
          // pager when there's more than one page.
          fullPager || (lastPage !== null && lastPage > 1) ? (
            <div className="multi-select-top-bar">
              {this.renderPager(lastPage, onLastPage)}
            </div>
          ) : null
        ) : this.state.selectedArray.some((x: any) => x) ? (
          <div className="multi-select-top-bar">
            {this.state.addSomething ? (
              <Autocomplete
                inputName="multiselect"
                className="multi-select"
                clearOnSelect={true}
                escape={() => {
                  this.setState({ addSomething: false, toAdd: '' })
                }}
                onSelect={this.handleAddNew.bind(this)}
                handleNewSelect={this.handleCreateAndAdd.bind(this)}
                getSuggestions={db.getSuggestions}
                apiType={this.state.toAdd}
              />
            ) : null}
            {this.state.addSomething ? (
              <TopLevelStandardButton
                name="Cancel"
                shortcut="Esc"
                onClick={() => this.setState({ addSomething: false, toAdd: '' })}
              />
            ) : (
              <TopLevelStandardButtonContainer>
                <TopLevelStandardButton
                  name="Delete"
                  shortcut="#"
                  onClick={this.delete.bind(this)}
                  multiSelect={true}
                />
                <TopLevelStandardButton
                  name="Idea"
                  shortcut="Ctrl+T"
                  onClick={() => {
                    this.setState({ addSomething: true, toAdd: db.types.idea })
                  }}
                  multiSelect={true}
                  position={'left'}
                />
                <TopLevelStandardButton
                  name="Work"
                  shortcut="w"
                  onClick={() => {
                    this.setState({ addSomething: true, toAdd: db.types.work })
                  }}
                  multiSelect={true}
                  position={'middle'}
                />
                <TopLevelStandardButton
                  name="Author"
                  shortcut="@"
                  onClick={() => {
                    this.setState({ addSomething: true, toAdd: db.types.auth })
                  }}
                  multiSelect={true}
                  position={'middle'}
                />
                <TopLevelStandardButton
                  name="Pile"
                  shortcut="Ctrl+P"
                  onClick={() => {
                    this.setState({ addSomething: true, toAdd: db.types.pile })
                  }}
                  multiSelect={true}
                  position={'right'}
                />
                <TopLevelStandardButton
                  name="OCR"
                  shortcut="Ctrl+R"
                  onClick={this.bulkOcr.bind(this)}
                  multiSelect={true}
                />
                <TopLevelStandardButton
                  name="Suggest Title"
                  shortcut="Ctrl+S"
                  onClick={this.bulkSuggestTitles.bind(this)}
                  multiSelect={true}
                />
                <TopLevelStandardButton
                  name="List to Clipboard"
                  shortcut="y"
                  onClick={this.bulkExportToMarkdown.bind(this)}
                  multiSelect={true}
                />
                <TopLevelStandardButton
                  name="Unselect All"
                  shortcut="Esc or *"
                  onClick={this.clearSelection.bind(this)}
                  multiSelect={true}
                />
              </TopLevelStandardButtonContainer>
            )}
          </div>
        ) : (
          <div className="multi-select-top-bar">
            <TopLevelStandardButtonContainer>
              <TopLevelStandardButton
                name="Select All"
                shortcut="*"
                onClick={this.selectAll.bind(this)}
                multiSelect={true}
              />
            </TopLevelStandardButtonContainer>

            {this.renderPager(lastPage, onLastPage)}
          </div>
        )}
        {this.state.notes === undefined && this.state.loadFailed ? (
          <div className="search-loading-state">
            Couldn't load notes.{' '}
            <button className="load-retry" onClick={() => this.loadFirstPage()}>
              Retry
            </button>
          </div>
        ) : this.state.notes === undefined ? (
          <div className="search-loading-state">Loading...</div>
        ) : this.state.notes.length === 0 ? (
          <div className="search-empty-state">No notes found.</div>
        ) : null}
        {this.state.notes === undefined || this.state.notes.length === 0 ? null : (
          <div className={isTileView ? 'note-tile-grid' : ''}>
            {this.state.notes.map((note: any, index: any) => {
              return (
                <div
                  key={'note-view-' + note._id}
                  className={isTileView ? 'note-tile-grid-item' : ''}
                >
                  {CompactView ? (
                    <CompactView
                      pdfAnchors={this.props.pdfAnchors?.[note._id] ?? note.pdfAnchors}
                      hasPdf={this.props.hasPdf}
                      note={note}
                      id={note._id}
                      index={index}
                      selected={this.state.selectedArray[index]}
                      deleted={this.state.deleted.includes(index)}
                      tabIndex={0}
                      markChecked={this.markChecked}
                      markShiftChecked={this.markShiftChecked}
                    />
                  ) : this.props.viewMode == constants.view_modes.RESULT ? (
                    <NoteResult note={note} id={note._id} key={note._id} />
                  ) : (
                    <Note
                      pdfAnchors={this.props.pdfAnchors?.[note._id] ?? note.pdfAnchors}
                      hasPdf={this.props.hasPdf}
                      note={note}
                      id={note._id}
                      key={note._id}
                      tabIndex={0}
                      index={index}
                      refetchMe={this.refetchNoteAtIndex.bind(this)}
                      getImagesForNoteAtIndex={this.getImagesForNoteAtIndex.bind(
                        this
                      )}
                      mode={
                        !this.state.selectedNote
                          ? constants.note_modes.NO_SELECTION
                          : this.state.selectedNote == note._id
                          ? this.state.focusType
                          : constants.note_modes.NOT_SELECTED
                      }
                      setNoteMode={this.setNoteMode.bind(this)}
                      hideCitation={this.props.hideCitation}
                      openNote={this.props.navigate && ((id: string) => this.props.navigate('/note/' + id))}
                    />
                  )}
                </div>
              )
            })}
          </div>
        )}
        {fullPager && this.state.notes?.length ? (
          // Again at the bottom, so the next page is reachable without
          // scrolling back up.
          <div className="multi-select-top-bar note-list-bottom-pager">
            {this.renderPager(lastPage, onLastPage)}
          </div>
        ) : null}
      </div>
    )
  }
}

// Wrapper component that provides keyboard shortcuts
function NoteListWithKeyboard(props: any) {
  const noteListRef = React.useRef<NoteList | null>(null)
  const navigate = useNavigate()

  // Section 4: Note List keyboard shortcuts
  useKeyboardShortcuts(
    constants.keyboardScopes.NOTE_LIST,
    (event: any) => {
      if (!noteListRef.current) return false
      return noteListRef.current.handleKeyboardShortcut(event)
    },
    [props.viewMode]
  )

  return <NoteList ref={noteListRef} navigate={navigate} {...props} />
}

export default NoteListWithKeyboard
