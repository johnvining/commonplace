import React, { useEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { parseHeadings, parseMarkers, wordCount } from './writingPure'
import './writing.css'

// Writing prototype (branch only, not deployed to production).
//
// Model: a piece has one main draft, any number of frozen versions
// (snapshots), and any number of scrap piles. Everything is
// markdown. Two panes are visible at once; each pane can show any
// file of the piece — draft, a version, or a scrap pile — the same
// file in both panes or different files. Draft and scrap piles are
// editable; versions are read-only until restored.
//
// Storage is localStorage for the prototype, so trying it touches
// no production data. Export downloads the piece as markdown files
// bundled in one .md with file separators.

type FileKind = 'draft' | 'version' | 'scrap'
interface WritingFile {
  id: string
  kind: FileKind
  name: string
  text: string
  createdAt: string
}
interface Piece {
  id: string
  title: string
  draftVersion: number
  files: WritingFile[] // exactly one draft, rest versions/scraps
  updatedAt: string
}

const KEY = 'writing-prototype-v1'
const uid = () => Math.random().toString(36).slice(2, 10)
const now = () => new Date().toISOString()

function seed(): Piece[] {
  const draft = [
    '# Untitled piece',
    '',
    '## Opening',
    '',
    'Start writing here. TODO: find the opening image.',
    '',
    'TK — a fact to check before this can stand.',
    '',
    '## Middle',
    '',
    'The argument goes here.',
    '',
    '### A subsection',
    '',
    '- [ ] TODO: an open checkbox counts too',
    '',
    '## Ending',
    '',
    'Land it.',
    '',
  ].join('\n')
  return [
    {
      id: uid(),
      title: 'Untitled piece',
      draftVersion: 1,
      updatedAt: now(),
      files: [
        { id: 'draft', kind: 'draft', name: 'Main draft', text: draft, createdAt: now() },
        {
          id: uid(),
          kind: 'scrap',
          name: 'Scrap pile',
          text: 'Cut lines and spare parts live here.\n\n---\n\nA paragraph that did not fit, kept for later.\n',
          createdAt: now(),
        },
      ],
    },
  ]
}

function load(): Piece[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.length) return parsed
    }
  } catch {}
  return seed()
}

export default function Writing() {
  const [pieces, setPieces] = useState<Piece[]>(load)
  const [pieceId, setPieceId] = useState<string>(() => pieces[0]?.id)
  // Two panes, each pointing at a file id of the current piece.
  // Default: draft left, first scrap pile right.
  const [paneFiles, setPaneFiles] = useState<[string, string]>(() => [
    'draft',
    pieces[0]?.files.find((f) => f.kind === 'scrap')?.id || 'draft',
  ])
  const [activePane, setActivePane] = useState<0 | 1>(0)
  const [preview, setPreview] = useState<[boolean, boolean]>([false, false])
  const [savedAt, setSavedAt] = useState('')
  const editors = [useRef<HTMLTextAreaElement>(null), useRef<HTMLTextAreaElement>(null)]

  const piece = pieces.find((p) => p.id === pieceId) || pieces[0]
  const draft = piece?.files.find((f) => f.kind === 'draft')
  const versions = piece?.files.filter((f) => f.kind === 'version') || []
  const scraps = piece?.files.filter((f) => f.kind === 'scrap') || []

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(pieces))
    setSavedAt(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
  }, [pieces])

  useEffect(() => {
    document.title = 'writing — commonplace'
  }, [])

  const markers = useMemo(() => (draft ? parseMarkers(draft.text) : []), [draft?.text])
  const activeFile = piece?.files.find((f) => f.id === paneFiles[activePane]) || draft
  const headings = useMemo(
    () => (activeFile ? parseHeadings(activeFile.text) : []),
    [activeFile?.text, activeFile?.id]
  )

  if (!piece || !draft) return null

  function updatePiece(fn: (p: Piece) => Piece) {
    setPieces((all) => all.map((p) => (p.id === piece.id ? { ...fn(p), updatedAt: now() } : p)))
  }

  function setFileText(fileId: string, text: string) {
    updatePiece((p) => ({
      ...p,
      files: p.files.map((f) => (f.id === fileId ? { ...f, text } : f)),
    }))
  }

  function newPiece() {
    const p: Piece = {
      id: uid(),
      title: 'Untitled piece',
      draftVersion: 1,
      updatedAt: now(),
      files: [
        { id: 'draft', kind: 'draft', name: 'Main draft', text: '# Untitled piece\n\n', createdAt: now() },
        { id: uid(), kind: 'scrap', name: 'Scrap pile', text: '', createdAt: now() },
      ],
    }
    setPieces((all) => [p, ...all])
    setPieceId(p.id)
    setPaneFiles(['draft', p.files[1].id])
  }

  // New version: freeze the current draft as a version, then keep
  // editing the same text as the next draft version.
  function newVersion() {
    const v: WritingFile = {
      id: uid(),
      kind: 'version',
      name: `v${piece.draftVersion} — ${new Date().toLocaleDateString()}`,
      text: draft!.text,
      createdAt: now(),
    }
    updatePiece((p) => ({ ...p, draftVersion: p.draftVersion + 1, files: [...p.files, v] }))
    setPaneFiles((pf) => {
      const next: [string, string] = [...pf]
      next[1 - activePane] = v.id
      return next
    })
  }

  function restoreVersion(file: WritingFile) {
    // Snapshot the current draft first so nothing is lost.
    const snapshot: WritingFile = {
      id: uid(),
      kind: 'version',
      name: `v${piece.draftVersion} — before restore`,
      text: draft!.text,
      createdAt: now(),
    }
    updatePiece((p) => ({
      ...p,
      draftVersion: p.draftVersion + 1,
      files: [
        ...p.files.map((f) => (f.kind === 'draft' ? { ...f, text: file.text } : f)),
        snapshot,
      ],
    }))
    setPaneFiles((pf) => {
      const next: [string, string] = [...pf]
      next[activePane] = 'draft'
      return next
    })
  }

  function newScrapPile() {
    const name = window.prompt('Scrap pile name', `Scrap ${scraps.length + 1}`)
    if (!name) return
    const f: WritingFile = { id: uid(), kind: 'scrap', name, text: '', createdAt: now() }
    updatePiece((p) => ({ ...p, files: [...p.files, f] }))
    setPaneFiles((pf) => {
      const next: [string, string] = [...pf]
      next[1 - activePane] = f.id
      return next
    })
  }

  // Send the active pane's selection (or current line) to a scrap
  // pile, removing it from the draft if it came from the draft.
  function sendToScrap() {
    const ta = editors[activePane].current
    const file = activeFile
    if (!ta || !file || file.kind === 'version') return
    let start = ta.selectionStart
    let end = ta.selectionEnd
    if (start === end) {
      start = file.text.lastIndexOf('\n', start - 1) + 1
      const nl = file.text.indexOf('\n', end)
      end = nl === -1 ? file.text.length : nl
    }
    const chunk = file.text.slice(start, end).trim()
    if (!chunk) return
    const target = scraps[0]
    if (!target) return
    updatePiece((p) => ({
      ...p,
      files: p.files.map((f) => {
        if (f.id === target.id)
          return { ...f, text: (f.text.trim() ? f.text.trim() + '\n\n---\n\n' : '') + chunk + '\n' }
        if (f.id === file.id && file.kind === 'draft')
          return { ...f, text: (file.text.slice(0, start) + file.text.slice(end)).replace(/\n{3,}/g, '\n\n') }
        return f
      }),
    }))
  }

  function jumpTo(offset: number, fileId: string) {
    let pane = paneFiles.indexOf(fileId) as number
    if (pane === -1) {
      pane = activePane
      setPaneFiles((pf) => {
        const next: [string, string] = [...pf]
        next[pane] = fileId
        return next
      })
    }
    setActivePane(pane as 0 | 1)
    setPreview((pv) => {
      const next: [boolean, boolean] = [...pv]
      next[pane] = false
      return next
    })
    requestAnimationFrame(() => {
      const ta = editors[pane].current
      if (!ta) return
      ta.focus()
      ta.setSelectionRange(offset, offset)
      const line = ta.value.slice(0, offset).split('\n').length
      const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 24
      ta.scrollTop = Math.max(0, (line - 4) * lineHeight)
    })
  }

  function exportPiece() {
    const body = piece.files
      .map((f) => `<!-- file: ${f.name} (${f.kind}) -->\n\n${f.text}`)
      .join('\n\n')
    const url = URL.createObjectURL(new Blob([body], { type: 'text/markdown' }))
    const a = document.createElement('a')
    a.href = url
    a.download = piece.title.replace(/[^\w-]+/g, '-').toLowerCase() + '.md'
    a.click()
    URL.revokeObjectURL(url)
  }

  function fileOptions() {
    return (
      <>
        <optgroup label="Draft">
          <option value="draft">Main draft (v{piece.draftVersion})</option>
        </optgroup>
        {versions.length ? (
          <optgroup label="Versions">
            {versions.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {scraps.length ? (
          <optgroup label="Scrap piles">
            {scraps.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </optgroup>
        ) : null}
      </>
    )
  }

  function renderPane(pane: 0 | 1) {
    const file = piece.files.find((f) => f.id === paneFiles[pane]) || draft!
    const readOnly = file.kind === 'version'
    return (
      <section
        className={'writing-pane' + (activePane === pane ? ' writing-pane-active' : '')}
        onFocus={() => setActivePane(pane as 0 | 1)}
        onClick={() => setActivePane(pane as 0 | 1)}
      >
        <header className="writing-pane-head">
          <select
            aria-label={`Pane ${pane + 1} file`}
            value={file.id}
            onChange={(e) =>
              setPaneFiles((pf) => {
                const next: [string, string] = [...pf]
                next[pane] = e.target.value
                return next
              })
            }
          >
            {fileOptions()}
          </select>
          <span className="writing-pane-meta">
            {readOnly ? 'read-only · ' : ''}
            {wordCount(file.text)} words
          </span>
          <span className="writing-pane-actions">
            {readOnly ? (
              <button type="button" onClick={() => restoreVersion(file)}>
                Restore to draft
              </button>
            ) : null}
            <button
              type="button"
              onClick={() =>
                setPreview((pv) => {
                  const next: [boolean, boolean] = [...pv]
                  next[pane] = !next[pane]
                  return next
                })
              }
            >
              {preview[pane] ? 'Edit' : 'Preview'}
            </button>
          </span>
        </header>
        {preview[pane] ? (
          <div
            className="writing-preview"
            dangerouslySetInnerHTML={{
              __html: DOMPurify.sanitize(marked.parse(file.text) as string),
            }}
          />
        ) : (
          <textarea
            ref={editors[pane]}
            className="writing-editor"
            value={file.text}
            readOnly={readOnly}
            spellCheck
            aria-label={file.name}
            onChange={(e) => setFileText(file.id, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab') {
                e.preventDefault()
                const ta = e.currentTarget
                const { selectionStart: s, selectionEnd: en } = ta
                setFileText(file.id, file.text.slice(0, s) + '  ' + file.text.slice(en))
                requestAnimationFrame(() => ta.setSelectionRange(s + 2, s + 2))
              }
            }}
          />
        )}
      </section>
    )
  }

  return (
    <div className="writing">
      <header className="writing-top">
        <span className="writing-brand">writing</span>
        <input
          className="writing-title"
          value={piece.title}
          aria-label="Piece title"
          onChange={(e) => updatePiece((p) => ({ ...p, title: e.target.value }))}
        />
        <span className="writing-saved">saved {savedAt} · this browser</span>
        <span className="writing-top-actions">
          <button type="button" onClick={sendToScrap} title="Move selection (or line) to the first scrap pile">
            To scrap
          </button>
          <button type="button" onClick={newScrapPile}>
            New scrap pile
          </button>
          <button type="button" onClick={newVersion} title="Freeze the draft as a version and keep editing">
            New version
          </button>
          <button type="button" onClick={exportPiece}>
            Export .md
          </button>
        </span>
      </header>

      <div className="writing-body">
        <aside className="writing-side writing-side-left">
          <div className="writing-side-head">
            <span>Pieces</span>
            <button type="button" onClick={newPiece}>
              New
            </button>
          </div>
          {pieces.map((p) => (
            <button
              key={p.id}
              type="button"
              className={'writing-row' + (p.id === piece.id ? ' writing-row-selected' : '')}
              onClick={() => {
                setPieceId(p.id)
                setPaneFiles(['draft', p.files.find((f) => f.kind === 'scrap')?.id || 'draft'])
              }}
            >
              {p.title}
              <span className="writing-row-meta">v{p.draftVersion}</span>
            </button>
          ))}

          <div className="writing-side-head writing-side-head-gap">
            <span>Outline</span>
            <span className="writing-side-note">{activeFile?.name}</span>
          </div>
          {headings.length === 0 ? (
            <p className="writing-empty">No headings yet. Add ## lines.</p>
          ) : (
            headings.map((h, i) => (
              <button
                key={i}
                type="button"
                className="writing-row writing-outline-row"
                style={{ paddingLeft: 12 + (h.level - 1) * 14 }}
                onClick={() => jumpTo(h.offset, activeFile!.id)}
              >
                {h.text}
              </button>
            ))
          )}
        </aside>

        <main className="writing-panes">
          {renderPane(0)}
          {renderPane(1)}
        </main>

        <aside className="writing-side writing-side-right">
          <div className="writing-side-head">
            <span>Open TODO / TK</span>
            <span className="writing-side-note">{markers.length}</span>
          </div>
          {markers.length === 0 ? (
            <p className="writing-empty">Nothing open in the main draft.</p>
          ) : (
            markers.map((m, i) => (
              <button
                key={i}
                type="button"
                className="writing-row writing-marker-row"
                onClick={() => jumpTo(m.offset, 'draft')}
              >
                <span className={'writing-marker-kind writing-marker-' + m.kind.toLowerCase()}>
                  {m.kind}
                </span>
                <span className="writing-marker-text">{m.text}</span>
                <span className="writing-row-meta">:{m.line}</span>
              </button>
            ))
          )}
          <div className="writing-side-head writing-side-head-gap">
            <span>Files</span>
          </div>
          {piece.files.map((f) => (
            <button
              key={f.id}
              type="button"
              className="writing-row"
              onClick={() =>
                setPaneFiles((pf) => {
                  const next: [string, string] = [...pf]
                  next[activePane] = f.id
                  return next
                })
              }
            >
              {f.name}
              <span className="writing-row-meta">{f.kind}</span>
            </button>
          ))}
        </aside>
      </div>
    </div>
  )
}
