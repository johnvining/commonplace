import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import * as db from './Database'
import type { Article as ArticleRecord, ArticleHighlight } from './Database'
import { renderMarkdown } from './safeMarkdown'
import { findHighlightRange } from './articleHighlights'
import {
  anchorKey,
  canUndoHighlightWithKeyboard,
  decideMarkClick,
  decideSelection,
  highlightBarAction,
} from './articleSelection'
import type { SelectionAnchor } from './articleSelection'
import ArticleListen from './ArticleListen'
import readLaterFavicon from 'url:./favicon-read-later.svg'
import readLaterFaviconDark from 'url:./favicon-read-later-dark.svg'
import { useSurfaceFavicon } from './favicon'
import { listenClock } from './ListenMiniPlayer'
import { isPlainLeftClick } from './utils'
import type { ListenMarkAnchor } from './listenMark'
import {
  findAnchorInText,
  headerScrolledOff,
  progressPercent,
  readLocalPosition,
  restoreChoice,
  snapshotToReport,
  topBlockAnchor,
  writeLocalPosition,
} from './articlePosition'
import type { PositionSnapshot } from './articlePosition'
import IdeasPillList from './IdeasPillList'
import PilesPillList from './PilesPillList'
import { showToast } from './Toast'
import { SendToLooseEndsButton } from './SendToLooseEnds'
import { isEditingFocus, sameData, useSilentPoll } from './silentRefresh'
import { articleReturnLabel, articleReturnTo } from './articleReturn'

type PendingSelection = SelectionAnchor

const CONTEXT_CHARS = 80
// How long the post-highlight bar stays up untouched. Any interaction
// with it (typing a take, adding pills) cancels the idle dismiss.
const BAR_IDLE_MS = 15000

interface NotePill {
  _id: string
  name: string
}

// The highlight whose bar is up: just created (isNew, Undo) or an
// existing one clicked in the body (Delete, note kept).
interface ActiveHighlight {
  highlight: ArticleHighlight
  noteId: string | null
  anchor: PendingSelection
  isNew: boolean
}

// The article body's text nodes in document order, with each node's
// span in the concatenated text. Highlights are anchored against that
// concatenated string (see articleHighlights.ts), so selection capture
// and highlight wrapping both work in its coordinates.
function textSegments(root: HTMLElement) {
  const segments: Array<{ node: Text; start: number; end: number }> = []
  let full = ''
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = (node as Text).parentElement
      if (!parent || parent.closest('script, style')) {
        return NodeFilter.FILTER_REJECT
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })
  let node: Node | null
  while ((node = walker.nextNode())) {
    const text = node as Text
    segments.push({ node: text, start: full.length, end: full.length + text.length })
    full += text.data
  }
  return { segments, full }
}

// Wrap the [start, end) span of the concatenated text in <mark>
// elements (one per text node the span crosses, since inline markup
// may split it). Returns false if the span overlaps an existing mark,
// so overlapping highlights are skipped rather than nested.
function wrapRange(
  root: HTMLElement,
  start: number,
  end: number,
  attrs: Record<string, string>,
): boolean {
  const { segments } = textSegments(root)
  const overlapping = segments.filter(s => s.end > start && s.start < end)
  if (
    overlapping.some(s => s.node.parentElement?.closest('mark[data-highlight-id]'))
  ) {
    return false
  }
  // Wrap back to front so splitting a later node can't disturb the
  // offsets of earlier ones (node references stay valid either way).
  for (const segment of [...overlapping].reverse()) {
    const localStart = Math.max(0, start - segment.start)
    const localEnd = Math.min(segment.node.length, end - segment.start)
    if (localEnd <= localStart) continue
    let middle = segment.node
    if (localEnd < middle.length) middle.splitText(localEnd)
    if (localStart > 0) middle = middle.splitText(localStart)
    const mark = document.createElement('mark')
    for (const [name, value] of Object.entries(attrs)) {
      mark.setAttribute(name, value)
    }
    middle.parentNode?.insertBefore(mark, middle)
    mark.appendChild(middle)
  }
  return true
}

function applyHighlights(root: HTMLElement, highlights: ArticleHighlight[]) {
  for (const highlight of highlights) {
    if (!highlight?._id || !highlight.text) continue
    if (root.querySelector(`mark[data-highlight-id="${CSS.escape(highlight._id)}"]`)) {
      continue
    }
    const { full } = textSegments(root)
    const range = findHighlightRange(full, highlight)
    if (!range) continue
    const noteId = db.highlightNoteId(highlight)
    wrapRange(root, range.start, range.end, {
      'data-highlight-id': highlight._id,
      ...(noteId ? { 'data-note-id': noteId } : {}),
      title: 'Show highlight',
    })
  }
}

// The current selection as an anchor in concatenated-text coordinates,
// or null if there is no usable selection inside the article body.
function selectionAnchor(root: HTMLElement): PendingSelection | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null
  }
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return null
  const { segments, full } = textSegments(root)
  let start = -1
  let end = -1
  for (const segment of segments) {
    if (!range.intersectsNode(segment.node)) continue
    const localStart =
      range.startContainer === segment.node ? range.startOffset : 0
    const localEnd =
      range.endContainer === segment.node
        ? range.endOffset
        : segment.node.length
    if (localEnd <= localStart) continue
    if (start < 0) start = segment.start + localStart
    end = segment.start + localEnd
  }
  if (start < 0 || end <= start) return null
  // Trim whitespace off the anchor so re-finding isn't thrown by it.
  while (start < end && /\s/.test(full[start])) start++
  while (end > start && /\s/.test(full[end - 1])) end--
  if (end <= start) return null
  const overlapsMark = segments.some(
    s =>
      s.end > start &&
      s.start < end &&
      s.node.parentElement?.closest('mark[data-highlight-id]'),
  )
  return {
    text: full.slice(start, end),
    prefix: full.slice(Math.max(0, start - CONTEXT_CHARS), start),
    suffix: full.slice(end, end + CONTEXT_CHARS),
    overlapsMark: !!overlapsMark,
  }
}

// Undo: unwrap a highlight's marks, leaving the text in place.
function unwrapHighlight(root: HTMLElement, highlightId: string) {
  root
    .querySelectorAll(`mark[data-highlight-id="${CSS.escape(highlightId)}"]`)
    .forEach(mark => {
      const parent = mark.parentNode
      if (!parent) return
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark)
      parent.removeChild(mark)
      parent.normalize()
    })
}

function scrollProgress(): number {
  const max = document.documentElement.scrollHeight - window.innerHeight
  if (max <= 0) return 0
  return Math.min(1, Math.max(0, window.scrollY / max))
}

// One saved article, read in place: highlights become notes on the
// article's Work, scroll progress is kept, archive when done.
function Article(props: any) {
  useSurfaceFavicon(readLaterFavicon, readLaterFaviconDark)
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  // Origin-aware return: edition-opened reader goes back to the
  // edition (scroll/selection restored there), list-opened back
  // to the list. Archive uses the same target as Back.
  const returnTo = articleReturnTo(location.state)
  const [article, setArticle] = useState<ArticleRecord | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  // Highlight-on-select: selecting text creates the note at once;
  // the bar afterwards is for undo / take / ideas / piles.
  const [active, setActive] = useState<ActiveHighlight | null>(null)
  // Floating title/progress/archive bar, once the header scrolls off.
  const [showFloatingBar, setShowFloatingBar] = useState(false)
  const [progressPct, setProgressPct] = useState(0)
  const [highlightStatus, setHighlightStatus] =
    useState<'idle' | 'saving' | 'failed'>('idle')
  const [failedAnchor, setFailedAnchor] = useState<PendingSelection | null>(null)
  const [take, setTake] = useState('')
  const [noteIdeas, setNoteIdeas] = useState<NotePill[]>([])
  const [notePiles, setNotePiles] = useState<NotePill[]>([])
  const [pasteText, setPasteText] = useState('')
  const [pasteTitle, setPasteTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const headerActionsRef = useRef<HTMLDivElement | null>(null)
  const articleRef = useRef<ArticleRecord | null>(null)
  articleRef.current = article
  const activeRef = useRef<ActiveHighlight | null>(null)
  activeRef.current = active
  // Guards a slow note fetch for a previous highlight from
  // overwriting the bar after switching to another one.
  const barFetchSeqRef = useRef(0)
  const takeRef = useRef('')
  takeRef.current = take
  const savedTakeRef = useRef('')
  const barTouchedRef = useRef(false)
  const savingKeyRef = useRef<string | null>(null)
  const handledKeyRef = useRef<string | null>(null)
  const failedKeyRef = useRef<string | null>(null)
  const settleTimerRef = useRef<number | null>(null)
  const restoredRef = useRef<string | null>(null)
  // Unified position bookkeeping: dirty = the reader scrolled by
  // hand since the last report; suppressUntil covers the restore
  // scroll and the highlight auto-scroll settling after pause, so
  // programmatic scrolling never reports as reading activity and
  // merely opening never re-stamps over another device.
  const progressRef = useRef<{
    lastSent: number
    lastAt: number
    timer: number | null
    dirty: boolean
    suppressUntil: number
    listening: boolean
    // Spot captured while the body was on screen. Reports flush
    // this, never live scroll/DOM after navigation/unmount (the
    // next page clamps scroll to the top; see articlePosition.ts).
    snapshot: PositionSnapshot | null
    snapshotRaf: number | null
  }>({
    lastSent: -1,
    lastAt: 0,
    timer: null,
    dirty: false,
    suppressUntil: 0,
    listening: false,
    snapshot: null,
    snapshotRaf: null,
  })

  const html = useMemo(
    () => renderMarkdown(article?.markdown || ''),
    [article?.markdown],
  )

  props.setPageTitle(article?.title || 'read later')

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const response = await db.getArticle(id)
      const loaded = db.articleFromResponse(response.data)
      if (!loaded) throw new Error('Article not found.')
      setArticle(loaded)
      setPasteText(loaded.markdown || '')
      setPasteTitle(loaded.title || '')
      // Opening an article changes no state (queue state is the
      // Work's piles; see Database.ts) — only scroll progress is kept,
      // and there is no auto-archive at the end.
    } catch (error: any) {
      setLoadError(
        error?.response?.data?.message || error?.message || 'Could not load this article.',
      )
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    restoredRef.current = null
    load()
  }, [load])

  // Silent auto-refresh (#530): highlights/metadata made on
  // another client publish only on change. Position/progress
  // are excluded (own scrolling writes them), and a changed
  // body is deferred while scrolled, selecting, editing the
  // highlight bar, or listening — re-rendering the body then
  // would shift the reading place. At the top it lands.
  useSilentPoll(async () => {
    const current = articleRef.current
    if (!current || active || busy || isEditingFocus()) return
    if (progressRef.current.listening) return
    if (window.getSelection()?.toString()) return
    const response = await db.getArticle(id)
    const loaded = db.articleFromResponse(response.data)
    if (!loaded || articleRef.current?._id !== current._id) return
    const strip = (a: any) => {
      const { position, progress, ...rest } = a
      return rest
    }
    if (sameData(strip(current), strip(loaded))) return
    if (loaded.markdown !== current.markdown && window.scrollY > 0) return
    setArticle(loaded)
  })

  // Wrap saved highlights after each render of the body. Already-wrapped
  // highlights are skipped, so adding one doesn't disturb the others.
  useEffect(() => {
    if (bodyRef.current && article?.highlights?.length) {
      applyHighlights(bodyRef.current, article.highlights)
    }
  }, [html, article?.highlights])

  // Restore the unified reading/listening position once, after the
  // body (and its highlight marks) are in place: scroll the
  // anchored paragraph into place, falling back to the progress
  // fraction. A local copy newer than the server's (a save that
  // never landed) wins and is pushed up with its own stamp.
  // Restoring is not activity: saves stay suppressed while it
  // settles, so opening never outranks a device actively
  // reading/listening elsewhere.
  useEffect(() => {
    if (!article || restoredRef.current === id) return
    restoredRef.current = id
    const server = article.position ?? null
    const local = readLocalPosition(id)
    const choice = restoreChoice(server, local)
    const anchorText =
      choice === 'local' ? local?.anchorText : server?.anchorText
    const fraction =
      choice === 'local'
        ? (local?.progress ?? 0)
        : (server?.progress ?? article.progress ?? 0)
    const state = progressRef.current
    state.lastSent = fraction
    state.dirty = false
    state.snapshot = null
    state.suppressUntil = Date.now() + 1500
    if (choice === 'local' && local) {
      db.putArticlePosition(id, {
        source: 'read',
        updatedAt: local.updatedAt,
        anchorText: local.anchorText,
        progress: local.progress,
      }).catch(() => {})
    }
    // Exact refresh spot: this browser's scrollY, when the local
    // copy is the same activity the server has (or newer). An
    // older local copy means another device read since; the
    // server anchor wins and scrollY would be stale.
    const serverStamp = server ? new Date(server.updatedAt).getTime() : 0
    const exactScrollY =
      local?.scrollY != null && local.updatedAt >= serverStamp
        ? local.scrollY
        : null
    if (
      exactScrollY == null &&
      !anchorText &&
      !(fraction > 0.01 && fraction < 0.99)
    )
      return
    // No cleanup: an article state update re-runs this effect, and
    // clearing the timer then would lose the restore, since
    // restoredRef already blocks rescheduling.
    const restoreOnce = () => {
      if (exactScrollY != null) {
        window.scrollTo(0, Math.max(0, exactScrollY))
        progressRef.current.lastSent = scrollProgress()
        progressRef.current.dirty = false
        return
      }
      let restored = false
      if (anchorText && bodyRef.current) {
        const { segments, full } = textSegments(bodyRef.current)
        const offset = findAnchorInText(full, anchorText, fraction)
        const segment =
          offset >= 0
            ? segments.find(s => offset >= s.start && offset < s.end)
            : undefined
        if (segment) {
          const range = document.createRange()
          range.setStart(segment.node, offset - segment.start)
          range.setEnd(segment.node, offset - segment.start)
          const rect = range.getBoundingClientRect()
          window.scrollTo(0, Math.max(0, window.scrollY + rect.top - 80))
          restored = true
        }
      }
      if (!restored && fraction > 0.01 && fraction < 0.99) {
        const max = document.documentElement.scrollHeight - window.innerHeight
        if (max > 0) window.scrollTo(0, fraction * max)
      }
      progressRef.current.lastSent = scrollProgress()
      progressRef.current.dirty = false
    }
    // After first paint, then once more after fonts/images settle
    // (still inside the suppress window, so a reader who has not
    // scrolled yet is re-anchored, never yanked mid-read).
    requestAnimationFrame(() => requestAnimationFrame(restoreOnce))
    window.setTimeout(() => {
      if (!progressRef.current.dirty) restoreOnce()
    }, 600)
  }, [article, id])

  // Capture the reading spot from the live page. Only ever called
  // while the article body is connected (on screen); returns null
  // once it is gone, so a post-navigation flush can never capture
  // the clamped-to-top scroll of the next page.
  const captureSnapshot = useCallback((): PositionSnapshot | null => {
    const body = bodyRef.current
    if (!body || !body.isConnected) return null
    const blocks: Array<{ text: string; bottom: number }> = []
    for (const el of body.querySelectorAll(
      'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre',
    )) {
      const bottom = el.getBoundingClientRect().bottom
      blocks.push({ text: el.textContent || '', bottom })
      // topBlockAnchor wants the first block below the header line;
      // nothing past it can win, so stop measuring there.
      if (bottom > 90 && (el.textContent || '').trim()) break
    }
    const snapshot: PositionSnapshot = {
      anchorText: topBlockAnchor(blocks, 90),
      progress: scrollProgress(),
      capturedAt: Date.now(),
      scrollY: window.scrollY,
    }
    progressRef.current.snapshot = snapshot
    // Exact spot in this browser, written at capture time so a
    // refresh inside the report throttle still lands in place.
    writeLocalPosition(id, {
      anchorText: snapshot.anchorText,
      progress: snapshot.progress,
      updatedAt: snapshot.capturedAt,
      scrollY: snapshot.scrollY,
    })
    return snapshot
  }, [id])

  // Report the captured snapshot (local copy + server). Never reads
  // live scroll/DOM, so flushing during/after unmount is safe.
  const reportSnapshot = useCallback(
    (flush = false): boolean => {
      const state = progressRef.current
      const payload = snapshotToReport(state.snapshot)
      if (!payload) return false
      state.lastSent = payload.progress
      state.lastAt = Date.now()
      state.dirty = false
      writeLocalPosition(id, {
        anchorText: payload.anchorText,
        progress: payload.progress,
        updatedAt: payload.updatedAt,
        scrollY: state.snapshot?.scrollY,
      })
      const report = { source: 'read' as const, ...payload }
      if (flush) db.flushArticlePosition(id, report)
      else db.putArticlePosition(id, report).catch(() => {})
      return true
    },
    [id],
  )

  // Flush before leaving via the bar's Note link (or any in-page
  // navigation): capture the spot while the article is still on
  // screen, then send it, so a pending throttled report cannot
  // lose it and back lands where he was reading.
  const flushPositionBeforeNavigate = useCallback(() => {
    const state = progressRef.current
    if (restoredRef.current !== id || state.listening) return
    if (!state.dirty) return
    captureSnapshot()
    reportSnapshot(true)
  }, [id, captureSnapshot, reportSnapshot])

  // Keep the unified position saved as the reader scrolls by hand,
  // throttled; flush on leaving/hiding. The report is the snapshot
  // captured on scroll (paragraph at the top of the viewport plus
  // the scroll fraction); the server resolves it to the canonical
  // offset and derives the listening seconds, so pressing play
  // picks up here. Scrolling while listening (highlight
  // auto-scroll) is not reading activity and never reports.
  useEffect(() => {
    if (!article) return
    const onScroll = () => {
      if (restoredRef.current !== id) return
      const state = progressRef.current
      if (state.listening || Date.now() < state.suppressUntil) return
      // A scroll event from the clamp after navigating away: the
      // body is gone, this is not reading. Never capture it.
      if (!bodyRef.current?.isConnected) return
      state.dirty = true
      if (state.snapshotRaf != null) return
      state.snapshotRaf = window.requestAnimationFrame(() => {
        state.snapshotRaf = null
        if (restoredRef.current !== id) return
        if (state.listening || Date.now() < state.suppressUntil) return
        const snapshot = captureSnapshot()
        if (!snapshot) return
        if (Math.abs(snapshot.progress - state.lastSent) < 0.01) return
        const wait = 2000 - (Date.now() - state.lastAt)
        if (wait <= 0) {
          reportSnapshot()
        } else if (state.timer == null) {
          state.timer = window.setTimeout(() => {
            state.timer = null
            if (progressRef.current.dirty) reportSnapshot()
          }, wait)
        }
      })
    }
    const flush = () => {
      if (restoredRef.current !== id) return
      const state = progressRef.current
      if (!state.dirty) return
      // Still on screen (hiding, or cleanup before removal):
      // refresh the snapshot. Already gone: flush the captured
      // one as-is, never live state.
      if (bodyRef.current?.isConnected) captureSnapshot()
      reportSnapshot(true)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('scroll', onScroll)
      document.removeEventListener('visibilitychange', onVisibility)
      if (progressRef.current.timer != null) {
        window.clearTimeout(progressRef.current.timer)
        progressRef.current.timer = null
      }
      if (progressRef.current.snapshotRaf != null) {
        window.cancelAnimationFrame(progressRef.current.snapshotRaf)
        progressRef.current.snapshotRaf = null
      }
      flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, !!article])

  // Floating bar: visible once the header/actions have scrolled
  // off, hidden back at the top. Progress percent is live from
  // current scroll position, independent of the position-report
  // guards above (suppress window, listening, report throttle):
  // it updates on every scroll frame, up and down, and the final
  // frame after scrolling stops shows the resting position. Only
  // re-renders when the displayed percent changes.
  useEffect(() => {
    if (!article) return
    const updatePercent = () => {
      const pct = progressPercent(scrollProgress())
      setProgressPct(prev => (prev === pct ? prev : pct))
    }
    updatePercent()
    let raf: number | null = null
    const onScrollOrResize = () => {
      if (raf != null) return
      raf = window.requestAnimationFrame(() => {
        raf = null
        updatePercent()
        if (!('IntersectionObserver' in window)) {
          const header = headerActionsRef.current
          if (header) {
            const rect = header.getBoundingClientRect()
            setShowFloatingBar(headerScrolledOff(rect.bottom > 0, rect.top))
          }
        }
      })
    }
    window.addEventListener('scroll', onScrollOrResize, { passive: true })
    window.addEventListener('resize', onScrollOrResize)
    let observer: IntersectionObserver | null = null
    const header = headerActionsRef.current
    if (header && 'IntersectionObserver' in window) {
      observer = new IntersectionObserver(entries => {
        const entry = entries[entries.length - 1]
        if (entry) {
          setShowFloatingBar(
            headerScrolledOff(entry.isIntersecting, entry.boundingClientRect.top),
          )
        }
      })
      observer.observe(header)
    }
    return () => {
      window.removeEventListener('scroll', onScrollOrResize)
      window.removeEventListener('resize', onScrollOrResize)
      if (raf != null) window.cancelAnimationFrame(raf)
      observer?.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, !!article])

  // Highlight on select: a settled selection in the body becomes a
  // note immediately, no button press. selectionchange (debounced)
  // covers keyboard and touch-handle selection; mouseup/touchend are
  // the fast path. Guards live in articleSelection.decideSelection.
  const flushTake = useCallback(async () => {
    const current = activeRef.current
    if (!current?.noteId) return
    const value = takeRef.current.trim()
    if (value === savedTakeRef.current) return
    savedTakeRef.current = value
    try {
      await db.updateRecord(db.types.note, current.noteId, { take: value })
    } catch {
      // Toasted by the Database interceptor.
    }
  }, [])

  const dismissBar = useCallback(() => {
    void flushTake()
    barFetchSeqRef.current++
    setActive(null)
    setTake('')
    savedTakeRef.current = ''
    setNoteIdeas([])
    setNotePiles([])
    barTouchedRef.current = false
  }, [flushTake])

  const createHighlight = useCallback(
    async (anchor: PendingSelection, retry = false) => {
      const key = anchorKey(anchor)
      if (savingKeyRef.current === key) return
      if (!retry && failedKeyRef.current === key) return
      // A new selection replaces the bar; keep any typed take first.
      if (activeRef.current && anchorKey(activeRef.current.anchor) !== key) {
        await flushTake()
      }
      savingKeyRef.current = key
      setHighlightStatus('saving')
      setFailedAnchor(null)
      try {
        const response = await db.createArticleHighlight(id, {
          text: anchor.text,
          prefix: anchor.prefix,
          suffix: anchor.suffix,
        })
        const { highlight, existed } = db.highlightFromResponse(response.data)
        handledKeyRef.current = key
        failedKeyRef.current = null
        setHighlightStatus('idle')
        window.getSelection()?.removeAllRanges()
        if (!highlight || existed) {
          // Already a highlight: not a new note, no bar, no fuss.
          return
        }
        setArticle(prev =>
          prev
            ? {
                ...prev,
                highlights: [
                  ...(prev.highlights || []).filter(h => h._id !== highlight._id),
                  highlight,
                ],
                highlightCount:
                  (prev.highlightCount || prev.highlights?.length || 0) + 1,
              }
            : prev,
        )
        barFetchSeqRef.current++
        setTake('')
        savedTakeRef.current = ''
        setNoteIdeas([])
        setNotePiles([])
        barTouchedRef.current = false
        setActive({
          highlight,
          noteId: db.highlightNoteId(highlight),
          anchor,
          isNew: true,
        })
      } catch {
        // Toasted by the Database interceptor. Keep the selection so
        // Retry (or a fresh selection) can work; never loop-retry.
        failedKeyRef.current = key
        setFailedAnchor(anchor)
        setHighlightStatus('failed')
      } finally {
        if (savingKeyRef.current === key) savingKeyRef.current = null
      }
    },
    [id, flushTake],
  )

  // Mark this moment (#608, iOS #482): the same note iOS
  // creates — highlight path, ±12s spoken-word span (anchored
  // in ArticleListen/listenMark), take recording the timestamp.
  // Playback never pauses; no take bar opens, just the toast.
  const markingRef = useRef(false)
  const markMoment = useCallback(
    async (anchor: ListenMarkAnchor | null, atSeconds: number) => {
      if (markingRef.current) return
      if (!anchor) {
        showToast({ kind: 'error', message: 'No spoken words to mark yet.' })
        return
      }
      markingRef.current = true
      try {
        const response = await db.createArticleHighlight(id, {
          text: anchor.text,
          prefix: anchor.prefix,
          suffix: anchor.suffix,
          take: `Marked at ${listenClock(atSeconds)} while listening`,
        })
        const { highlight, existed } = db.highlightFromResponse(response.data)
        if (highlight && !existed) {
          setArticle(prev =>
            prev
              ? {
                  ...prev,
                  highlights: [
                    ...(prev.highlights || []).filter(
                      h => h._id !== highlight._id,
                    ),
                    highlight,
                  ],
                  highlightCount:
                    (prev.highlightCount || prev.highlights?.length || 0) + 1,
                }
              : prev,
          )
          showToast({
            kind: 'success',
            message: `Marked ${listenClock(atSeconds)}.`,
          })
        } else {
          showToast({ kind: 'success', message: 'Already marked there.' })
        }
      } catch {
        // Toasted by the Database interceptor.
      } finally {
        markingRef.current = false
      }
    },
    [id],
  )

  const settleSelection = useCallback(() => {
    if (!bodyRef.current) return
    // Typing in the bar collapses the body selection; that is not a
    // new selection and must not dismiss or re-create anything.
    const activeElement = document.activeElement
    if (activeElement && activeElement.closest('.article-selection-bar')) return
    const anchor = selectionAnchor(bodyRef.current)
    const decision = decideSelection(anchor, {
      savingKey: savingKeyRef.current,
      handledKey: handledKeyRef.current,
      failedKey: failedKeyRef.current,
      existingTexts: (articleRef.current?.highlights || []).map(h => h.text),
    })
    if (decision === 'create' && anchor) void createHighlight(anchor)
  }, [createHighlight])

  const scheduleSettle = useCallback(
    (delay: number) => {
      if (settleTimerRef.current != null) {
        window.clearTimeout(settleTimerRef.current)
      }
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null
        settleSelection()
      }, delay)
    },
    [settleSelection],
  )

  useEffect(() => {
    const onSelectionChange = () => scheduleSettle(500)
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      if (settleTimerRef.current != null) {
        window.clearTimeout(settleTimerRef.current)
        settleTimerRef.current = null
      }
    }
  }, [scheduleSettle])

  const onBodyMouseUp = () => scheduleSettle(50)
  const onBodyTouchEnd = () => scheduleSettle(300)

  // Clicking an existing highlight opens the same bar a just-made
  // highlight gets, instead of navigating; the bar's Note link is
  // how he navigates. The highlight payload carries no
  // take/ideas/piles, so fetch its note to populate the bar.
  // Switching highlights flushes any typed take first, and the
  // sequence guard keeps a slow fetch for a previous highlight
  // from overwriting the current bar.
  const openExistingHighlight = useCallback(
    async (highlight: ArticleHighlight) => {
      if (activeRef.current?.highlight._id === highlight._id) return
      await flushTake()
      const seq = ++barFetchSeqRef.current
      const noteId = db.highlightNoteId(highlight)
      setTake('')
      savedTakeRef.current = ''
      setNoteIdeas([])
      setNotePiles([])
      barTouchedRef.current = false
      setActive({
        highlight,
        noteId,
        anchor: {
          text: highlight.text,
          prefix: highlight.prefix || '',
          suffix: highlight.suffix || '',
        },
        isNew: false,
      })
      if (!noteId) return
      try {
        const response = await db.getInfo(db.types.note, noteId)
        if (barFetchSeqRef.current !== seq) return
        if (activeRef.current?.highlight._id !== highlight._id) return
        const raw = response.data?.data ?? response.data ?? {}
        const note = Array.isArray(raw) ? raw[0] ?? {} : raw
        const fetchedTake = typeof note.take === 'string' ? note.take : ''
        // Do not clobber a take typed while the fetch was in flight;
        // savedTake still tracks the fetched value so it flushes.
        if (!takeRef.current) setTake(fetchedTake)
        savedTakeRef.current = fetchedTake
        const pills = (list: any): NotePill[] =>
          Array.isArray(list)
            ? list
                .filter((x: any) => x && typeof x === 'object' && x._id)
                .map((x: any) => ({ _id: x._id, name: x.name || '' }))
            : []
        const merge = (fetched: NotePill[]) => (prev: NotePill[]) => [
          ...fetched,
          ...prev.filter(pill => !fetched.some(f => f._id === pill._id)),
        ]
        setNoteIdeas(merge(pills(note.ideas)))
        setNotePiles(merge(pills(note.piles)))
      } catch {
        // Toasted by the Database interceptor; bar still works
        // for Note/Delete/Done with empty take/pills.
      }
    },
    [flushTake],
  )

  // Undo (just-made: mark and note go) / Delete (existing: mark
  // only, note kept), same split as the PDF reader.
  const deleteActiveHighlight = useCallback(async () => {
    const current = activeRef.current
    if (!current) return
    try {
      await db.deleteArticleHighlight(id, current.highlight._id, {
        deleteNote: current.isNew,
      })
    } catch {
      // Toasted by the Database interceptor; bar stays for retry.
      return
    }
    if (bodyRef.current) unwrapHighlight(bodyRef.current, current.highlight._id)
    setArticle(prev =>
      prev
        ? {
            ...prev,
            highlights: (prev.highlights || []).filter(
              h => h._id !== current.highlight._id,
            ),
            highlightCount: Math.max(
              0,
              (prev.highlightCount || prev.highlights?.length || 1) - 1,
            ),
          }
        : prev,
    )
    if (handledKeyRef.current === anchorKey(current.anchor)) {
      handledKeyRef.current = null
    }
    barFetchSeqRef.current++
    setActive(null)
    setTake('')
    savedTakeRef.current = ''
    setNoteIdeas([])
    setNotePiles([])
    barTouchedRef.current = false
    showToast({
      kind: 'success',
      message: current.isNew ? 'Highlight undone.' : 'Highlight deleted.',
    })
  }, [id])

  // Ctrl+Z undoes a just-made highlight while the bar is up
  // (Cmd+Z stays native undo; web app chords are Ctrl)
  // (not while typing, where it is the text field's own undo, and
  // never for an existing highlight); Escape dismisses.
  useEffect(() => {
    if (!active && highlightStatus !== 'failed') return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      if (
        active &&
        canUndoHighlightWithKeyboard(active.isNew) &&
        !typing &&
        event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'z'
      ) {
        event.preventDefault()
        void deleteActiveHighlight()
      } else if (event.key === 'Escape' && !typing) {
        if (active) dismissBar()
        else {
          setHighlightStatus('idle')
          setFailedAnchor(null)
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [active, highlightStatus, deleteActiveHighlight, dismissBar])

  // Idle dismiss, only while the bar is untouched.
  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => {
      if (!barTouchedRef.current) dismissBar()
    }, BAR_IDLE_MS)
    return () => window.clearTimeout(timer)
  }, [active, dismissBar])

  // Clicking outside the highlight bar is Done: same save/close
  // path (flushTake + close). Clicks on an existing highlight are
  // left alone; they switch the bar to that highlight.
  useEffect(() => {
    if (!active) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('.article-selection-bar')) return
      if (target.closest('mark[data-highlight-id]')) return
      dismissBar()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [active, dismissBar])

  // Ideas/piles on the highlight's note, edited in place with the
  // same pill lists and link endpoints as elsewhere. Optimistic;
  // reverted if the server refuses.
  const notePillOps = (kind: 'pile' | 'idea') => {
    const noteId = active?.noteId
    const value = kind === 'pile' ? notePiles : noteIdeas
    const setValue = kind === 'pile' ? setNotePiles : setNoteIdeas
    return {
      addExisting: (item: { _id?: string; name?: string | null }) => {
        if (!noteId || !item._id) return
        barTouchedRef.current = true
        const pill = { _id: item._id, name: item.name || '' }
        if (value.some(p => p._id === pill._id)) return
        setValue(prev => [...prev, pill])
        db.addLinkToRecord(kind, pill._id, db.types.note, noteId)?.catch(() => {
          setValue(prev => prev.filter(p => p._id !== pill._id))
        })
      },
      createNew: (name: string) => {
        if (!noteId) return
        barTouchedRef.current = true
        db.createAndLinkToRecord(kind, name, db.types.note, noteId)
          .then(response => {
            // Returns the updated note; find the new pill by name.
            const note = response?.data?.data ?? response?.data ?? {}
            const list = kind === 'pile' ? note.piles : note.ideas
            const found = Array.isArray(list)
              ? list.find(
                  (x: any) =>
                    x &&
                    typeof x === 'object' &&
                    String(x.name || '').toLowerCase() === name.toLowerCase(),
                )
              : null
            if (found?._id) {
              setValue(prev =>
                prev.some(p => p._id === found._id)
                  ? prev
                  : [...prev, { _id: found._id, name: found.name || name }],
              )
            }
          })
          .catch(() => {})
      },
      remove: (itemId: string) => {
        if (!noteId) return
        barTouchedRef.current = true
        const removed = value.find(p => p._id === itemId)
        setValue(prev => prev.filter(p => p._id !== itemId))
        db.removeFromRecord(kind, itemId, db.types.note, noteId).catch(() => {
          if (removed) setValue(prev => [...prev, removed])
        })
      },
    }
  }


  const setArchived = async (archived: boolean) => {
    setBusy(true)
    try {
      await db.updateArticle(id, { state: archived ? 'archived' : 'unread' })
      showToast({
        kind: 'success',
        message: archived ? 'Archived.' : 'Moved back to unread.',
      })
      if (archived) {
        flushPositionBeforeNavigate()
        navigate(returnTo)
      }
      else setArticle(prev => (prev ? { ...prev, state: 'unread' } : prev))
    } catch {
      // Toasted by the Database interceptor.
    } finally {
      setBusy(false)
    }
  }

  const refetch = async () => {
    setBusy(true)
    try {
      const response = await db.refetchArticle(id)
      const updated = db.articleFromResponse(response.data)
      if (updated?.markdown || updated?.fetchStatus === 'ok') {
        setArticle(prev => ({ ...(prev as ArticleRecord), ...updated }))
        setPasteText(updated.markdown || '')
        showToast({ kind: 'success', message: 'Refetched.' })
      } else {
        await load()
      }
    } catch {
      // Toasted by the Database interceptor.
    } finally {
      setBusy(false)
    }
  }

  const savePasted = async () => {
    if (!pasteText.trim()) return
    setBusy(true)
    try {
      const response = await db.updateArticle(id, {
        markdown: pasteText,
        ...(pasteTitle.trim() ? { title: pasteTitle.trim() } : {}),
      })
      const updated = db.articleFromResponse(response.data)
      setArticle(prev =>
        prev
          ? {
              ...prev,
              ...(updated || {}),
              markdown: updated?.markdown ?? pasteText,
              title: updated?.title ?? (pasteTitle.trim() || prev.title),
              fetchStatus: updated?.fetchStatus ?? 'ok',
              fetchError: updated?.fetchError ?? null,
            }
          : prev,
      )
      showToast({ kind: 'success', message: 'Article text saved.' })
    } catch {
      // Toasted by the Database interceptor.
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <p className="articles-empty">Loading…</p>
  if (loadError || !article) {
    return (
      <div className="article">
        <p className="articles-empty">{loadError || 'Article not found.'}</p>
        <p>
          <button className="button compact" onClick={load}>
            Retry
          </button>{' '}
          <Link to={returnTo}>{articleReturnLabel(returnTo)}</Link>
        </p>
      </div>
    )
  }

  const workId = db.articleWorkId(article)
  const failed = article.fetchStatus === 'failed'
  const partial = article.fetchStatus === 'partial'
  const showPaste = failed || partial || !article.markdown
  const authors: any[] = article.workAuthors ?? []
  const saved = article.savedAt || article.createdAt
  const savedLabel = saved
    ? `saved ${new Date(saved).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`
    : null
  const metaRest = [
    article.workOutlet || article.siteName,
    article.publishedAt ? `published ${new Date(article.publishedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}` : article.workYear ? `published ${article.workYear}` : null,
    savedLabel,
    article.readingMinutes
      ? `${Math.max(1, Math.round(article.readingMinutes))} min read`
      : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const archiveButton =
    article.state === 'archived' ? (
      <button className="button compact" disabled={busy} onClick={() => setArchived(false)}>
        Unarchive
      </button>
    ) : (
      <button className="button compact" disabled={busy} onClick={() => setArchived(true)}>
        Archive
      </button>
    )

  return (
    <div className="article">
      <p className="article-back">
        <Link to={returnTo}>{articleReturnLabel(returnTo)}</Link>
      </p>
      <h1 className="article-title">{article.title || article.url}</h1>
      {authors.length || article.byline || metaRest ? (
        <p className="article-meta">
          {authors.length
            ? authors.map((a: any, i: number) => (
                <span key={a._id}>
                  {i > 0 ? ', ' : null}
                  <Link to={`/auth/${a._id}`}>{a.name}</Link>
                </span>
              ))
            : article.byline}
          {(authors.length || article.byline) && metaRest ? ' · ' : null}
          {metaRest}
        </p>
      ) : null}
      <div className="article-actions" ref={headerActionsRef}>
        {archiveButton}
        <a
          className="button compact"
          href={article.url}
          target="_blank"
          rel="noreferrer"
        >
          Original
        </a>
        {workId ? (
          <Link className="button compact" to={`/work/${workId}`}>
            Work
          </Link>
        ) : null}
        <SendToLooseEndsButton
          className="button compact"
          payload={{
            kind: 'article',
            title: article.title || undefined,
            url: article.url,
            outlet: article.workOutlet || article.siteName || undefined,
            source: 'read-later',
          }}
        />
        {article.markdown ? (
          <ArticleListen
            articleId={id}
            bodyRef={bodyRef}
            onMarkMoment={(anchor, at) => void markMoment(anchor, at)}
            onPlayingChange={playing => {
              const state = progressRef.current
              state.listening = playing
              if (!playing) {
                // Highlight auto-scroll settles after pause; that
                // scroll is not reading activity.
                state.suppressUntil = Date.now() + 1000
                state.dirty = false
                state.snapshot = null
                state.lastSent = scrollProgress()
              }
            }}
          />
        ) : null}
      </div>

      {showFloatingBar && article.markdown ? (
        <div className="article-floating-bar">
          <span className="article-floating-title">
            {article.title || article.url}
          </span>
          <span className="article-floating-progress-label">{progressPct}%</span>
          {archiveButton}
          <div
            className="articles-progress article-floating-progress"
            role="progressbar"
            aria-valuenow={progressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Reading progress"
          >
            <div
              className="articles-progress-bar"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      ) : null}

      {showPaste ? (
        <div className="article-fetch-error">
          <p>
            {failed
              ? `Fetching this article failed${article.fetchError ? `: ${article.fetchError}` : ''}.`
              : partial
                ? 'Only part of this article could be fetched.'
                : 'No article text yet.'}{' '}
            Open the original in your signed-in browser, then save it
            again with the Save to Commonplace bookmarklet to upgrade
            this article in place. Or paste the text below, or refetch.
          </p>
          <p>
            <a
              className="button compact"
              href={article.url}
              target="_blank"
              rel="noreferrer"
            >
              Open original
            </a>
          </p>
          <input
            type="text"
            className="article-paste-title"
            placeholder="Title"
            aria-label="Title"
            value={pasteTitle}
            onChange={event => setPasteTitle(event.target.value)}
          />
          <textarea
            className="article-paste"
            placeholder="Paste the article text (markdown works)"
            aria-label="Article text"
            rows={14}
            value={pasteText}
            onChange={event => setPasteText(event.target.value)}
          />
          <div className="article-paste-actions">
            <button
              className="button compact"
              disabled={busy || !pasteText.trim()}
              onClick={savePasted}
            >
              Save text
            </button>
            <button className="button compact" disabled={busy} onClick={refetch}>
              Refetch
            </button>
          </div>
        </div>
      ) : null}

      {article.markdown ? (
        <div
          ref={bodyRef}
          className="article-body"
          onMouseUp={onBodyMouseUp}
          onTouchEnd={onBodyTouchEnd}
          onClick={event => {
            // Links in the article are plain anchors: a modified
            // click opens a background tab and must not also open
            // the highlight bar here.
            if (!isPlainLeftClick(event)) return
            if ((event.target as Element).closest?.('a')) return
            const mark = (event.target as Element).closest?.(
              'mark[data-highlight-id]',
            )
            const highlightId = mark?.getAttribute('data-highlight-id')
            const decision = decideMarkClick(
              !!highlightId,
              window.getSelection()?.isCollapsed !== false,
            )
            if (decision !== 'open-bar' || !highlightId) return
            const highlight = (articleRef.current?.highlights || []).find(
              h => h._id === highlightId,
            )
            if (highlight) void openExistingHighlight(highlight)
          }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : null}

      {/* End of the article (#602, native #466): archive without
          scrolling back to the top row. Same button and handler,
          so busy/toast/navigate behavior is identical in every
          state. Short articles show both, exactly as native does;
          the top row remains the primary action. */}
      {article.markdown ? (
        <div className="article-end">{archiveButton}</div>
      ) : null}

      {highlightStatus === 'saving' ? (
        <div className="article-selection-bar" role="status">
          <span>Highlighting…</span>
        </div>
      ) : highlightStatus === 'failed' && failedAnchor ? (
        <div className="article-selection-bar" role="toolbar" aria-label="Highlight failed">
          <span>Highlight failed.</span>
          <span className="article-selection-text">
            {failedAnchor.text.length > 90
              ? failedAnchor.text.slice(0, 90) + '…'
              : failedAnchor.text}
          </span>
          <button
            className="button compact"
            onClick={() => void createHighlight(failedAnchor, true)}
          >
            Retry
          </button>
          <button
            className="button compact"
            onClick={() => {
              setHighlightStatus('idle')
              setFailedAnchor(null)
              failedKeyRef.current = null
            }}
          >
            Dismiss
          </button>
        </div>
      ) : active ? (
        <div
          className="article-selection-bar"
          role="toolbar"
          aria-label="Highlighted"
          onFocus={() => {
            barTouchedRef.current = true
          }}
        >
          <span className="article-highlighted-label">Highlighted</span>
          <button className="button compact" onClick={() => void deleteActiveHighlight()}>
            {highlightBarAction(active.isNew)}
          </button>
          {active.noteId ? (
            <Link
              to={`/note/${active.noteId}`}
              onClick={(event) => {
                // Modified click opens the note in a background
                // tab; this page stays, so nothing flushes as if
                // leaving it.
                if (!isPlainLeftClick(event)) return
                flushPositionBeforeNavigate()
                void flushTake()
              }}
            >
              Note
            </Link>
          ) : null}
          <SendToLooseEndsButton
            key={active.highlight._id}
            className="button compact"
            title="Send highlight to Loose Ends"
            payload={{
              kind: 'highlight',
              text: active.anchor.text,
              title: article.title || undefined,
              url: article.url,
              outlet: article.workOutlet || article.siteName || undefined,
              source: 'read-later',
            }}
          />
          <span className="article-selection-text">
            {active.anchor.text.length > 90
              ? active.anchor.text.slice(0, 90) + '…'
              : active.anchor.text}
          </span>
          <input
            type="text"
            className="article-take-input"
            placeholder="Add a take…"
            aria-label="Take"
            value={take}
            onChange={event => {
              barTouchedRef.current = true
              setTake(event.target.value)
            }}
            onBlur={() => void flushTake()}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                void flushTake()
                dismissBar()
              }
            }}
          />
          <div className="article-selection-pills">
            <span className="article-work-pill-label">Ideas</span>
            <IdeasPillList
              value={noteIdeas}
              onAddExisting={notePillOps('idea').addExisting}
              onCreateNew={notePillOps('idea').createNew}
              onRemove={notePillOps('idea').remove}
              inputId="article-highlight-idea"
              dontAutofocus
            />
          </div>
          <div className="article-selection-pills">
            <span className="article-work-pill-label">Piles</span>
            <PilesPillList
              value={notePiles}
              onAddExisting={notePillOps('pile').addExisting}
              onCreateNew={notePillOps('pile').createNew}
              onRemove={notePillOps('pile').remove}
              inputId="article-highlight-pile"
              dontAutofocus
              compact
            />
          </div>
          <button className="button compact" onClick={dismissBar}>
            Done
          </button>
        </div>
      ) : null}
    </div>
  )
}

export default Article
