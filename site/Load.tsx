import { useNavigate } from 'react-router-dom'
import * as db from './Database'
import React from 'react'
import { useState } from 'react'
import autosize from 'autosize'
import {
  TopLevelStandardButtonContainer,
  TopLevelStandardButton,
} from './TopLevelStandardButton'
import { TopLevelFormTextArea } from './TopLevelFormItems'
import { useKeyboardShortcuts } from './KeyboardContext'
import * as constants from './constants'

function Load(props: any) {
  const [pendingImportText, setPendingImportText] = useState('')
  const [notesImported, setNotesImported] = useState(-1)
  // Rows that didn't fully import, as the server reported them (#374)
  const [failedRows, setFailedRows] = useState<{ row: number; error?: string; id?: string }[]>([])
  const [importFormat, setImportFormat] = useState('csv')
  const [importing, setImporting] = useState(false)
  const [importProgress, setImportProgress] = useState<any>(null)
  const [importError, setImportError] = useState<any>(null)
  const [importFileNonce, setImportFileNonce] = useState(0)
  const cancelRef = React.useRef(false)
  const navigate = useNavigate()

  const parseUrlLine = (line: any) => {
    const trimmed = line.trim()
    if (!trimmed) return null
    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed
    }
    return 'https://' + trimmed
  }

  const importUrlsAsNotes = async () => {
    const lines = pendingImportText
      .split(/\r?\n/)
      .map((line: any) => line.trim())
      .filter(Boolean)
    setPendingImportText('')
    let importedCount = 0
    const reviewPileName = 'Status: URL to Review'
    let reviewPileId = null

    try {
      const suggestions = await db.getSuggestions(db.types.pile, reviewPileName)
      const options = suggestions?.data?.data || []
      const exactMatch = options.find(
        (item: any) =>
          item?.name?.toLowerCase() === reviewPileName.toLowerCase()
      )
      reviewPileId = exactMatch?._id || exactMatch?.id || null
    } catch (error: any) {
      reviewPileId = null
    }

    if (!reviewPileId) {
      try {
        const created = await db.createRecord(db.types.pile, reviewPileName)
        reviewPileId = created?.data?.data?._id || null
      } catch (error: any) {
        console.error('Error creating review pile', error)
      }
    }

    for (const line of lines) {
      if (cancelRef.current) break
      setImportProgress({ done: importedCount, total: lines.length })
      const url = parseUrlLine(line) || line
      const title = url
      const noteResponse = await db.createNewNoteFromTitle(title)
      const noteId = noteResponse?.data?._id
      if (!noteId) {
        console.error('Create note response missing id', noteResponse)
        continue
      }
      const update: any = { url }
      update.title = url
      await db.updateRecord(db.types.note, noteId, update)
      if (reviewPileId) {
        await db.addLinkToRecord(
          db.types.pile,
          reviewPileId,
          db.types.note,
          noteId
        )
      }
      importedCount += 1
    }

    setNotesImported(importedCount)
    setImportProgress(null)
  }

  const showImportResult = (result: any) => {
    setNotesImported(result?.imported ?? 0)
    setFailedRows((result?.rows ?? []).filter((r: any) => !r.ok))
  }

  const handleImport = async () => {
    cancelRef.current = false
    setImporting(true)
    setNotesImported(-1)
    setFailedRows([])
    setImportError(null)
    let importText = pendingImportText
    setPendingImportText('')
    try {
      if (importFormat === 'csv') {
        showImportResult((await db.importNotesCsv(importText)).data.data)
        // TODO: Error handling on bad CSV
        // TODO: Validate CSV then load all records, rather than erroring midway through
      } else if (importFormat === 'instapaper') {
        showImportResult((await db.importNotesInstapaper(importText)).data.data)
      } else if (importFormat === 'kindle') {
        showImportResult((await db.importNotesKindle(importText)).data.data)
      } else {
        await importUrlsAsNotes()
      }
    } catch (e: any) {
      const status = e?.response?.status
      if (status === 413) {
        setImportError('The import text is too large. Try splitting it into smaller batches.')
      } else {
        setImportError(
          e?.response?.data?.message ||
            'Import failed. Check that the format matches the selected import type.'
        )
      }
    } finally {
      setImporting(false)
    }
  }

  const handleCancel = () => {
    cancelRef.current = true
  }

  const handleKindleFile = async (file: File | null) => {
    if (!file) return
    const text = await file.text()
    setPendingImportText(text)
    // The textarea is uncontrolled, so remount it with the file's
    // contents as its new default value.
    setImportFileNonce((n) => n + 1)
    requestAnimationFrame(() =>
      autosize(document.querySelector('#import-text') as HTMLElement)
    )
  }

  // Ctrl+Enter submits (even from the text box); Esc cancels a running import.
  useKeyboardShortcuts(constants.keyboardScopes.ENTITY_EDIT, (event: any) => {
    if (event.ctrlKey && event.keyCode === constants.keyCodes.enter && !importing) {
      handleImport()
      return true
    }
    if (event.keyCode === constants.keyCodes.esc && importing) {
      handleCancel()
      return true
    }
    return false
  })

  props.setPageTitle('Import Notes')

  return (
    <div className="full-width">
      <div data-name="text" className="width-100">
        {importFormat === 'csv' ? (
          <pre>
            author,title,text,workName,url,ideas,externalImageUrls,piles,year,page,take
          </pre>
        ) : importFormat === 'instapaper' ? (
          <pre>
            Paste TSV from the IFTTT Instapaper Google Sheet. Columns: Article, Text, Note Url, Image Url, Title.{'\n'}
            To export: select all rows in Google Sheets and copy (Cmd+C), then paste here. Or use File → Download → Tab Separated Values (.tsv) and paste the file contents.
          </pre>
        ) : importFormat === 'kindle' ? (
          <pre>
            Choose a Kindle Notebook HTML export or My Clippings.txt, or paste its contents below.{'\n'}
            Each highlight becomes a note on its book (created if needed), with its page;{'\n'}
            your own Kindle note on a highlight becomes that note's take.
          </pre>
        ) : (
          <pre>
            One URL per line. Each URL creates a note with Title and URL set,
            and adds the pile "Status: URL to Review".
          </pre>
        )}
      </div>
      <div data-name="import-format" className="width-100">
        <label className="note-full form-label">
          <input
            type="radio"
            name="import-format"
            value="csv"
            checked={importFormat === 'csv'}
            onChange={() => setImportFormat('csv')}
          />
          Kindlescrape Import (CSV)
        </label>
        <label className="note-full form-label">
          <input
            type="radio"
            name="import-format"
            value="instapaper"
            checked={importFormat === 'instapaper'}
            onChange={() => setImportFormat('instapaper')}
          />
          Instapaper (IFTTT Google Sheet TSV)
        </label>
        <label className="note-full form-label">
          <input
            type="radio"
            name="import-format"
            value="kindle"
            checked={importFormat === 'kindle'}
            onChange={() => setImportFormat('kindle')}
          />
          Kindle Notebook (HTML / My Clippings.txt)
        </label>
        <label className="note-full form-label">
          <input
            type="radio"
            name="import-format"
            value="urls"
            checked={importFormat === 'urls'}
            onChange={() => setImportFormat('urls')}
          />
          URL List (one per line)
        </label>
      </div>
      <div data-name="text" className="width-100">
        {importFormat === 'kindle' && (
          <p>
            <input
              type="file"
              accept=".html,.htm,.txt,text/html,text/plain"
              aria-label="Choose Kindle export file"
              onChange={(e: any) => handleKindleFile(e.target.files?.[0] ?? null)}
            />
          </p>
        )}
        <TopLevelFormTextArea
          key={importFileNonce}
          name={importFormat === 'csv' ? 'Import CSV' : importFormat === 'instapaper' ? 'Import Instapaper TSV' : importFormat === 'kindle' ? 'Import Kindle' : 'Import URLs'}
          id="import-text"
          defaultValue={pendingImportText}
          onChange={(e: any) => {
            setPendingImportText(e.target.value)
            autosize(document.querySelector('#import-text') as HTMLElement)
          }}
        />
        <TopLevelStandardButtonContainer>
          <TopLevelStandardButton name="Submit" shortcut="Ctrl+Enter" onClick={handleImport} disabled={importing} />
          {importing && (
            <TopLevelStandardButton name="Cancel" shortcut="Esc" onClick={handleCancel} />
          )}
        </TopLevelStandardButtonContainer>
        <span>
          {importing && importProgress
            ? `Importing… ${importProgress.done} / ${importProgress.total}`
            : importError
            ? importError
            : notesImported > -1
            ? notesImported + ' notes imported' + (failedRows.length ? `, ${failedRows.length} with problems:` : '')
            : null}
        </span>
        {failedRows.length ? (
          <ul className="import-failures">
            {failedRows.map((r) => (
              <li key={r.row}>
                Row {r.row}: {r.error}
                {r.id ? (
                  <>
                    {' '}(<a href={'/note/' + r.id}>note made</a>)
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  )
}

export default Load
