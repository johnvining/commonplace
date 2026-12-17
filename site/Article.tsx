import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import * as db from './Database'
import type { Article as ArticleRecord, ArticleHighlight } from './Database'
import { renderMarkdown } from './safeMarkdown'
import { findHighlightRange } from './articleHighlights'
import { anchorKey, decideSelection } from './articleSelection'
import type { SelectionAnchor } from './articleSelection'
import ArticleListen from './ArticleListen'
import {
  findAnchorInText,
  readLocalPosition,
  restoreChoice,
  topBlockAnchor,
  writeLocalPosition,
} from './articlePosition'
import IdeasPillList from './IdeasPillList'
import PilesPillList from './PilesPillList'
import { showToast } from './Toast'

type PendingSelection = SelectionAnchor

const CONTEXT_CHARS = 80
// How long the post-highlight bar stays up untouched. Any interaction
// with it (typing a take, adding pills) cancels the idle dismiss.
const BAR_IDLE_MS = 15000

interface NotePill {
  _id: string
  name: string
}

interface CreatedHighlight {
  highlight: ArticleHighlight
  noteId: string | null
  anchor: PendingSelection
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
      title: noteId ? 'Open highlight note' : '',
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
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [article, setArticle] = useState<ArticleRecord | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  // Highlight-on-select: selecting text creates the note at once;
  // the bar afterwards is for undo / take / ideas / piles.
  const [created, setCreated] = useState<CreatedHighlight | null>(null)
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
  const articleRef = useRef<ArticleRecord | null>(null)
  articleRef.current = article
  const createdRef = useRef<CreatedHighlight | null>(null)
  createdRef.current = created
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
  }>({
    lastSent: -1,
    lastAt: 0,
    timer: null,
    dirty: false,
    suppressUntil: 0,
    listening: false,
  })

  const html = useMemo(
    () => renderMarkdown(article?.markdown || ''),
    [article?.markdown],
  )

  props.setPageTitle(article?.title || 'Read later')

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
    state.suppressUntil = Date.now() + 1500
    if (choice === 'local' && local) {
      db.putArticlePosition(id, {
        source: 'read',
        updatedAt: local.updatedAt,
        anchorText: local.anchorText,
        progress: local.progress,
      }).catch(() => {})
    }
    if (!anchorText && !(fraction > 0.01 && fraction < 0.99)) return
    // No cleanup: an article state update re-runs this effect, and
    // clearing the timer then would lose the restore, since
    // restoredRef already blocks rescheduling.
    window.setTimeout(() => {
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
    }, 60)
  }, [article, id])

  // Keep the unified position saved as the reader scrolls by hand,
  // throttled; flush on leaving/hiding. The report is the paragraph
  // at the top of the viewport plus the scroll fraction; the
  // server resolves it to the canonical offset and derives the
  // listening seconds, so pressing play picks up here. Scrolling
  // while listening (highlight auto-scroll) is not reading
  // activity and never reports.
  useEffect(() => {
    if (!article) return
    const report = (flush = false) => {
      const state = progressRef.current
      const progress = scrollProgress()
      const blocks = bodyRef.current
        ? [...bodyRef.current.querySelectorAll(
            'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre',
          )].map(el => ({
            text: el.textContent || '',
            bottom: el.getBoundingClientRect().bottom,
          }))
        : []
      const anchorText = topBlockAnchor(blocks, 90)
      const updatedAt = Date.now()
      state.lastSent = progress
      state.lastAt = updatedAt
      state.dirty = false
      writeLocalPosition(id, { anchorText, progress, updatedAt })
      const payload = {
        source: 'read' as const,
        updatedAt,
        anchorText,
        progress,
      }
      if (flush) db.flushArticlePosition(id, payload)
      else db.putArticlePosition(id, payload).catch(() => {})
    }
    const onScroll = () => {
      if (restoredRef.current !== id) return
      const state = progressRef.current
      if (state.listening || Date.now() < state.suppressUntil) return
      state.dirty = true
      const progress = scrollProgress()
      if (Math.abs(progress - state.lastSent) < 0.01) return
      const wait = 2000 - (Date.now() - state.lastAt)
      if (wait <= 0) {
        report()
      } else if (state.timer == null) {
        state.timer = window.setTimeout(() => {
          state.timer = null
          if (progressRef.current.dirty) report()
        }, wait)
      }
    }
    const flush = () => {
      if (restoredRef.current !== id) return
      if (progressRef.current.dirty) report(true)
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
      flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, !!article])

  // Highlight on select: a settled selection in the body becomes a
  // note immediately, no button press. selectionchange (debounced)
  // covers keyboard and touch-handle selection; mouseup/touchend are
  // the fast path. Guards live in articleSelection.decideSelection.
  const flushTake = useCallback(async () => {
    const current = createdRef.current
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
    setCreated(null)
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
      if (createdRef.current && anchorKey(createdRef.current.anchor) !== key) {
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
        setTake('')
        savedTakeRef.current = ''
        setNoteIdeas([])
        setNotePiles([])
        barTouchedRef.current = false
        setCreated({
          highlight,
          noteId: db.highlightNoteId(highlight),
          anchor,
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

  const settleSelection = useCallback(() => {
    if (!bodyRef.current) return
    // Typing in the bar collapses the body selection; that is not a
    // new selection and must not dismiss or re-create anything.
    const active = document.activeElement
    if (active && active.closest('.article-selection-bar')) return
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

  const undoHighlight = useCallback(async () => {
    const current = createdRef.current
    if (!current) return
    try {
      await db.deleteArticleHighlight(id, current.highlight._id, {
        deleteNote: true,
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
    setCreated(null)
    setTake('')
    savedTakeRef.current = ''
    setNoteIdeas([])
    setNotePiles([])
    barTouchedRef.current = false
    showToast({ kind: 'success', message: 'Highlight undone.' })
  }, [id])

  // Cmd/Ctrl+Z undoes while the bar is up (not while typing, where it
  // is the text field's own undo); Escape dismisses.
  useEffect(() => {
    if (!created && highlightStatus !== 'failed') return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      if (
        created &&
        !typing &&
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'z'
      ) {
        event.preventDefault()
        void undoHighlight()
      } else if (event.key === 'Escape' && !typing) {
        if (created) dismissBar()
        else {
          setHighlightStatus('idle')
          setFailedAnchor(null)
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [created, highlightStatus, undoHighlight, dismissBar])

  // Idle dismiss, only while the bar is untouched.
  useEffect(() => {
    if (!created) return
    const timer = window.setTimeout(() => {
      if (!barTouchedRef.current) dismissBar()
    }, BAR_IDLE_MS)
    return () => window.clearTimeout(timer)
  }, [created, dismissBar])

  // Ideas/piles on the just-created note, edited in place with the
  // same pill lists and link endpoints as elsewhere. Optimistic;
  // reverted if the server refuses.
  const notePillOps = (kind: 'pile' | 'idea') => {
    const noteId = created?.noteId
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
      if (archived) navigate('/articles')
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
          <Link to="/articles">Back to read later</Link>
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

  return (
    <div className="article">
      <p className="article-back">
        <Link to="/articles">Read later</Link>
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
      <div className="article-actions">
        {article.state === 'archived' ? (
          <button className="button compact" disabled={busy} onClick={() => setArchived(false)}>
            Unarchive
          </button>
        ) : (
          <button className="button compact" disabled={busy} onClick={() => setArchived(true)}>
            Archive
          </button>
        )}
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
        {article.markdown ? (
          <ArticleListen
            articleId={id}
            bodyRef={bodyRef}
            onPlayingChange={playing => {
              const state = progressRef.current
              state.listening = playing
              if (!playing) {
                // Highlight auto-scroll settles after pause; that
                // scroll is not reading activity.
                state.suppressUntil = Date.now() + 1000
                state.dirty = false
                state.lastSent = scrollProgress()
              }
            }}
          />
        ) : null}
      </div>

      {showPaste ? (
        <div className="article-fetch-error">
          <p>
            {failed
              ? `Fetching this article failed${article.fetchError ? `: ${article.fetchError}` : ''}.`
              : partial
                ? 'Only part of this article could be fetched.'
                : 'No article text yet.'}{' '}
            Paste the text below, or refetch.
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
            const mark = (event.target as Element).closest?.('mark[data-note-id]')
            const noteId = mark?.getAttribute('data-note-id')
            if (noteId && window.getSelection()?.isCollapsed !== false) {
              navigate(`/note/${noteId}`)
            }
          }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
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
      ) : created ? (
        <div
          className="article-selection-bar"
          role="toolbar"
          aria-label="Highlighted"
          onFocus={() => {
            barTouchedRef.current = true
          }}
        >
          <span className="article-highlighted-label">Highlighted</span>
          <button className="button compact" onClick={() => void undoHighlight()}>
            Undo
          </button>
          {created.noteId ? (
            <Link to={`/note/${created.noteId}`}>Note</Link>
          ) : null}
          <span className="article-selection-text">
            {created.anchor.text.length > 90
              ? created.anchor.text.slice(0, 90) + '…'
              : created.anchor.text}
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
