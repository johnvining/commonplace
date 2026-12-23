import React, { useEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import {
  encodeWritingUrl,
  linkifyNicks,
  nickAt,
  parseHeadings,
  parseMarkers,
  parseWritingUrl,
  wordCount,
  WritingUrlState,
} from './writingPure'
import * as db from './Database'
import './writing.css'

// Writing prototype (branch only, not deployed to production).
//
// Model: a piece has multiple drafts, any number of frozen
// versions (snapshots of a draft), and multiple scrap pages.
// Everything is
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
  // Commonplace pile linking this piece to its works/notes.
  // Empty means the default `Piece: <title>`.
  pileName?: string
  files: WritingFile[] // drafts, versions, scrap pages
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
          name: 'Scrap page',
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

// Resolve URL state against the pieces that actually exist:
// unknown piece/file ids fall back to the first piece, its first
// draft left, and its first scrap page right.
function resolveUrlState(pieces: Piece[], search: string): WritingUrlState {
  const url = parseWritingUrl(search)
  const piece = pieces.find((p) => p.id === url.pieceId) || pieces[0]
  const draft = piece?.files.find((f) => f.kind === 'draft')
  const scrap = piece?.files.find((f) => f.kind === 'scrap')
  const valid = (id: string | undefined, fallback: string) =>
    id && piece?.files.some((f) => f.id === id) ? id : fallback
  return {
    pieceId: piece?.id || '',
    paneFiles: [
      valid(url.paneFiles?.[0], draft?.id || 'draft'),
      valid(url.paneFiles?.[1], scrap?.id || draft?.id || 'draft'),
    ],
    activePane: url.activePane ?? 0,
    preview: url.preview ?? [false, false],
  }
}

export default function Writing() {
  const [pieces, setPieces] = useState<Piece[]>(load)
  // Refresh stays on the same work: piece, panes, active pane,
  // and preview toggles are read from the URL on load and kept
  // in sync (replaceState, so no history spam) on every change.
  const [initialUrl] = useState<WritingUrlState>(() =>
    resolveUrlState(pieces, window.location.search)
  )
  const [pieceId, setPieceId] = useState<string>(initialUrl.pieceId)
  // Two panes, each pointing at a file id of the current piece.
  const [paneFiles, setPaneFiles] = useState<[string, string]>(initialUrl.paneFiles)
  const [activePane, setActivePane] = useState<0 | 1>(initialUrl.activePane)
  const [preview, setPreview] = useState<[boolean, boolean]>(initialUrl.preview)
  const [savedAt, setSavedAt] = useState('')
  const [nickStatus, setNickStatus] = useState('')
  // Nick under the editor cursor, per pane: offered as an
  // "Open n053993" button in the pane head.
  const [cursorNick, setCursorNick] = useState<[string | null, string | null]>([null, null])
  const [pileWorks, setPileWorks] = useState<any[]>([])
  const [pileNotes, setPileNotes] = useState<any[]>([])
  const [pileStatus, setPileStatus] = useState('')
  const [expandedWork, setExpandedWork] = useState<string | null>(null)
  // Typeahead for piece association: all piles, fetched once on
  // first focus, filtered as you type. Piece: piles rank first.
  const [pileOptions, setPileOptions] = useState<any[] | null>(null)
  const [pileTypeahead, setPileTypeahead] = useState(false)
  const [pileHighlight, setPileHighlight] = useState(0)
  const [workNotes, setWorkNotes] = useState<any[]>([])
  const editors = [useRef<HTMLTextAreaElement>(null), useRef<HTMLTextAreaElement>(null)]
  const previews = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)]

  const piece = pieces.find((p) => p.id === pieceId) || pieces[0]
  const drafts = piece?.files.filter((f) => f.kind === 'draft') || []
  const draft = drafts[0]
  const versions = piece?.files.filter((f) => f.kind === 'version') || []
  const scraps = piece?.files.filter((f) => f.kind === 'scrap') || []

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(pieces))
    setSavedAt(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
  }, [pieces])

  useEffect(() => {
    document.title = 'writing — commonplace'
  }, [])

  useEffect(() => {
    if (!pieceId) return
    const search = '?' + encodeWritingUrl({ pieceId, paneFiles, activePane, preview })
    if (window.location.search !== search) {
      window.history.replaceState(
        null,
        '',
        window.location.pathname + search + window.location.hash
      )
    }
  }, [pieceId, paneFiles, activePane, preview])

  // Back/forward or a pasted link: re-apply the URL state.
  const piecesRef = useRef(pieces)
  piecesRef.current = pieces
  useEffect(() => {
    const onPop = () => {
      const s = resolveUrlState(piecesRef.current, window.location.search)
      setPieceId(s.pieceId)
      setPaneFiles(s.paneFiles)
      setActivePane(s.activePane)
      setPreview(s.preview)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // Cmd+S / Ctrl+S save. Explicit exception to the design-system
  // rule that Cmd stays with the system/browser: in a writing
  // surface Cmd+S must save the piece, never open the browser's
  // save-page dialog. Autosave already runs on every change;
  // this forces the write now and confirms it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        localStorage.setItem(KEY, JSON.stringify(pieces))
        setSavedAt(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
        setNickStatus('saved')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pieces])

  const pileName = piece?.pileName || (piece ? `Piece: ${piece.title}` : '')
  useEffect(() => {
    if (piece) loadPile()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [piece?.id])

  const activeFile = piece?.files.find((f) => f.id === paneFiles[activePane]) || draft
  const markerFile = activeFile?.kind === 'draft' ? activeFile : draft
  const markers = useMemo(
    () => (markerFile ? parseMarkers(markerFile.text) : []),
    [markerFile?.text, markerFile?.id]
  )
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
        { id: uid(), kind: 'scrap', name: 'Scrap page', text: '', createdAt: now() },
      ],
    }
    setPieces((all) => [p, ...all])
    setPieceId(p.id)
    setPaneFiles(['draft', p.files[1].id])
  }

  function newDraft() {
    const name = window.prompt('Draft name', `Draft ${drafts.length + 1}`)
    if (!name) return
    const f: WritingFile = {
      id: uid(),
      kind: 'draft',
      name,
      text: `# ${piece.title}\n\n`,
      createdAt: now(),
    }
    updatePiece((p) => ({ ...p, files: [...p.files, f] }))
    setPaneFiles((pf) => {
      const next: [string, string] = [...pf]
      next[1 - activePane] = f.id
      return next
    })
  }

  function renameFile(file: WritingFile) {
    const name = window.prompt('Name', file.name)
    if (!name) return
    updatePiece((p) => ({
      ...p,
      files: p.files.map((f) => (f.id === file.id ? { ...f, name } : f)),
    }))
  }

  // New version: freeze the active draft as a version, then keep
  // editing the same text as the next draft version.
  function newVersion() {
    const source = activeFile?.kind === 'draft' ? activeFile : draft!
    const v: WritingFile = {
      id: uid(),
      kind: 'version',
      name: `${source.name} v${piece.draftVersion} — ${new Date().toLocaleDateString()}`,
      text: source.text,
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
      text: (activeFile?.kind === 'draft' ? activeFile : draft!).text,
      createdAt: now(),
    }
    const targetDraft = activeFile?.kind === 'draft' ? activeFile : draft!
    updatePiece((p) => ({
      ...p,
      draftVersion: p.draftVersion + 1,
      files: [
        ...p.files.map((f) => (f.id === targetDraft.id ? { ...f, text: file.text } : f)),
        snapshot,
      ],
    }))
    setPaneFiles((pf) => {
      const next: [string, string] = [...pf]
      next[activePane] = targetDraft.id
      return next
    })
  }

  function newScrapPile() {
    const name = window.prompt('Scrap page name', `Scrap page ${scraps.length + 1}`)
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
    const otherFile = piece.files.find((f) => f.id === paneFiles[1 - activePane])
    const target = otherFile?.kind === 'scrap' ? otherFile : scraps[0]
    if (!target || target.id === file.id) return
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
    // Wait until the pane actually shows this file in edit mode
    // (it may have been in preview, or showing another file), then
    // scroll the heading into view. Measuring with a mirror div
    // that copies the textarea's font/wrapping is exact even when
    // long lines wrap; counting lines × line-height is not, which
    // left clicked headings below the fold.
    const targetText = piece.files.find((f) => f.id === fileId)?.text
    let tries = 0
    const attempt = () => {
      const ta = editors[pane].current
      if ((!ta || (targetText !== undefined && ta.value !== targetText)) && tries++ < 30) {
        requestAnimationFrame(attempt)
        return
      }
      if (!ta) return
      ta.focus({ preventScroll: true })
      ta.setSelectionRange(offset, offset)
      const cs = getComputedStyle(ta)
      const mirror = document.createElement('div')
      mirror.style.cssText =
        'position:absolute;visibility:hidden;top:0;left:-9999px;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:break-word;'
      for (const prop of [
        'fontFamily',
        'fontSize',
        'fontWeight',
        'lineHeight',
        'letterSpacing',
        'paddingTop',
        'paddingRight',
        'paddingBottom',
        'paddingLeft',
        'borderTopWidth',
        'borderRightWidth',
        'borderBottomWidth',
        'borderLeftWidth',
        'boxSizing',
      ] as const) {
        mirror.style[prop] = cs[prop]
      }
      mirror.style.width = ta.clientWidth + 'px'
      mirror.textContent = ta.value.slice(0, offset)
      const marker = document.createElement('span')
      marker.textContent = '​'
      mirror.appendChild(marker)
      document.body.appendChild(mirror)
      const y = marker.offsetTop
      mirror.remove()
      const lineHeight = parseFloat(cs.lineHeight) || 24
      // Heading near the top, a couple of lines of context above.
      ta.scrollTop = Math.max(0, y - lineHeight * 2)
    }
    requestAnimationFrame(attempt)
  }

  // Browsing panel: works and notes linked to this piece through
  // its Commonplace pile (`Piece: <title>` by default).
  async function fetchPileOptions() {
    if (pileOptions) return pileOptions
    try {
      const piles = (await db.getAllPiles())?.data?.data || []
      setPileOptions(piles)
      return piles
    } catch {
      return []
    }
  }

  const pileMatches = (() => {
    if (!pileOptions) return []
    const q = pileName.trim().toLowerCase()
    const rank = (name: string) => {
      const n = name.toLowerCase()
      if (n === q) return 0
      if (n.startsWith('piece:') && n.slice(7).startsWith(q)) return 1
      if (n.startsWith(q)) return 2
      if (n.startsWith('piece:')) return 3
      return 4
    }
    return pileOptions
      .filter((x: any) => !q || x.name?.toLowerCase().includes(q.replace(/^piece:\s*/, '')))
      .sort((a: any, b: any) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
      .slice(0, 12)
  })()

  function choosePile(name: string) {
    updatePiece((p) => ({ ...p, pileName: name }))
    setPileTypeahead(false)
    loadPile(name)
  }

  async function loadPile(name: string = pileName) {
    setPileStatus(`loading ${name}…`)
    try {
      const piles = await fetchPileOptions()
      const pile = piles.find(
        (x: any) => x.name?.toLowerCase() === name.toLowerCase()
      )
      if (!pile) {
        setPileWorks([])
        setPileNotes([])
        setPileStatus(`No pile named “${name}”`)
        return
      }
      const [works, notes] = await Promise.all([
        db.getRecordsWithFilter(db.types.work, db.types.pile, pile._id),
        db.getNotesPageForEntity(db.types.pile, pile._id, 1),
      ])
      setPileWorks(works?.data?.data || [])
      setPileNotes(notes?.data?.data || [])
      setPileStatus('')
    } catch {
      setPileStatus('Could not load pile')
    }
  }

  async function toggleWork(work: any) {
    if (expandedWork === work._id) {
      setExpandedWork(null)
      return
    }
    setExpandedWork(work._id)
    setWorkNotes([])
    try {
      const notes = await db.getNotesPageForEntity(db.types.work, work._id, 1)
      setWorkNotes(notes?.data?.data || [])
    } catch {}
  }

  // Insert `- \`n053993\` Title` at the cursor in the active draft.
  function insertNickRef(note: any) {
    const file = activeFile?.kind === 'draft' ? activeFile : draft!
    const ta = editors[activePane].current
    const ref = `- \`${note.nick}\` ${note.title || note.work?.name || ''}`.trimEnd() + '\n'
    const at = ta && paneFiles[activePane] === file.id ? ta.selectionStart : file.text.length
    setFileText(file.id, file.text.slice(0, at) + ref + file.text.slice(at))
    setNickStatus(`${note.nick} inserted in ${file.name}`)
  }

  // A nick inline in a draft links in preview; clicking it (or
  // Cmd/Ctrl+clicking it in the editor, or the pane-head button
  // when the cursor is on it) fetches the record and shows it on
  // the scrap page: appended once to the first scrap pile, which
  // opens in the other pane in preview, scrolled to it.
  async function openNick(nick: string, fromPane: 0 | 1) {
    const otherFile = piece.files.find((f) => f.id === paneFiles[1 - activePane])
    const target = otherFile?.kind === 'scrap' ? otherFile : scraps[0]
    if (!target) return
    const showScrap = () => {
      setPaneFiles((pf) => {
        const next: [string, string] = [...pf]
        next[1 - fromPane] = target.id
        return next
      })
      setPreview((pv) => {
        const next: [boolean, boolean] = [...pv]
        next[1 - fromPane] = true
        return next
      })
      requestAnimationFrame(() => {
        const el = previews[1 - fromPane].current
        if (el) el.scrollTop = el.scrollHeight
      })
    }
    if (target.text.includes(`<!-- nick:${nick} -->`)) {
      setNickStatus(`${nick} already on the scrap page`)
      showScrap()
      return
    }
    setNickStatus(`loading ${nick}…`)
    try {
      let title = nick
      let meta = ''
      let body = ''
      if (nick[0] === 'n') {
        const note = (await db.getNoteByNick(nick))?.data?.data?.[0]
        if (!note) throw new Error('not found')
        title = note.title || note.work?.name || nick
        const authors = (note.authors || note.work?.authors || [])
          .map((a: any) => a?.name || a)
          .filter(Boolean)
          .join(', ')
        meta = [note.work?.name, authors].filter(Boolean).join(' — ')
        body = note.text || ''
      } else {
        const nickData = (await db.getNick(nick))?.data?.data
        const type = { w: 'work', i: 'idea', p: 'pile', a: 'auth' }[nick[0] as 'w']
        const id = nickData?.[type]
        if (!id || nickData?.retired) throw new Error('not found')
        const raw = (await db.getInfo(type, id))?.data?.data
        const record = Array.isArray(raw) ? raw[0] : raw
        if (!record) throw new Error('not found')
        title = record.name || record.title || nick
        body = record.text || record.description || ''
      }
      const block = [
        `<!-- nick:${nick} -->`,
        `## ${title} (${nick})`,
        meta ? `*${meta}*` : '',
        body.trim(),
        `[Open in Commonplace](/${nick})`,
      ]
        .filter(Boolean)
        .join('\n\n')
      updatePiece((p) => ({
        ...p,
        files: p.files.map((f) =>
          f.id === target.id
            ? { ...f, text: (f.text.trim() ? f.text.trim() + '\n\n---\n\n' : '') + block + '\n' }
            : f
        ),
      }))
      setNickStatus(`${nick} on the scrap page`)
      showScrap()
    } catch {
      setNickStatus(`${nick} not found`)
    }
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
        <optgroup label="Drafts">
          {drafts.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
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
          <optgroup label="Scrap pages">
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
            {cursorNick[pane] && !preview[pane] ? (
              <button
                type="button"
                className="writing-nick-open"
                onClick={() => openNick(cursorNick[pane]!, pane)}
                title="Show this note on the scrap page"
              >
                Open {cursorNick[pane]}
              </button>
            ) : null}
            {readOnly ? (
              <button type="button" onClick={() => restoreVersion(file)}>
                Restore to draft
              </button>
            ) : (
              <button type="button" onClick={() => renameFile(file)}>
                Rename
              </button>
            )}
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
            ref={previews[pane]}
            className="writing-preview"
            onClick={(e) => {
              const a = (e.target as HTMLElement).closest('a')
              const m = a?.getAttribute('href')?.match(/^\/([nwipa]\d{6})$/)
              // Plain click shows it on the scrap page; modified
              // click keeps the real link (background tab).
              if (m && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                e.preventDefault()
                openNick(m[1], pane)
              }
            }}
            dangerouslySetInnerHTML={{
              __html: DOMPurify.sanitize(marked.parse(linkifyNicks(file.text)) as string),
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
            onSelect={(e) => {
              const nick = nickAt(file.text, e.currentTarget.selectionStart)
              setCursorNick((cn) => {
                if (cn[pane] === nick) return cn
                const next: [string | null, string | null] = [...cn]
                next[pane] = nick
                return next
              })
            }}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey) {
                const nick = nickAt(file.text, e.currentTarget.selectionStart)
                if (nick) openNick(nick, pane)
              }
            }}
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
        <span className="writing-saved">saved {savedAt} · this browser{nickStatus ? ` · ${nickStatus}` : ''}</span>
        <span className="writing-top-actions">
          <button type="button" onClick={sendToScrap} title="Move selection (or line) to a scrap page">
            To scrap
          </button>
          <button type="button" onClick={newDraft}>
            New draft
          </button>
          <button type="button" onClick={newScrapPile}>
            New scrap page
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
          <div className="writing-side-head writing-side-head-gap">
            <span>Open TODO / TK</span>
            <span className="writing-side-note">{markers.length}</span>
          </div>
          {markers.length === 0 ? (
            <p className="writing-empty">Nothing open in {markerFile?.name}.</p>
          ) : (
            markers.map((m, i) => (
              <button
                key={i}
                type="button"
                className="writing-row writing-marker-row"
                onClick={() => jumpTo(m.offset, markerFile!.id)}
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

          <div className="writing-side-head writing-side-head-gap">
            <span>Linked pile</span>
            <button type="button" onClick={() => loadPile()}>
              Refresh
            </button>
          </div>
          <div className="writing-pile-typeahead">
            <input
              className="writing-pile-name"
              aria-label="Linked pile name"
              role="combobox"
              aria-expanded={pileTypeahead}
              aria-controls="writing-pile-options"
              placeholder="Type to find a pile"
              value={pileName}
              onFocus={() => { setPileTypeahead(true); setPileHighlight(0); fetchPileOptions() }}
              onChange={(e) => {
                updatePiece((p) => ({ ...p, pileName: e.target.value }))
                setPileTypeahead(true)
                setPileHighlight(0)
              }}
              onBlur={() => setTimeout(() => setPileTypeahead(false), 150)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  setPileTypeahead(true)
                  setPileHighlight((h) =>
                    Math.max(0, Math.min(pileMatches.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1)))
                  )
                } else if (e.key === 'Enter') {
                  e.preventDefault()
                  const m = pileTypeahead ? pileMatches[pileHighlight] : null
                  if (m) choosePile(m.name)
                  else { setPileTypeahead(false); loadPile() }
                } else if (e.key === 'Escape') {
                  setPileTypeahead(false)
                }
              }}
            />
            {pileTypeahead && pileMatches.length ? (
              <div className="writing-pile-options" id="writing-pile-options" role="listbox">
                {pileMatches.map((x: any, i: number) => (
                  <button
                    key={x._id}
                    type="button"
                    role="option"
                    aria-selected={i === pileHighlight}
                    className={
                      'writing-row writing-pile-option' +
                      (i === pileHighlight ? ' writing-row-selected' : '')
                    }
                    onMouseEnter={() => setPileHighlight(i)}
                    onMouseDown={(e) => { e.preventDefault(); choosePile(x.name) }}
                  >
                    <span className="writing-browse-title">{x.name}</span>
                    {x.nick ? <span className="writing-row-meta">{x.nick}</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {pileStatus ? <p className="writing-empty">{pileStatus}</p> : null}
          {pileWorks.map((w: any) => (
            <React.Fragment key={w._id}>
              <button
                type="button"
                className="writing-row writing-browse-row"
                onClick={() => toggleWork(w)}
                title="Show this work's notes"
              >
                <span className="writing-browse-title">{w.name}</span>
                <span className="writing-row-meta">
                  {w.note_count ?? w.notes?.length ?? ''}
                </span>
              </button>
              {expandedWork === w._id
                ? workNotes.map((n: any) => (
                    <div key={n._id} className="writing-browse-note">
                      <button
                        type="button"
                        className="writing-row writing-browse-row"
                        onClick={() => n.nick && openNick(n.nick, activePane)}
                        title="Show on the scrap page"
                      >
                        <span className="writing-browse-nick">{n.nick}</span>
                        <span className="writing-browse-title">
                          {n.title || w.name}
                        </span>
                      </button>
                      {n.nick ? (
                        <button
                          type="button"
                          className="writing-browse-insert"
                          onClick={() => insertNickRef(n)}
                          title="Insert reference in the draft"
                        >
                          +
                        </button>
                      ) : null}
                    </div>
                  ))
                : null}
            </React.Fragment>
          ))}
          {pileNotes.length ? (
            <>
              <div className="writing-side-head writing-side-head-gap">
                <span>Pile notes</span>
                <span className="writing-side-note">{pileNotes.length}</span>
              </div>
              {pileNotes.map((n: any) => (
                <div key={n._id} className="writing-browse-note">
                  <button
                    type="button"
                    className="writing-row writing-browse-row"
                    onClick={() => n.nick && openNick(n.nick, activePane)}
                    title="Show on the scrap page"
                  >
                    <span className="writing-browse-nick">{n.nick}</span>
                    <span className="writing-browse-title">
                      {n.title || n.work?.name || 'Note'}
                    </span>
                  </button>
                  {n.nick ? (
                    <button
                      type="button"
                      className="writing-browse-insert"
                      onClick={() => insertNickRef(n)}
                      title="Insert reference in the draft"
                    >
                      +
                    </button>
                  ) : null}
                </div>
              ))}
            </>
          ) : null}
        </aside>

        <main className="writing-panes">
          {renderPane(0)}
          {renderPane(1)}
        </main>
      </div>
    </div>
  )
}
