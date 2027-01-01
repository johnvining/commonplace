import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  addFootnoteDefinition,
  currentHeadingIndex,
  DEFAULT_DISLIKED_PHRASES,
  encodeWritingUrl,
  findDislikedPhrases,
  insertFootnote,
  isPlainLeftClick,
  nickAt,
  normalizeDislikedPhrases,
  parseFootnotes,
  parseHeadings,
  parseMarkers,
  parseStartHere,
  parseWritingUrl,
  cleanSelectionForSearch,
  sentenceAt,
  bulletListState,
  toggleBulletList,
  WritingUrlState,
} from './writingPure'
import * as db from './Database'
import LiveEditor from './writingLiveEditor'
import { renderMarkdown } from './safeMarkdown'
import { linkifyNicks } from './writingPure'
import WorkCitationSpan from './WorkCitationSpan'
import YearUrlComboSpan from './YearUrlComboSpan'
import Note from './Note'
import ClickToCopyNick from './ClickToCopyNick'
import * as constants from './constants'
import { EditorView } from '@codemirror/view'
import { useNoteImages } from './useNoteImages'
import TopBarTimer from './TopBarTimer'
import writingFavicon from 'url:./favicon-writing.svg'
import writingFaviconDark from 'url:./favicon-writing-dark.svg'
import { useSurfaceFavicon } from './favicon'
import { setPageTitle } from './pageTitle'
import './writing.css'

// Writing surface, promoted to production (Dec 23, 2026):
// built and used daily; server persistence in Commonplace DB.
//
// Model: a piece has one editable draft, any number of frozen
// versions (snapshots of a draft), and multiple scrap pages.
// Everything is
// markdown. Two panes are visible at once; each pane can show any
// file of the piece — draft, a version, or a scrap pile — the same
// file in both panes or different files. Draft and scrap piles are
// editable; versions are read-only until restored.
//
// Storage is the Commonplace server (pieces/status/files), with
// localStorage as an offline cache and migration source. Export
// downloads the piece as markdown files
// bundled in one .md with file separators.

type FileKind = 'draft' | 'version' | 'scrap'
interface WritingFile {
  id: string
  kind: FileKind
  name: string
  text: string
  createdAt: string
}
// The one piece order everywhere (server list, local cache first
// paint, merged load): newest first, id as tiebreaker. Painting
// the cache in any other order reshuffles the sidebar/pieces
// list when the server answer lands.
export function sortPieces(pieces: Piece[]): Piece[] {
  return [...pieces].sort(
    (a, b) =>
      +new Date(b.updatedAt) - +new Date(a.updatedAt) ||
      String(a.id).localeCompare(String(b.id))
  )
}

// How long the editor waits for the server merge before it
// paints the local cache as the settled fallback (#642). The
// cache exists so writing works offline, so a hung server must
// not block the first paint forever; a late answer after the
// fallback is ignored, never swapped in over what was painted.
export const WRITING_SERVER_WAIT_MS = 5000

interface Piece {
  id: string
  title: string
  status?: string
  draftVersion: number
  // Commonplace pile linking this piece to its works/notes.
  // Empty means the default `Piece: <title>`.
  pileName?: string
  files: WritingFile[] // drafts, versions, scrap pages
  updatedAt: string
}

// A pane stack item: a Commonplace record opened from that pane.
// Opening a nick pushes it onto the stack of the pane it was
// opened from; it never modifies any file. Back pops it, down
// to the pane's file at the bottom of the stack.
interface StackItem {
  nick: string
  title: string
  meta: string
  body: string
  // Raw Commonplace record, for display like Commonplace
  // itself: images, take, citation, ideas/piles/people.
  note?: any
  record?: any
}

// An opened note is Commonplace's own Note card, exactly as it
// displays there (title, images, text, take, citation, pills,
// action bar with click-to-copy nick), not a writing-pane
// lookalike. Mode is local so edit/piles/ideas work in place;
// full text, never clamped like a list row.
function StackNote({ item, onRefetch }: { item: StackItem; onRefetch: () => void }) {
  const [mode, setMode] = useState(constants.note_modes.NO_SELECTION)
  const [imageReload, setImageReload] = useState(0)
  const noteId = item.note?._id
  const images: any[] = Array.isArray(item.note?.images) ? item.note.images : []
  const imageUrls = useNoteImages(noteId, images, true, imageReload)

  const reloadImages = () => {
    onRefetch()
    setImageReload((n) => n + 1)
  }
  const note = {
    ...item.note,
    nick: item.nick,
    imageUrls,
  }
  return (
    <Note
      key={note._id || item.nick}
      note={note}
      id={note._id}
      index={0}
      tabIndex={0}
      mode={mode}
      setNoteMode={(_id: string, m: string) => setMode(m)}
      refetchMe={onRefetch}
      getImagesForNoteAtIndex={reloadImages}
      showFullText={true}
    />
  )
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
      status: 'drafting',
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
      if (Array.isArray(parsed) && parsed.length) {
        // One editable draft at a time: any extra drafts from
        // the prototype become frozen versions.
        return sortPieces(parsed.map((piece: Piece) => {
          piece = { status: 'drafting', ...piece }
          let seenDraft = false
          return {
            ...piece,
            files: piece.files.map((f: WritingFile) => {
              if (f.kind !== 'draft') return f
              if (!seenDraft) { seenDraft = true; return f }
              return { ...f, kind: 'version' as FileKind }
            }),
          }
        }))
      }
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
  const valid = (id: string | undefined, fallback: string, pane: 0 | 1) => {
    if (pane === 1 && id === '__pile') return id
    const f = id ? piece?.files.find((x) => x.id === id) : undefined
    if (!f) return fallback
    // Drafting left, material right.
    if (pane === 0 && f.kind !== 'draft') return fallback
    if (pane === 1 && f.kind === 'draft' && scrap) return fallback
    return id!
  }
  return {
    pieceId: piece?.id || '',
    paneFiles: [
      valid(url.paneFiles?.[0], draft?.id || 'draft', 0),
      valid(url.paneFiles?.[1], scrap?.id || draft?.id || 'draft', 1),
    ],
    activePane: url.activePane ?? 0,
  }
}


// Consolidated icon buttons: one small set, title + aria-label
// carry the words.
const ICONS: Record<string, string> = {
  scrap: 'M4 3h8M4 8h8M4 13h5M12.5 11.5l2 2-4.5 1 1-4.5z',
  draft: 'M5 2h6l3 3v9H5zM11 2v3h3',
  scrapPage: 'M3 5h10v9H3zM5 5V3h10v9',
  version: 'M8 3a5 5 0 1 1-4.6 3M3 3v3h3M8 6v3l2 1.5',
  export: 'M8 2v8M5 7l3 3 3-3M3 13h10',
  hide: 'M2 8s2.5-4 6-4 6 4 6 4-2.5 4-6 4-6-4-6-4zM8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  show: 'M2 8s2.5-4 6-4 6 4 6 4-2.5 4-6 4-6-4-6-4zM3 13L13 3',
  rename: 'M11 2.5l2.5 2.5L6 12.5H3.5V10z',
  restore: 'M3 8a5 5 0 1 0 1.5-3.6M3 3v3h3',
  open: 'M6 3H3v10h10v-3M9 3h4v4M13 3L8 8',
  back: 'M10 3L5 8l5 5',
  plus: 'M8 3v10M3 8h10',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 3v3h-3',
  footnote: 'M5 3v10M3 3h4M8 13h5M10.5 10.5V13',
  heading: 'M2.5 3v10M8.5 3v10M2.5 8h6M11.5 5h2M11.5 8h2M11.5 11h2',
  image: 'M2.5 3.5h11v9h-11zM2.5 11l3-3 2.5 2.5L11 7.5l2.5 2.5M5.5 6a1 1 0 1 0 .01 0',
  related: 'M8 8h.01M8 5.5V3M8 13v-2.5M5.5 8H3M13 8h-2.5M6.2 6.2 4.5 4.5M11.5 11.5l-1.7-1.7M9.8 6.2l1.7-1.7M4.5 11.5l1.7-1.7',
}
function IconButton(props: {
  icon: string
  label: string
  onClick: () => void
  className?: string
  pressed?: boolean
}) {
  return (
    <button
      type="button"
      className={
        'writing-icon-btn' +
        (props.pressed ? ' writing-icon-btn-on' : '') +
        (props.className ? ' ' + props.className : '')
      }
      title={props.label}
      aria-label={props.label}
      aria-pressed={props.pressed}
      onClick={props.onClick}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={ICONS[props.icon]} />
      </svg>
    </button>
  )
}
const wordCount = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0)


// Separate page to browse all pieces: /writing/pieces
function WritingPieces() {
  useSurfaceFavicon(writingFavicon, writingFaviconDark)
  // Null until the server answers: painting the local cache
  // first (or the seed piece on a fresh browser) and then
  // replacing it with the server list is the load-one-thing-
  // then-another fault. The cache is the fallback only when
  // the server has nothing or cannot be reached.
  const [pieces, setPieces] = useState<Piece[] | null>(null)
  // Pieces store the pile by name only; resolve names to ids
  // so the pile link can go to the pile page.
  const [pileIds, setPileIds] = useState<Record<string, string>>({})
  useEffect(() => { setPageTitle('writing') }, [])
  useEffect(() => {
    db.getWritingPieces().then((res: any) => {
      const server: Piece[] = res?.data?.data || []
      setPieces(server.length ? sortPieces(server) : load())
    }).catch(() => setPieces(load()))
  }, [])
  useEffect(() => {
    const names = [...new Set((pieces ?? []).map((p) => p.pileName).filter(Boolean))] as string[]
    names.filter((n) => !pileIds[n]).forEach((name) => {
      db.getSuggestions('pile', name).then((res: any) => {
        const pile = (res?.data?.data || []).find(
          (x: any) => x.name?.toLowerCase() === name.trim().toLowerCase())
        if (pile?._id) setPileIds((m) => ({ ...m, [name]: pile._id }))
      }).catch(() => {})
    })
  }, [pieces])
  const setStatus = (piece: Piece, status: string) => {
    const next = { ...piece, status, updatedAt: now() }
    setPieces((all) => (all ?? []).map((p) => (p.id === piece.id ? next : p)))
    db.saveWritingPiece(next).catch(() => {})
  }
  return (
    <div className="writing writing-pieces-page">
      <header className="writing-top">
        <a className="writing-brand" href="/writing">writing</a>
        <span className="writing-top-timer"><TopBarTimer /></span>
      </header>
      <main className="writing-pieces-list">
        <h1>Pieces</h1>
        {pieces === null ? <p className="writing-empty">Loading…</p> : pieces.map((p) => {
          const href = `/writing?piece=${encodeURIComponent(p.id)}`
          // Title already comes from the linked pile, so naming
          // the pile again just duplicates it. Show it only
          // when it differs; unlinked gets a quiet indicator.
          const pileShort = (p.pileName || '').replace(/^Piece:\s*/, '')
          const pileNote = !p.pileName ? 'unlinked'
            : pileShort !== p.title ? p.pileName : 'pile'
          const pileId = p.pileName ? pileIds[p.pileName] : null
          return (
            <div key={p.id} className="writing-piece-row"
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return
                if ((e.target as HTMLElement).closest('button, a')) return
                window.location.href = href
              }}>
              <a className="writing-piece-title" href={href} title={p.title}>
                {p.title}
              </a>
              {pileId ? (
                <a className="writing-piece-pile writing-piece-pile-link"
                  href={`/pile/${pileId}`} title={p.pileName}>
                  {pileNote} ↗
                </a>
              ) : (
                <span className={'writing-piece-pile' + (p.pileName ? '' : ' writing-piece-unlinked')}
                  title={p.pileName || 'No pile linked'}>
                  {pileNote}
                </span>
              )}
              <span className="writing-status-group" role="group" aria-label={`Status of ${p.title}`}>
                {['idea', 'drafting', 'revising', 'done', 'published'].map((st) => (
                  <button key={st} type="button"
                    className={'writing-status-btn' + ((p.status || 'drafting') === st ? ' writing-status-btn-on' : '')}
                    onClick={() => setStatus(p, st)}>{st}</button>
                ))}
              </span>
            </div>
          )
        })}
      </main>
    </div>
  )
}

export default function Writing() {
  useSurfaceFavicon(writingFavicon, writingFaviconDark)
  if (window.location.pathname === '/writing/pieces') return <WritingPieces />
  // Null until the first paint is settled (#642): painting the
  // localStorage cache (or the seed piece on a fresh browser)
  // and then replacing it with the server merge swaps the
  // sidebar set and possibly the open draft after first paint.
  // The cache is painted only as the fallback when the server
  // answers with nothing, fails, or hangs (see the mount effect
  // below); same rule as /writing/pieces and the #640/#641 views.
  const [pieces, setPieces] = useState<Piece[] | null>(null)
  // Refresh stays on the same work: piece, panes, and active
  // pane are read from the URL once the settled pieces arrive
  // and kept in sync (replaceState, so no history spam) on every
  // change. A piece link may name a piece that is not in
  // localStorage yet, so resolution waits for the settled set;
  // the URL sync below must not overwrite ?piece= before that.
  const initialSearch = useRef(window.location.search)
  const [pieceId, setPieceId] = useState<string>('')
  // Two panes, each pointing at a file id of the current piece.
  const [paneFiles, setPaneFiles] = useState<[string, string]>(['draft', 'draft'])
  const [activePane, setActivePane] = useState<0 | 1>(0)
  const [savedAt, setSavedAt] = useState('')
  const [serverLoaded, setServerLoaded] = useState(false)
  const savedJson = useRef<Record<string, string>>({})
  // Consecutive autosave failures, for retry backoff. Survives
  // effect re-runs so typing during an outage does not reset
  // the backoff and hammer a down server.
  const saveFailures = useRef(0)
  const [nickStatus, setNickStatus] = useState('')
  // Nick under the editor cursor, per pane: offered as an
  // "Open n053993" button in the pane head.
  const [cursorNick, setCursorNick] = useState<[string | null, string | null]>([null, null])
  // Heading section the cursor is under, per pane (file + heading
  // offset), so the outline can bold the section being written in.
  const [cursorSection, setCursorSection] = useState<
    [{ fileId: string; headingOffset: number } | null, { fileId: string; headingOffset: number } | null]
  >([null, null])
  // Per-pane stack of opened records, above the pane's file.
  const [paneStacks, setPaneStacks] = useState<[StackItem[], StackItem[]]>([[], []])
  // Layout rule: drafting always in the left pane, material
  // (versions, scrap pages, opened records) always in the
  // right pane. The right pane collapses.
  const [rightCollapsed, setRightCollapsed] = useState<boolean>(
    () => localStorage.getItem('writing-material-hidden') === '1'
  )
  useEffect(() => {
    localStorage.setItem('writing-material-hidden', rightCollapsed ? '1' : '0')
  }, [rightCollapsed])
  const [fontSize, setFontSize] = useState<number>(() => {
    const v = Number(localStorage.getItem('writing-font-size'))
    return v >= 12 && v <= 22 ? v : 15
  })
  useEffect(() => { localStorage.setItem('writing-font-size', String(fontSize)) }, [fontSize])
  // Hide headers: heading lines collapse to a small icon
  // marker in both panes; click a marker to reveal/edit that
  // heading. Display only — markdown is unchanged. Persisted.
  const [hideHeaders, setHideHeaders] = useState<boolean>(
    () => localStorage.getItem('writing-hide-headers') === '1'
  )
  useEffect(() => {
    localStorage.setItem('writing-hide-headers', hideHeaders ? '1' : '0')
  }, [hideHeaders])
  // Disliked phrases, subtly highlighted in both panes. The
  // list lives on the server (seeded quite/quiet/quietly/seems/on the one
  // hand); the seed shows until the server answers.
  const [dislikedPhrases, setDislikedPhrases] = useState<string[]>(
    DEFAULT_DISLIKED_PHRASES
  )
  const [phraseInput, setPhraseInput] = useState('')
  useEffect(() => {
    let cancelled = false
    db.getWritingConfig()
      .then((res: any) => {
        const list = res?.data?.data?.dislikedPhrases
        if (!cancelled && Array.isArray(list))
          setDislikedPhrases(normalizeDislikedPhrases(list))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])
  const saveDislikedPhrases = (next: string[]) => {
    const list = normalizeDislikedPhrases(next)
    setDislikedPhrases(list)
    db.saveWritingConfig(list)
      .then((res: any) => {
        const saved = res?.data?.data?.dislikedPhrases
        if (Array.isArray(saved)) setDislikedPhrases(normalizeDislikedPhrases(saved))
      })
      .catch(() => setNickStatus('phrase list save failed — will retry on next change'))
  }
  const [pileWorks, setPileWorks] = useState<any[]>([])
  const [pileNotes, setPileNotes] = useState<any[]>([])
  const [pileStatus, setPileStatus] = useState('')
  const [pileLinked, setPileLinked] = useState<boolean | null>(null)
  const [expandedWork, setExpandedWork] = useState<string | null>(null)
  // Typeahead for piece association: all piles, fetched once on
  // first focus, filtered as you type. Piece: piles rank first.
  const [pileOptions, setPileOptions] = useState<any[] | null>(null)
  const [pileTypeahead, setPileTypeahead] = useState(false)
  const [pileHighlight, setPileHighlight] = useState(0)
  // Local pile input: typing must not snap back to the default
  // `Piece: <title>` when cleared; commit only on choose/Enter/blur.
  const [pileInput, setPileInput] = useState<string | null>(null)
  const pileLoadSeq = useRef(0)
  const pileInputRef = useRef<HTMLInputElement | null>(null)
  const [workNotes, setWorkNotes] = useState<any[]>([])
  // Related ideas: embedding search over Commonplace notes for
  // the selected sentence, shown in the material pane.
  const [related, setRelated] = useState<any>(null)
  const [relatedStatus, setRelatedStatus] = useState('')
  const relatedSeq = useRef(0)
  // Selection affordance: same bottom bar as the article
  // highlight bar (.article-selection-bar + .button.compact),
  // not a new popover. Shown while text is selected.
  const [selBar, setSelBar] = useState<{
    pane: 0 | 1; fileId: string; text: string; from: number; to: number
  } | null>(null)
  const editors = [useRef<EditorView | null>(null), useRef<EditorView | null>(null)]
  const piecesRef = useRef<Piece[]>([])
  piecesRef.current = pieces ?? []

  const piece = (pieces ?? []).find((p) => p.id === pieceId) || (pieces ?? [])[0]
  const drafts = piece?.files.filter((f) => f.kind === 'draft') || []
  const draft = drafts[0]
  const versions = piece?.files.filter((f) => f.kind === 'version') || []
  const scraps = piece?.files.filter((f) => f.kind === 'scrap') || []

  // Server is truth; localStorage is cache + migration source.
  // On load: fetch server pieces, merge with local by id keeping
  // the newer updatedAt, import the merged set, then autosave.
  // Nothing paints until that merge settles (#642): the cache is
  // read here, never painted first. If the server fails or does
  // not answer within WRITING_SERVER_WAIT_MS, the cache paints as
  // the settled fallback and any late answer is ignored, so the
  // painted set never swaps; autosave then carries the cache to
  // the server when it is back, as it does after any outage.
  useEffect(() => {
    let cancelled = false
    const local = load()
    const paintFallback = () => {
      if (cancelled) return
      cancelled = true
      const s = resolveUrlState(local, initialSearch.current)
      setPieces(local)
      setPieceId(s.pieceId)
      setPaneFiles(s.paneFiles)
      setActivePane(s.activePane)
      setServerLoaded(true)
      setNickStatus('server unavailable — saving in this browser')
    }
    const waitTimer = window.setTimeout(paintFallback, WRITING_SERVER_WAIT_MS)
    ;(async () => {
      try {
        const server: Piece[] = (await db.getWritingPieces())?.data?.data || []
        if (cancelled) return
        const byId = new Map<string, Piece>()
        for (const p of server) byId.set(p.id, { status: 'drafting', ...p })
        for (const p of local) {
          // Drop an untouched seed when the server already has pieces.
          if (server.length && !server.some((x) => x.id === p.id) &&
              p.files.some((f) => f.text.includes('TODO: find the opening image'))) continue
          const cur = byId.get(p.id)
          if (!cur || new Date(p.updatedAt) > new Date(cur.updatedAt)) byId.set(p.id, p)
        }
        let merged = sortPieces([...byId.values()])
        // Import anything the server does not have (or has older).
        const toImport = merged.filter((p) => {
          const srv = server.find((x) => x.id === p.id)
          return !srv || new Date(p.updatedAt) > new Date(srv.updatedAt)
        })
        if (toImport.length) {
          const res: Piece[] = (await db.importWritingPieces(toImport))?.data?.data || []
          if (res.length) merged = sortPieces(res)
        }
        if (cancelled) return
        cancelled = true
        window.clearTimeout(waitTimer)
        savedJson.current = Object.fromEntries(merged.map((p) => [p.id, JSON.stringify(p)]))
        setPieces(merged)
        // Land on the piece the link named. Nothing has painted
        // yet, so there is no earlier pick to preserve.
        const s = resolveUrlState(merged, initialSearch.current)
        setPieceId(s.pieceId)
        setPaneFiles(s.paneFiles)
        setActivePane(s.activePane)
        setServerLoaded(true)
        setSavedAt(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
      } catch {
        window.clearTimeout(waitTimer)
        paintFallback()
      }
    })()
    return () => { cancelled = true; window.clearTimeout(waitTimer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!pieces) return
    localStorage.setItem(KEY, JSON.stringify(pieces))
    if (!serverLoaded) return
    const dirtyNow = () =>
      piecesRef.current.filter(
        (p) => savedJson.current[p.id] !== JSON.stringify(p)
      )
    if (!dirtyNow().length) return
    let cancelled = false
    let timer: number | undefined
    // Autosave with retry: a failed save (502 during a deploy,
    // server down) retries with backoff until it lands, instead
    // of waiting for the next keystroke. The latest text is
    // re-read on each attempt, so retries never resurrect a
    // stale copy. Failures are silent (no toast per attempt);
    // the status line says what is happening.
    const attempt = async () => {
      let failed = false
      for (const p of dirtyNow()) {
        try {
          await db.saveWritingPiece(p)
          savedJson.current[p.id] = JSON.stringify(p)
        } catch {
          failed = true
        }
      }
      if (cancelled) return
      if (!failed && !dirtyNow().length) {
        if (saveFailures.current > 0) setNickStatus('saved')
        saveFailures.current = 0
        setSavedAt(
          new Date().toLocaleTimeString([], {
            hour: 'numeric',
            minute: '2-digit',
          })
        )
        return
      }
      saveFailures.current += 1
      const delay = Math.min(
        30000,
        2000 * 2 ** Math.min(saveFailures.current - 1, 4)
      )
      setNickStatus(
        `save failed — kept in this browser, retrying in ${Math.round(delay / 1000)}s`
      )
      timer = window.setTimeout(attempt, delay)
    }
    timer = window.setTimeout(attempt, saveFailures.current ? 2000 : 800)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [pieces, serverLoaded])

  useEffect(() => {
    setPageTitle('writing')
  }, [])

  useEffect(() => {
    if (!pieceId || !serverLoaded) return
    const search = '?' + encodeWritingUrl({ pieceId, paneFiles, activePane })
    if (window.location.search !== search) {
      window.history.replaceState(
        null,
        '',
        window.location.pathname + search + window.location.hash
      )
    }
  }, [pieceId, paneFiles, activePane, serverLoaded])

  // Back/forward or a pasted link: re-apply the URL state.
  useEffect(() => {
    const onPop = () => {
      const s = resolveUrlState(piecesRef.current, window.location.search)
      setPieceId(s.pieceId)
      setPaneFiles(s.paneFiles)
      setActivePane(s.activePane)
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
        if (!pieces) return
        localStorage.setItem(KEY, JSON.stringify(pieces))
        const dirty = pieces.filter(
          (p) => savedJson.current[p.id] !== JSON.stringify(p)
        )
        if (!dirty.length) {
          setNickStatus('saved')
          return
        }
        setNickStatus('saving…')
        Promise.all(
          dirty.map((p) =>
            db
              .saveWritingPiece(p)
              .then(() => {
                savedJson.current[p.id] = JSON.stringify(p)
              })
          )
        )
          .then(() => {
            saveFailures.current = 0
            setSavedAt(
              new Date().toLocaleTimeString([], {
                hour: 'numeric',
                minute: '2-digit',
              })
            )
            setNickStatus('saved')
          })
          .catch(() => {
            // Autosave's retry loop still owns this: the piece
            // stays dirty, so it keeps retrying with backoff.
            setNickStatus('save failed — kept in this browser, retrying')
          })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pieces])

  const pileName = piece?.pileName || (piece ? `Piece: ${piece.title}` : '')
  useEffect(() => {
    // The previous piece's material must not paint under the
    // new piece while its pile loads.
    setPileWorks([])
    setPileNotes([])
    setExpandedWork(null)
    setWorkNotes([])
    if (piece) loadPile()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [piece?.id])

  const activeFile = piece?.files.find((f) => f.id === paneFiles[activePane]) || draft
  const markerFile = activeFile?.kind === 'draft' ? activeFile : draft
  const markers = useMemo(
    () => (markerFile ? parseMarkers(markerFile.text) : []),
    [markerFile?.text, markerFile?.id]
  )
  // START HERE resume markers across the editable files
  // (draft + scrap pages; frozen versions would duplicate).
  const startHere = useMemo(
    () =>
      (piece?.files || [])
        .filter((f) => f.kind !== 'version')
        .flatMap((f) => parseStartHere(f.text).map((m) => ({ ...m, file: f }))),
    [piece?.files]
  )
  const headings = useMemo(
    () => (activeFile ? parseHeadings(activeFile.text) : []),
    [activeFile?.text, activeFile?.id]
  )
  // Outline dot: the heading section (last heading at or before
  // the marker, same section rule as the current-section bar)
  // contains a START HERE in the file the outline shows. The
  // accent bar/shading alone means "writing here now".
  const startHereSections = useMemo(() => {
    const offsets = new Set<number>()
    if (!activeFile) return offsets
    for (const m of startHere) {
      if (m.file.id !== activeFile.id) continue
      const idx = currentHeadingIndex(headings, m.offset)
      if (idx >= 0) offsets.add(headings[idx].offset)
    }
    return offsets
  }, [startHere, headings, activeFile?.id])
  const footnotes = useMemo(
    () => (activeFile ? parseFootnotes(activeFile.text) : { refs: [], definitions: [], missing: [] }),
    [activeFile?.text, activeFile?.id]
  )

  // Every hook must run before the Loading gate below (#642):
  // hooks declared after an early return are skipped on the
  // loading render and React crashes when the settled render
  // calls them ("Rendered more hooks than during the previous
  // render"). These refs and the related-search shortcut belong
  // to helpers defined further down; they live here so the hook
  // count is the same on both paints.
  const imageInputRef = useRef<HTMLInputElement>(null)
  const imageTargetRef = useRef<{ pane: 0 | 1; file: WritingFile } | null>(null)
  const pileSearchSeq = useRef(0)
  const workNotesSeq = useRef(0)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault()
        if (!pieces) return
        searchRelated()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePane, paneFiles, piece, pieces])

  if (pieces === null)
    return (
      <div className="writing">
        <p className="writing-empty">Loading…</p>
      </div>
    )

  if (!piece || !draft) return null

  function updatePiece(fn: (p: Piece) => Piece) {
    setPieces((all) => (all ?? []).map((p) => (p.id === piece.id ? { ...fn(p), updatedAt: now() } : p)))
  }

  function setFileText(fileId: string, text: string) {
    updatePiece((p) => ({
      ...p,
      files: p.files.map((f) => (f.id === fileId ? { ...f, text } : f)),
    }))
  }

  function clearStack(pane: 0 | 1) {
    setPaneStacks((st) => {
      if (!st[pane].length) return st
      const next: [StackItem[], StackItem[]] = [[...st[0]], [...st[1]]]
      next[pane] = []
      return next
    })
  }

  function popStack(pane: 0 | 1) {
    setPaneStacks((st) => {
      const next: [StackItem[], StackItem[]] = [[...st[0]], [...st[1]]]
      next[pane] = next[pane].slice(0, -1)
      return next
    })
  }

  function newPiece() {
    const p: Piece = {
      id: uid(),
      title: 'Untitled piece',
      status: 'drafting',
      draftVersion: 1,
      updatedAt: now(),
      files: [
        { id: 'draft', kind: 'draft', name: 'Main draft', text: '# Untitled piece\n\n', createdAt: now() },
        { id: uid(), kind: 'scrap', name: 'Scrap page', text: '', createdAt: now() },
      ],
    }
    setPieces((all) => [p, ...(all ?? [])])
    setPaneStacks([[], []])
    setPieceId(p.id)
    setPaneFiles(['draft', p.files[1].id])
  }

  // Only one editable draft at a time. New draft freezes the
  // current draft AND every scrap page as versions, and starts
  // the new editable draft/scrap pages from that same text.
  function newDraft() {
    const source = draft!
    const frozen: WritingFile = {
      id: uid(),
      kind: 'version',
      name: `${source.name} v${piece.draftVersion} — ${new Date().toLocaleDateString()}`,
      text: source.text,
      createdAt: now(),
    }
    const next: WritingFile = {
      id: uid(),
      kind: 'draft',
      name: 'Main draft',
      text: source.text,
      createdAt: now(),
    }
    const frozenScraps: WritingFile[] = scraps.map((f) => ({
      id: uid(),
      kind: 'version',
      name: `${f.name} v${piece.draftVersion} — ${new Date().toLocaleDateString()}`,
      text: f.text,
      createdAt: now(),
    }))
    const nextScraps: WritingFile[] = scraps.map((f) => ({
      id: uid(),
      kind: 'scrap',
      name: f.name,
      text: f.text,
      createdAt: now(),
    }))
    updatePiece((p) => ({
      ...p,
      draftVersion: p.draftVersion + 1,
      files: [
        ...p.files.filter((f) => f.kind === 'version'),
        frozen,
        ...frozenScraps,
        next,
        ...nextScraps,
      ],
    }))
    clearStack(0)
    setRightCollapsed(false)
    setPaneFiles((pf) => [next.id, frozen.id])
    setActivePane(0)
    setNickStatus(`froze v${piece.draftVersion} draft and scrap; new draft started from it`)
  }

  function renameFile(file: WritingFile) {
    const name = window.prompt('Name', file.name)
    if (!name) return
    updatePiece((p) => ({
      ...p,
      files: p.files.map((f) => (f.id === file.id ? { ...f, name } : f)),
    }))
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
    clearStack(0)
    setPaneFiles((pf) => [targetDraft.id, pf[1]])
    setActivePane(0)
  }

  function newScrapPile() {
    const name = window.prompt('Scrap page name', `Scrap page ${scraps.length + 1}`)
    if (!name) return
    const f: WritingFile = { id: uid(), kind: 'scrap', name, text: '', createdAt: now() }
    updatePiece((p) => ({ ...p, files: [...p.files, f] }))
    setRightCollapsed(false)
    setPaneFiles((pf) => [pf[0], f.id])
  }

  // Send the active pane's selection (or current line) to a scrap
  // pile, removing it from the draft if it came from the draft.
  function sendToScrap(pane: 0 | 1 = activePane) {
    const view = editors[pane].current
    const file = piece.files.find((f) => f.id === paneFiles[pane]) || activeFile
    if (!view || !file || file.kind === 'version') return
    let start = view.state.selection.main.from
    let end = view.state.selection.main.to
    if (start === end) {
      start = file.text.lastIndexOf('\n', start - 1) + 1
      const nl = file.text.indexOf('\n', end)
      end = nl === -1 ? file.text.length : nl
    }
    const chunk = file.text.slice(start, end).trim()
    if (!chunk) return
    const otherFile = piece.files.find((f) => f.id === paneFiles[1 - pane])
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


  // Selection-bar bullet toggle (Ctrl+Shift+B in the editor):
  // make/unmake a bulleted list over the selected lines. The
  // bar stays up with the same words selected, so toggling
  // again unmakes it; one dispatch, one undo step.
  function toggleBulletsInPane(pane: 0 | 1) {
    const view = editors[pane].current
    if (!view) return
    const sel = view.state.selection.main
    const doc = view.state.doc.toString()
    const r = toggleBulletList(doc, sel.from, sel.to)
    if (r.text !== doc) {
      const start = doc.lastIndexOf('\n', Math.max(0, sel.from - 1)) + 1
      let end = doc.indexOf('\n', sel.to)
      if (end === -1) end = doc.length
      view.dispatch({
        changes: { from: start, to: end, insert: r.text.slice(start, end + (r.text.length - doc.length)) },
        selection: { anchor: r.anchor, head: r.head },
        scrollIntoView: true,
      })
    }
    view.focus()
    setSelBar((cur) =>
      cur && cur.pane === pane
        ? { ...cur, from: r.anchor, to: r.head, text: r.text.slice(r.anchor, r.head).trim() }
        : cur
    )
  }

  // Related ideas: embed the selection (or the sentence at the
  // cursor) and rank Commonplace notes by embedding similarity.
  // Results land in the material pane; clicking a note opens it
  // on the stack, + inserts its reference in the draft.
  async function searchRelated(pane: 0 | 1 = activePane) {
    const view = editors[pane].current
    const file = piece.files.find((f) => f.id === paneFiles[pane]) || activeFile
    if (!view || !file) return
    const sel = view.state.selection.main
    const query = sel.from !== sel.to
      ? cleanSelectionForSearch(view.state.doc.sliceString(sel.from, sel.to))
      : sentenceAt(view.state.doc.toString(), sel.head)
    if (query.length < 3) { setNickStatus('select a sentence first'); return }
    const seq = ++relatedSeq.current
    setRightCollapsed(false)
    clearStack(1)
    setPaneFiles((pf) => [pf[0], '__related'])
    setRelated(null)
    setRelatedStatus('searching Commonplace…')
    try {
      const data = (await db.getWritingRelated(query))?.data?.data
      if (seq !== relatedSeq.current) return
      setRelated(data)
      setRelatedStatus(data?.notes?.length ? '' : 'nothing related found')
    } catch (e: any) {
      if (seq !== relatedSeq.current) return
      setRelatedStatus(e?.response?.data?.message || 'related search failed')
    }
  }
  function jumpTo(offset: number, fileId: string) {
    const kind = piece.files.find((f) => f.id === fileId)?.kind
    let pane = kind === 'draft' ? 0 : 1
    if (pane === 1) setRightCollapsed(false)
    clearStack(pane as 0 | 1)
    if (paneFiles[pane] !== fileId) {
      setPaneFiles((pf) => {
        const next: [string, string] = [...pf]
        next[pane] = fileId
        return next
      })
    }
    setActivePane(pane as 0 | 1)
    // Wait until the pane actually shows this file (it may have
    // been showing another file), then
    // put the caret on the heading and scroll it near the top.
    const targetText = piece.files.find((f) => f.id === fileId)?.text
    let tries = 0
    const attempt = () => {
      const view = editors[pane].current
      if (
        (!view || (targetText !== undefined && view.state.doc.toString() !== targetText)) &&
        tries++ < 30
      ) {
        requestAnimationFrame(attempt)
        return
      }
      if (!view) return
      const at = Math.min(offset, view.state.doc.length)
      view.dispatch({
        selection: { anchor: at },
        effects: EditorView.scrollIntoView(at, { y: 'start', yMargin: 64 }),
      })
      view.focus()
    }
    requestAnimationFrame(attempt)
  }

  // Footnotes: click a superscript reference to jump to its
  // definition (creating it first when missing); click a
  // definition's number to jump back to the first reference.
  function openFootnote(label: string, kind: 'ref' | 'definition', file: WritingFile) {
    const parsed = parseFootnotes(file.text)
    if (kind === 'definition') {
      const ref = parsed.refs.find((r) => r.label === label)
      if (ref) jumpTo(ref.offset, file.id)
      return
    }
    const def = parsed.definitions.find((d) => d.label === label && !d.duplicate)
    if (def) {
      jumpTo(def.textOffset, file.id)
    } else if (file.kind !== 'version') {
      const added = addFootnoteDefinition(file.text, label)
      setFileText(file.id, added.text)
      jumpTo(added.textOffset, file.id)
      setNickStatus(`footnote ${label}: definition added at the end`)
    }
  }

  // Insert a footnote at the pane editor's cursor and land in
  // its new definition, ready to type.
  function insertFootnoteInPane(pane: 0 | 1, file: WritingFile) {
    const view = editors[pane].current
    if (!view || file.kind === 'version') return
    const result = insertFootnote(view.state.doc.toString(), view.state.selection.main.to)
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: result.text },
      selection: { anchor: result.textOffset },
      scrollIntoView: true,
    })
    view.focus()
  }

  // Images: paste, drop, or the pane-head image button uploads
  // to the server and inserts markdown at the cursor. A plain
  // placeholder lands first so typing can continue; it is
  // replaced by ![alt](url) when the upload lands, removed on
  // failure with the error in the pane footer status.
  async function insertImages(pane: 0 | 1, file: WritingFile, files: File[], view?: EditorView) {
    const v = view || editors[pane].current
    if (!v || file.kind === 'version' || !files.length) return
    for (const f of files) {
      const alt = (f.name || 'image').replace(/\.[a-z0-9]+$/i, '')
        .replace(/[\[\]()]/g, ' ').trim() || 'image'
      const placeholder = `![Uploading ${alt}…]()`
      const sel = v.state.selection.main
      const before = v.state.doc.sliceString(Math.max(0, sel.from - 1), sel.from)
      const insert = (sel.from > 0 && before !== '\n' ? '\n\n' : '') + placeholder + '\n\n'
      v.dispatch({
        changes: { from: sel.from, to: sel.to, insert },
        selection: { anchor: sel.from + insert.length },
        scrollIntoView: true,
      })
      v.focus()
      try {
        const res: any = await db.uploadWritingImage(f, f.name || 'image.png')
        const url = res?.data?.data?.url
        if (!url) throw new Error('no URL returned')
        const doc = v.state.doc.toString()
        const at = doc.indexOf(placeholder)
        if (at >= 0)
          v.dispatch({ changes: { from: at, to: at + placeholder.length, insert: `![${alt}](${url})` } })
        setNickStatus(`image added: ${alt}`)
      } catch (e: any) {
        const doc = v.state.doc.toString()
        const at = doc.indexOf(placeholder)
        if (at >= 0) v.dispatch({ changes: { from: at, to: at + placeholder.length, insert: '' } })
        setNickStatus('image upload failed: ' + (e?.response?.data?.message || e?.message || e))
      }
    }
  }

  // Browsing panel: works and notes linked to this piece through
  // its Commonplace pile (`Piece: <title>` by default).
  // Pile search goes through the autocomplete endpoint, NOT
  // pile/all: that list is capped at the first 100 piles, so
  // e.g. "Piece: Computers, The teenage years" never appeared.
  async function searchPiles(query: string) {
    const q = query.trim()
    if (!q) { setPileOptions([]); return [] }
    const seq = ++pileSearchSeq.current
    try {
      const piles = (await db.getSuggestions('pile', q))?.data?.data || []
      if (seq === pileSearchSeq.current) setPileOptions(piles)
      return piles
    } catch {
      return []
    }
  }
  async function fetchPileOptions(query: string = pileInput ?? pileName) {
    return searchPiles(query)
  }

  const pileMatches = (() => {
    if (!pileOptions) return []
    const q = (pileInput ?? pileName).trim().toLowerCase()
    const rank = (name: string) => {
      const n = name.toLowerCase()
      if (n === q) return 0
      if (n.startsWith('piece:')) return 1
      if (n.startsWith(q)) return 2
      return 3
    }
    return [...pileOptions]
      .sort((a: any, b: any) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
      .slice(0, 12)
  })()

  function choosePile(name: string) {
    // Piece title is the pile name minus the `Piece: ` prefix.
    const title = name.replace(/^piece:\s*/i, '')
    updatePiece((p) => ({ ...p, pileName: name, title }))
    setPileInput(null)
    setPileTypeahead(false)
    loadPile(name)
  }

  // Header link control: open material pane on the pile browser
  // and focus the typeahead, wherever the pane currently is.
  function openPileLink() {
    setRightCollapsed(false)
    clearStack(1)
    setPaneFiles((pf) => [pf[0], '__pile'])
    setTimeout(() => { pileInputRef.current?.focus(); pileInputRef.current?.select() }, 50)
  }

  async function loadPile(name: string = pileName) {
    const seq = ++pileLoadSeq.current
    setPileStatus(`loading ${name}…`)
    try {
      let piles = await searchPiles(name)
      let pile = piles.find(
        (x: any) => x.name?.toLowerCase() === name.trim().toLowerCase()
      )
      if (!pile) {
        piles = await searchPiles(name.replace(/^piece:\s*/i, ''))
        pile = piles.find(
          (x: any) => x.name?.toLowerCase() === name.trim().toLowerCase()
        )
      }
      if (seq !== pileLoadSeq.current) return
      if (!pile) {
        setPileWorks([])
        setPileNotes([])
        setPileLinked(false)
        setPileStatus(`No pile named “${name}”`)
        return
      }
      setPileLinked(true)
      // Title comes from the linked pile: `Piece: X` -> `X`.
      const derivedTitle = pile.name.replace(/^piece:\s*/i, '')
      if (derivedTitle && derivedTitle !== piece.title)
        updatePiece((p) => ({ ...p, pileName: pile.name, title: derivedTitle }))
      const [works, notes] = await Promise.all([
        db.getRecordsWithFilter(db.types.work, db.types.pile, pile._id),
        db.getNotesPageForEntity(db.types.pile, pile._id, 1),
      ])
      if (seq !== pileLoadSeq.current) return
      setPileWorks(works?.data?.data || [])
      setPileNotes(notes?.data?.data || [])
      setPileStatus('')
    } catch {
      setPileLinked(false)
      setPileStatus('Could not load pile')
    }
  }

  async function toggleWork(work: any) {
    const seq = ++workNotesSeq.current
    if (expandedWork === work._id) {
      setExpandedWork(null)
      return
    }
    setExpandedWork(work._id)
    setWorkNotes([])
    try {
      const notes = await db.getNotesPageForEntity(db.types.work, work._id, 1)
      // A slower earlier expansion must not land its notes
      // under the work expanded since.
      if (seq === workNotesSeq.current)
        setWorkNotes(notes?.data?.data || [])
    } catch {}
  }

  // Insert `- \`n053993\` Title` at the cursor in the active draft.
  function insertNickRef(note: any) {
    const file = activeFile?.kind === 'draft' ? activeFile : draft!
    const view = editors[activePane].current
    const ref = `- \`${note.nick}\` ${note.title || note.work?.name || ''}`.trimEnd() + '\n'
    const at =
      view && paneFiles[activePane] === file.id
        ? view.state.selection.main.head
        : file.text.length
    setFileText(file.id, file.text.slice(0, at) + ref + file.text.slice(at))
    setNickStatus(`${note.nick} inserted in ${file.name}`)
  }

  // A nick is a pill in the hybrid editor; clicking it (or
  // the pane-head button
  // when the cursor is on it, or a note in the browsing panel)
  // fetches the record and pushes it as a new stack item on the
  // pane it was opened from. No file is modified. Back in the
  // pane head pops the stack, down to the pane's file.
  async function openNick(nick: string, _fromPane: 0 | 1) {
    // Material always goes in the right pane stack, wherever
    // the nick was clicked; drafting stays on the left.
    const fromPane: 0 | 1 = 1
    setRightCollapsed(false)
    setActivePane(1)
    if (paneStacks[1][paneStacks[1].length - 1]?.nick === nick) return
    setNickStatus(`loading ${nick}…`)
    try {
      let title = nick
      let meta = ''
      let body = ''
      let note: any
      let record: any
      if (nick[0] === 'n') {
        note = (await db.getNoteByNick(nick))?.data?.data?.[0]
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
        record = Array.isArray(raw) ? raw[0] : raw
        if (!record) throw new Error('not found')
        title = record.name || record.title || nick
        body = record.text || record.description || ''
      }
      setPaneStacks((st) => {
        const next: [StackItem[], StackItem[]] = [[...st[0]], [...st[1]]]
        if (next[fromPane][next[fromPane].length - 1]?.nick !== nick)
          next[fromPane] = [...next[fromPane], { nick, title, meta, body, note, record }]
        return next
      })
      setNickStatus('')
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

  function fileOptions(pane: 0 | 1) {
    return (
      <>
        {pane === 0 ? (
          <optgroup label="Drafts">
            {drafts.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {pane === 1 && versions.length ? (
          <optgroup label="Versions">
            {versions.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {pane === 1 && scraps.length ? (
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


  // After an in-place edit in the opened note, reload it into
  // the stack so pills/citation match the server.
  async function refetchStackNote(nick: string) {
    try {
      const note = (await db.getNoteByNick(nick))?.data?.data?.[0]
      if (!note) return
      setPaneStacks((st) => {
        const next: [StackItem[], StackItem[]] = [[...st[0]], [...st[1]]]
        for (const p of [0, 1] as const)
          next[p] = next[p].map((it) =>
            it.nick === nick
              ? { ...it, note, title: note.title || note.work?.name || nick, body: note.text || '' }
              : it
          )
        return next
      })
    } catch {
      // Keep showing the copy we have.
    }
  }

  // An opened note is Commonplace's Note card itself (see
  // StackNote). Other records keep the plain display below.
  function renderStackItem(top: StackItem, pane: 0 | 1) {
    if (top.note) {
      return (
        <div className="writing-stack-note writing-stack-commonplace">
          <StackNote item={top} onRefetch={() => refetchStackNote(top.nick)} />
        </div>
      )
    }
    const note = top.note
    const record = top.record || note
    const images: string[] =
      note?.imageUrls || record?.imageUrls ||
      (record?.images || []).filter((x: any) => typeof x === 'string')
    const md = (text: string) => ({
      __html: renderMarkdown(linkifyNicks(text || '')),
    })
    const pills = (items: any[] | undefined, cls: string) =>
      (items || []).map((x: any, i: number) => (
        <span key={cls + (x._id || i)} className={cls + ' label'}>
          {x.name || x}
        </span>
      ))
    return (
      <div
        className="writing-stack-note note-full"
        onClick={(e) => {
          const a = (e.target as HTMLElement).closest('a')
          const m = a?.getAttribute('href')?.match(/^\/([nwipa]\d{6})$/)
          if (m && isPlainLeftClick(e)) {
            e.preventDefault()
            openNick(m[1], pane)
          }
        }}
      >
        <div className="note-full title">{top.title}</div>
        {note ? (
          <div className="citation">
            <WorkCitationSpan
              authors={note.authors?.length ? note.authors : note.work?.authors}
              workTitle={note.work?.name}
              workID={note.work?._id}
              spaceAfter={false}
            />
            <YearUrlComboSpan
              year={note.year ?? note.work?.year}
              url={note.url ?? note.work?.url}
            />
            {note.page ? <>, {note.page}</> : null}
          </div>
        ) : top.meta ? (
          <div className="citation">{top.meta}</div>
        ) : null}
        {images?.length ? (
          <div className="writing-stack-images">
            {images.map((src, i) => (
              <a key={i} href={src} target="_blank" rel="noreferrer">
                <img src={src} loading="lazy" alt="" />
              </a>
            ))}
          </div>
        ) : null}
        {note?.text || top.body ? (
          <div
            className="note-full note-text markdown"
            dangerouslySetInnerHTML={md(note?.text || top.body)}
          />
        ) : null}
        {note?.take ? (
          <div
            className="note-full note-take markdown"
            dangerouslySetInnerHTML={md(note.take)}
          />
        ) : null}
        {record?.piles?.length || record?.ideas?.length || record?.people?.length ? (
          <div className="writing-stack-pills">
            {pills(record.piles, 'pile')}
            {pills(record.ideas, 'idea')}
            {pills(record.people, 'person')}
          </div>
        ) : null}
      </div>
    )
  }

  // Pile browsing lives in the material pane, not the sidebar:
  // the linked pile's works and notes, click a note to open it
  // on the material stack, + inserts a reference in the draft.
  function renderPileBrowser() {
    return (
      <div className="writing-pile-browser">
        <div className="writing-side-head writing-side-head-gap">
          <span>Linked pile{pileLinked === false ? ' · unlinked' : ''}</span>
          <IconButton icon="refresh" label="Refresh linked pile" onClick={() => loadPile()} />
        </div>
        <div className="writing-pile-typeahead">
          <input
            ref={pileInputRef}
            className="writing-pile-name"
            aria-label="Linked pile name"
            role="combobox"
            aria-expanded={pileTypeahead}
            aria-controls="writing-pile-options"
            placeholder="Type to find a pile"
            value={pileInput ?? pileName}
            onFocus={() => { setPileInput(pileName); setPileTypeahead(true); setPileHighlight(0); fetchPileOptions() }}
            onChange={(e) => {
              setPileInput(e.target.value)
              setPileTypeahead(true)
              setPileHighlight(0)
              searchPiles(e.target.value)
            }}
            onBlur={() =>
              setTimeout(() => {
                setPileTypeahead(false)
                // Commit a typed exact pile name; otherwise revert.
                setPileInput((input) => {
                  if (input != null) {
                    const exact = (pileOptions || []).find(
                      (x: any) => x.name?.toLowerCase() === input.trim().toLowerCase()
                    )
                    if (exact && exact.name !== pileName) choosePile(exact.name)
                  }
                  return null
                })
              }, 150)
            }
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
                else if (pileInput?.trim()) choosePile(pileInput.trim())
                else { setPileTypeahead(false); loadPile() }
              } else if (e.key === 'Escape') {
                setPileTypeahead(false)
                setPileInput(null)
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
                    <a
                      className="writing-row writing-browse-row"
                      href={n.nick ? `/${n.nick}` : undefined}
                      onClick={(e) => {
                        if (!n.nick || !isPlainLeftClick(e)) return
                        e.preventDefault()
                        openNick(n.nick, 1)
                      }}
                      title="Open in the material pane"
                    >
                      <span className="writing-browse-nick">{n.nick}</span>
                      <span className="writing-browse-title">
                        {n.title || w.name}
                      </span>
                    </a>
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
                <a
                  className="writing-row writing-browse-row"
                  href={n.nick ? `/${n.nick}` : undefined}
                  onClick={(e) => {
                    if (!n.nick || !isPlainLeftClick(e)) return
                    e.preventDefault()
                    openNick(n.nick, 1)
                  }}
                  title="Open in the material pane"
                >
                  <span className="writing-browse-nick">{n.nick}</span>
                  <span className="writing-browse-title">
                    {n.title || n.work?.name || 'Note'}
                  </span>
                </a>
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
      </div>
    )
  }

  function renderRelated() {
    return (
      <div className="writing-related">
        <div className="writing-side-head writing-side-head-gap">
          <span>Related in Commonplace</span>
          <span className="writing-side-note">{related?.notes?.length || ''}</span>
        </div>
        {related?.query ? <p className="writing-related-query">“{related.query}”</p> : null}
        {relatedStatus ? <p className="writing-empty">{relatedStatus}</p> : null}
        {related?.ideas?.length ? (
          <div className="writing-related-ideas">
            {related.ideas.map((idea: any) => {
              const label = (
                <>
                  {idea.name}
                  {idea.count > 1 ? <span> ×{idea.count}</span> : null}
                </>
              )
              const title = idea.count > 1 ? `${idea.count} related notes` : 'Related idea'
              return idea.nick ? (
                <a
                  key={idea.id}
                  href={`/${idea.nick}`}
                  className="idea label idea"
                  title={title}
                  onClick={(e) => {
                    if (!isPlainLeftClick(e)) return
                    e.preventDefault()
                    openNick(idea.nick, 1)
                  }}
                >
                  {label}
                </a>
              ) : (
                <span key={idea.id} className="idea label idea" title={title}>
                  {label}
                </span>
              )
            })}
          </div>
        ) : null}
        {(related?.notes || []).map((n: any) => (
          <div key={n.id} className="writing-related-note">
            <div className="writing-related-note-head">
              {n.nick ? (
                <a
                  href={`/${n.nick}`}
                  className="writing-related-title"
                  onClick={(e) => {
                    if (!isPlainLeftClick(e)) return
                    e.preventDefault()
                    openNick(n.nick, 1)
                  }}
                >
                  {n.title || n.work || n.nick || 'Untitled note'}
                </a>
              ) : (
                <span className="writing-related-title">
                  {n.title || n.work || 'Untitled note'}
                </span>
              )}
              <span className="writing-related-score">{Math.round(n.score * 100)}%</span>
              {n.nick ? (
                <button
                  type="button"
                  className="writing-browse-insert"
                  onClick={() => insertNickRef({ nick: n.nick, title: n.title, work: { name: n.work } })}
                  title="Insert reference in the draft"
                >
                  +
                </button>
              ) : null}
            </div>
            {[n.work, (n.authors || []).join(', ')].filter(Boolean).length ? (
              <div className="writing-related-meta">
                {[n.work, (n.authors || []).join(', ')].filter(Boolean).join(' — ')}
              </div>
            ) : null}
            {n.text ? <p className="writing-related-text">{n.text}</p> : null}
            {n.take ? <p className="writing-related-take">{n.take}</p> : null}
            {n.ideas?.length ? (
              <div className="writing-related-meta">{n.ideas.map((i: any) => i.name).join(' · ')}</div>
            ) : null}
          </div>
        ))}
      </div>
    )
  }

  function renderPane(pane: 0 | 1) {
    const isPile = pane === 1 && paneFiles[1] === '__pile'
    const isRelated = pane === 1 && paneFiles[1] === '__related'
    const file = piece.files.find((f) => f.id === paneFiles[pane]) || draft!
    const readOnly = file.kind === 'version'
    const stack = paneStacks[pane]
    const top = stack[stack.length - 1]
    const below = stack.length > 1 ? stack[stack.length - 2].title : isPile ? 'Linked pile' : isRelated ? 'Related' : file.name
    const paneFootnotes = parseFootnotes(file.text)
    return (
      <section
        className={'writing-pane' + (activePane === pane ? ' writing-pane-active' : '')}
        onFocus={() => setActivePane(pane as 0 | 1)}
        onClick={(e) => {
          if (!isPlainLeftClick(e)) return
          setActivePane(pane as 0 | 1)
        }}
      >
        <header className="writing-pane-head">
          {top ? (
            <>
              <IconButton icon="back" label={`Back to ${below}`} onClick={() => popStack(pane)} />
              <ClickToCopyNick nick={top.nick} className="writing-nick-pill-static" />
              <span className="writing-pane-actions">
                <a className="writing-icon-btn" href={`/${top.nick}`} title="Open in Commonplace" aria-label="Open in Commonplace">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS.open} /></svg>
                </a>
              </span>
            </>
          ) : (
            <>
              <select
                aria-label={`Pane ${pane + 1} file`}
                value={isPile ? '__pile' : isRelated ? '__related' : file.id}
                onChange={(e) => {
                  clearStack(pane)
                  setPaneFiles((pf) => {
                    const next: [string, string] = [...pf]
                    next[pane] = e.target.value
                    return next
                  })
                }}
              >
                {pane === 1 ? <option value="__pile">Linked pile</option> : null}
                {pane === 1 && (related || relatedStatus) ? <option value="__related">Related</option> : null}
                {fileOptions(pane)}
              </select>
              {isPile ? (
                <span className="writing-pane-meta">
                  {pileLinked === false ? 'unlinked' : pileName.replace(/^Piece: /, '')}
                </span>
              ) : isRelated ? (
                <span className="writing-pane-meta">by embedding</span>
              ) : readOnly ? <span className="writing-pane-meta">read-only</span> : null}
              <span className="writing-pane-actions">
                {cursorNick[pane] ? (
                  <a
                    className="writing-nick-open"
                    href={`/${cursorNick[pane]}`}
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return
                      e.preventDefault()
                      openNick(cursorNick[pane]!, pane)
                    }}
                    title="Open this note in the material pane"
                  >
                    Open {cursorNick[pane]}
                  </a>
                ) : null}
                {!isPile && !isRelated && !readOnly ? (
                  <>
                    <IconButton icon="image" label="Insert image — or paste/drop one into the text" onClick={() => { imageTargetRef.current = { pane: pane as 0 | 1, file }; imageInputRef.current?.click() }} />
                    <IconButton icon="footnote" label="Insert footnote (Ctrl+Shift+F)" onClick={() => insertFootnoteInPane(pane, file)} />
                  </>
                ) : null}
                {isPile ? (
                  <IconButton icon="refresh" label="Refresh linked pile" onClick={() => loadPile()} />
                ) : isRelated ? (
                  <IconButton icon="related" label="Search again from the current selection" onClick={searchRelated} />
                ) : readOnly ? (
                  <IconButton icon="restore" label="Restore to draft" onClick={() => restoreVersion(file)} />
                ) : (
                  <IconButton icon="rename" label={`Rename ${file.name}`} onClick={() => renameFile(file)} />
                )}
              </span>
            </>
          )}
        </header>
        {top ? renderStackItem(top, pane) : isPile ? renderPileBrowser() : isRelated ? renderRelated() : (
        <LiveEditor
          key={file.id}
          value={file.text}
          readOnly={readOnly}
          dislikedPhrases={dislikedPhrases}
          wordWarnings={file.kind === 'draft'}
          hideHeaders={hideHeaders}
          ariaLabel={file.name}
          registerView={(view) => {
            editors[pane].current = view
          }}
          onChange={(text) => setFileText(file.id, text)}
          onCursor={(offset, text) => {
            const nick = nickAt(text, offset)
            setCursorNick((cn) => {
              if (cn[pane] === nick) return cn
              const next: [string | null, string | null] = [...cn]
              next[pane] = nick
              return next
            })
            const hs = parseHeadings(text)
            const idx = currentHeadingIndex(hs, offset)
            const section =
              idx >= 0 ? { fileId: file.id, headingOffset: hs[idx].offset } : null
            setCursorSection((cs) => {
              const cur = cs[pane]
              if (
                cur?.fileId === section?.fileId &&
                cur?.headingOffset === section?.headingOffset
              )
                return cs
              const next: typeof cs = [...cs]
              next[pane] = section
              return next
            })
          }}
          onSelection={(from, to, text) => {
            const selected = text.slice(from, to).trim()
            setSelBar((cur) => {
              if (!selected) return cur?.pane === pane ? null : cur
              if (cur?.pane === pane && cur.fileId === file.id && cur.text === selected) return cur
              return { pane: pane as 0 | 1, fileId: file.id, text: selected, from, to }
            })
          }}
          onNickClick={(nick) => openNick(nick, pane)}
          onFootnoteClick={(label, kind) => openFootnote(label, kind, file)}
          onImageFiles={(files, view) => insertImages(pane as 0 | 1, file, files, view)}
        />
        )}
        <footer className="writing-pane-foot">
          <span>
            {isRelated && !top
              ? `${related?.notes?.length || 0} related notes · ${related?.ideas?.length || 0} ideas`
              : isPile && !top
              ? `${pileWorks.length} works · ${pileNotes.length} pile notes`
              : `${wordCount(top ? top.body : file.text).toLocaleString()} words` +
                (!top && paneFootnotes.refs.length
                  ? ` · ${paneFootnotes.refs.length} footnote${paneFootnotes.refs.length === 1 ? '' : 's'}` +
                    (paneFootnotes.missing.length ? ` (${paneFootnotes.missing.length} missing)` : '')
                  : '')}
          </span>
          <span className="writing-font-controls">
            <button type="button" aria-label="Smaller font" title="Smaller font"
              onClick={() => setFontSize((v) => Math.max(12, v - 1))}>A-</button>
            <button type="button" aria-label="Larger font" title="Larger font"
              onClick={() => setFontSize((v) => Math.min(22, v + 1))}>A+</button>
          </span>
          {pane === 0 ? (
            <span>
              saved {savedAt} · server{nickStatus ? ` · ${nickStatus}` : ''}
            </span>
          ) : null}
        </footer>
      </section>
    )
  }

  return (
    <div className="writing">
      <input ref={imageInputRef} type="file" accept="image/*" multiple hidden
        aria-label="Insert image"
        onChange={(e) => {
          const files = Array.from(e.target.files || [])
          const t = imageTargetRef.current
          e.target.value = ''
          if (t && files.length) insertImages(t.pane, t.file, files)
        }} />
      <header className="writing-top">
        <span className="writing-top-left">
        <span className="writing-brand">writing</span>
        <input
          className="writing-title"
          value={piece.title}
          aria-label="Piece title"
          readOnly={pileLinked === true}
          title={pileLinked === true ? `${piece.title} — title from ${pileName}` : piece.title}
          onChange={(e) => updatePiece((p) => ({ ...p, title: e.target.value }))}
        />
        <button
          type="button"
          className={pileLinked === true ? 'writing-link-pile is-linked' : 'writing-link-pile'}
          onClick={openPileLink}
          title={pileLinked === true ? `Linked to ${pileName} — click to change` : 'Link this piece to a Commonplace pile'}
        >
          {pileLinked === true ? 'linked' : 'Link piece'}
        </button>
        </span>
        <span className="writing-top-timer">
          <TopBarTimer />
        </span>
        <span className="writing-top-actions">
          <IconButton icon="draft" label="New draft — freeze draft and scrap pages as versions, start new editable copies" onClick={newDraft} />
          <IconButton icon="scrapPage" label="New scrap page" onClick={newScrapPile} />
          <IconButton icon="export" label="Export .md" onClick={exportPiece} />
          <IconButton
            icon="heading"
            label={hideHeaders ? 'Show headers' : 'Hide headers'}
            pressed={hideHeaders}
            onClick={() => setHideHeaders((h) => !h)}
          />
          <IconButton
            icon={rightCollapsed ? 'hide' : 'show'}
            label={rightCollapsed ? 'Show material' : 'Hide material'}
            onClick={() => setRightCollapsed((c) => !c)}
          />
        </span>
      </header>

      <div className="writing-body">
        <aside className="writing-side writing-side-left">
          <div className="writing-side-head">
            <a className="writing-side-link" href="/writing/pieces">Pieces</a>
            <IconButton icon="plus" label="New piece" onClick={newPiece} />
          </div>
          {pieces.map((p) => (
            <a
              key={p.id}
              href={`/writing?piece=${encodeURIComponent(p.id)}`}
              className={'writing-row' + (p.id === piece.id ? ' writing-row-selected' : '')}
              onClick={(e) => {
                // Modified clicks open the piece in a new tab
                // via the real href; only plain clicks switch
                // in place.
                if (!isPlainLeftClick(e)) return
                e.preventDefault()
                setPaneStacks([[], []])
                setPieceId(p.id)
                setPaneFiles(['draft', p.files.find((f) => f.kind === 'scrap')?.id || 'draft'])
              }}
            >
              {p.title}
              <span className="writing-row-meta">{p.status || 'drafting'} · v{p.draftVersion}</span>
            </a>
          ))}

          {startHere.length > 0 && (
            <>
              <div className="writing-side-head writing-side-head-gap">
                <span>Start here</span>
                <span className="writing-side-note">{startHere.length}</span>
              </div>
              {startHere.map((m, i) => (
                <button
                  key={m.file.id + '-' + m.offset + '-' + i}
                  type="button"
                  className="writing-row writing-marker-row"
                  onClick={() => jumpTo(m.offset, m.file.id)}
                  title="Jump to this START HERE marker"
                >
                  <span className="writing-marker-kind writing-marker-start">
                    START HERE
                  </span>
                  <span className="writing-marker-text">{m.text}</span>
                  {m.file.kind !== 'draft' && (
                    <span className="writing-row-meta">{m.file.name}</span>
                  )}
                </button>
              ))}
            </>
          )}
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
                aria-current={
                  cursorSection[activePane]?.fileId === activeFile?.id &&
                  cursorSection[activePane]?.headingOffset === h.offset
                    ? 'true'
                    : undefined
                }
                className={
                  'writing-row writing-outline-row' +
                  (cursorSection[activePane]?.fileId === activeFile?.id &&
                  cursorSection[activePane]?.headingOffset === h.offset
                    ? ' writing-outline-current'
                    : '')
                }
                style={{ ['--outline-level' as string]: h.level - 1 } as React.CSSProperties}
                onClick={() => jumpTo(h.offset, activeFile!.id)}
                title={
                  startHereSections.has(h.offset)
                    ? 'Contains START HERE'
                    : undefined
                }
              >
                {h.text}
                {startHereSections.has(h.offset) && (
                  <span
                    className="writing-outline-start-dot"
                    role="img"
                    aria-label="Contains START HERE"
                  />
                )}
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
            <span>Footnotes</span>
            <span className="writing-side-note">
              {footnotes.definitions.length + footnotes.missing.length || ''}
            </span>
          </div>
          {footnotes.definitions.length === 0 && footnotes.missing.length === 0 ? (
            <p className="writing-empty">None yet. Ctrl+Shift+F inserts one.</p>
          ) : (
            <>
              {[...footnotes.definitions]
                .sort((a, b) => a.number - b.number)
                .map((d, i) => (
                  <button
                    key={d.label + '-' + i}
                    type="button"
                    className="writing-row writing-footnote-row"
                    onClick={() => jumpTo(d.textOffset, activeFile!.id)}
                    title="Jump to this footnote definition"
                  >
                    <span className="writing-footnote-num">{d.number}</span>
                    <span className="writing-marker-text">
                      {d.text || '(empty)'}
                      {d.orphan ? ' · unreferenced' : ''}
                      {d.duplicate ? ' · duplicate' : ''}
                    </span>
                  </button>
                ))}
              {footnotes.missing.map((m) => (
                <button
                  key={'missing-' + m.label}
                  type="button"
                  className="writing-row writing-footnote-row writing-footnote-missing-row"
                  onClick={() => openFootnote(m.label, 'ref', activeFile!)}
                  title="Add the missing definition"
                >
                  <span className="writing-footnote-num">{m.number}</span>
                  <span className="writing-marker-text">missing definition — click to add</span>
                </button>
              ))}
            </>
          )}
          <div className="writing-side-head writing-side-head-gap">
            <span>Files</span>
          </div>
          {piece.files.map((f) => (
            <button
              key={f.id}
              type="button"
              className="writing-row"
              onClick={() => {
                const pane: 0 | 1 = f.kind === 'draft' ? 0 : 1
                if (pane === 1) setRightCollapsed(false)
                clearStack(pane)
                setActivePane(pane)
                setPaneFiles((pf) => {
                  const next: [string, string] = [...pf]
                  next[pane] = f.id
                  return next
                })
              }}
            >
              {f.name}
              <span className="writing-row-meta">{f.kind}</span>
            </button>
          ))}

          <div className="writing-side-head writing-side-head-gap">
            <span>Disliked phrases</span>
            <span className="writing-side-note">
              {findDislikedPhrases(draft.text, dislikedPhrases).length || ''}
            </span>
          </div>
          {dislikedPhrases.length === 0 ? (
            <p className="writing-empty">None. Add one below.</p>
          ) : (
            dislikedPhrases.map((phrase) => {
              const count = findDislikedPhrases(draft.text, [phrase]).length
              return (
                <div key={phrase} className="writing-phrase-row">
                  <span className="writing-phrase-text">{phrase}</span>
                  {count ? (
                    <span className="writing-row-meta">{count}</span>
                  ) : null}
                  <button
                    type="button"
                    className="writing-phrase-remove"
                    title={`Stop highlighting “${phrase}”`}
                    aria-label={`Remove ${phrase}`}
                    onClick={() =>
                      saveDislikedPhrases(
                        dislikedPhrases.filter((x) => x !== phrase)
                      )
                    }
                  >
                    ×
                  </button>
                </div>
              )
            })
          )}
          <form
            className="writing-phrase-add"
            onSubmit={(e) => {
              e.preventDefault()
              if (!phraseInput.trim()) return
              saveDislikedPhrases([...dislikedPhrases, phraseInput])
              setPhraseInput('')
            }}
          >
            <input
              value={phraseInput}
              onChange={(e) => setPhraseInput(e.target.value)}
              placeholder="Add a phrase"
              aria-label="Add a disliked phrase"
            />
            <button type="submit" disabled={!phraseInput.trim()}>
              Add
            </button>
          </form>

        </aside>

        <main className="writing-panes" style={{ ["--writing-font-size" as any]: `${fontSize}px` }}>
          {renderPane(0)}
          {rightCollapsed ? (
            <button
              type="button"
              className="writing-material-rail"
              onClick={() => setRightCollapsed(false)}
              title="Show the material pane"
            >
              Material
            </button>
          ) : (
            renderPane(1)
          )}
        </main>
      </div>
      {selBar ? (
        <div className="article-selection-bar" role="toolbar" aria-label="Selection">
          <span className="article-highlighted-label">Selected</span>
          <button
            type="button"
            className="button compact"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { const pane = selBar.pane; setSelBar(null); void searchRelated(pane) }}
          >
            Search related
          </button>
          {piece.files.find((f) => f.id === selBar.fileId)?.kind !== 'version' ? (
            <button
              type="button"
              className="button compact"
              aria-pressed={
                bulletListState(
                  piece.files.find((f) => f.id === selBar.fileId)?.text ?? '',
                  selBar.from,
                  selBar.to
                ) === 'bulleted'
              }
              title="Make or unmake a bulleted list (Ctrl+Shift+B)"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleBulletsInPane(selBar.pane)}
            >
              {bulletListState(
                piece.files.find((f) => f.id === selBar.fileId)?.text ?? '',
                selBar.from,
                selBar.to
              ) === 'bulleted'
                ? 'Remove bullets'
                : 'Bullet list'}
            </button>
          ) : null}
          {piece.files.find((f) => f.id === selBar.fileId)?.kind === 'draft' ? (
            <button
              type="button"
              className="button compact"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { const pane = selBar.pane; setSelBar(null); sendToScrap(pane) }}
            >
              Move to scrap
            </button>
          ) : null}
          <button
            type="button"
            className="button compact"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSelBar(null)}
          >
            Dismiss
          </button>
          <span className="article-selection-text">
            {selBar.text.length > 90 ? selBar.text.slice(0, 90) + '…' : selBar.text}
          </span>
        </div>
      ) : null}
    </div>
  )
}
