import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import * as db from './Database'
import type { Article as ArticleRecord, ArticleHighlight } from './Database'
import { renderMarkdown } from './safeMarkdown'
import { findHighlightRange } from './articleHighlights'
import { markdownToPlainText } from './articleText'
import IdeasPillList from './IdeasPillList'
import PilesPillList from './PilesPillList'
import { showToast } from './Toast'

interface PendingSelection {
  text: string
  prefix: string
  suffix: string
}

const CONTEXT_CHARS = 80

// An idea/pile staged in the selection bar for the highlight note:
// either an existing record or a new name to create on save. New names
// carry a temporary `new:` id because the pill lists only report
// removals for items with an _id.
interface StagedPill {
  _id: string
  name: string
}

function stagePill(
  current: StagedPill[],
  item: { _id?: string; name?: string | null },
): StagedPill[] {
  if (
    !item._id ||
    current.some(
      p =>
        p._id === item._id ||
        (item.name && p.name.toLowerCase() === item.name.toLowerCase()),
    )
  ) {
    return current
  }
  return [...current, { _id: item._id, name: item.name || '' }]
}

function stageNewPill(current: StagedPill[], name: string): StagedPill[] {
  const trimmed = name.trim()
  if (
    !trimmed ||
    current.some(p => p.name.toLowerCase() === trimmed.toLowerCase())
  ) {
    return current
  }
  return [...current, { _id: `new:${trimmed}`, name: trimmed }]
}

function splitStaged(pills: StagedPill[]): { ids: string[]; newNames: string[] } {
  return {
    ids: pills.filter(p => !p._id.startsWith('new:')).map(p => p._id),
    newNames: pills.filter(p => p._id.startsWith('new:')).map(p => p.name),
  }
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
  return {
    text: full.slice(start, end),
    prefix: full.slice(Math.max(0, start - CONTEXT_CHARS), start),
    suffix: full.slice(end, end + CONTEXT_CHARS),
  }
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
  const [pending, setPending] = useState<PendingSelection | null>(null)
  const [take, setTake] = useState('')
  const [stagedIdeas, setStagedIdeas] = useState<StagedPill[]>([])
  const [stagedPiles, setStagedPiles] = useState<StagedPill[]>([])
  const [speaking, setSpeaking] = useState<'off' | 'playing' | 'paused'>('off')
  const [savingHighlight, setSavingHighlight] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [pasteTitle, setPasteTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const restoredRef = useRef<string | null>(null)
  const progressRef = useRef<{ lastSent: number; lastAt: number; timer: number | null }>({
    lastSent: -1,
    lastAt: 0,
    timer: null,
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

  // Restore the saved scroll position once, after the body (and its
  // highlight marks) are in place.
  useEffect(() => {
    if (!article || restoredRef.current === id) return
    restoredRef.current = id
    const progress = article.progress || 0
    progressRef.current.lastSent = progress
    if (progress > 0.01 && progress < 0.99) {
      // No cleanup: an article state update re-runs this effect, and
      // clearing the timer then would lose
      // the restore, since restoredRef already blocks rescheduling.
      window.setTimeout(() => {
        const max = document.documentElement.scrollHeight - window.innerHeight
        if (max > 0) window.scrollTo(0, progress * max)
      }, 60)
    }
  }, [article, id])

  // Keep progress saved as the reader scrolls, throttled; flush the
  // last position when leaving or hiding the page.
  useEffect(() => {
    if (!article) return
    const send = (progress: number) => {
      progressRef.current.lastSent = progress
      progressRef.current.lastAt = Date.now()
      db.updateArticle(id, { progress }).catch(() => {})
    }
    const onScroll = () => {
      if (restoredRef.current !== id) return
      const progress = scrollProgress()
      const state = progressRef.current
      if (Math.abs(progress - state.lastSent) < 0.01) return
      const wait = 2000 - (Date.now() - state.lastAt)
      if (wait <= 0) {
        send(progress)
      } else if (state.timer == null) {
        state.timer = window.setTimeout(() => {
          state.timer = null
          const latest = scrollProgress()
          if (Math.abs(latest - progressRef.current.lastSent) >= 0.01) {
            send(latest)
          }
        }, wait)
      }
    }
    const flush = () => {
      if (restoredRef.current !== id) return
      const progress = scrollProgress()
      if (Math.abs(progress - progressRef.current.lastSent) >= 0.01) {
        send(progress)
      }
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

  // Selection in the body offers highlighting. selectionchange covers
  // touch selection handles; mouseup/touchend settle it promptly.
  useEffect(() => {
    let timer: number | null = null
    const update = () => {
      if (!bodyRef.current) return
      // Don't yank the bar away while the take field has focus: typing
      // there collapses the body selection.
      const active = document.activeElement
      if (active && active.closest('.article-selection-bar')) return
      setPending(selectionAnchor(bodyRef.current))
    }
    const onSelectionChange = () => {
      if (timer != null) window.clearTimeout(timer)
      timer = window.setTimeout(update, 250)
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      if (timer != null) window.clearTimeout(timer)
    }
  }, [])

  const onBodyPointerUp = () => {
    window.setTimeout(() => {
      if (bodyRef.current) setPending(selectionAnchor(bodyRef.current))
    }, 0)
  }

  const saveHighlight = async (withTake: boolean) => {
    if (!pending || savingHighlight) return
    setSavingHighlight(true)
    try {
      const ideas = splitStaged(stagedIdeas)
      const piles = splitStaged(stagedPiles)
      const response = await db.createArticleHighlight(id, {
        text: pending.text,
        prefix: pending.prefix,
        suffix: pending.suffix,
        ...(withTake && take.trim() ? { take: take.trim() } : {}),
        ...(ideas.ids.length ? { ideaIds: ideas.ids } : {}),
        ...(ideas.newNames.length ? { newIdeaNames: ideas.newNames } : {}),
        ...(piles.ids.length ? { pileIds: piles.ids } : {}),
        ...(piles.newNames.length ? { newPileNames: piles.newNames } : {}),
      })
      const { highlight, existed } = db.highlightFromResponse(response.data)
      if (highlight) {
        setArticle(prev =>
          prev
            ? {
                ...prev,
                highlights: [
                  ...(prev.highlights || []).filter(h => h._id !== highlight._id),
                  highlight,
                ],
                highlightCount: (prev.highlightCount || prev.highlights?.length || 0) +
                  (existed ? 0 : 1),
              }
            : prev,
        )
      }
      showToast({
        kind: 'success',
        message: existed ? 'Already highlighted.' : 'Highlight saved as a note.',
      })
      setPending(null)
      setTake('')
      setStagedIdeas([])
      setStagedPiles([])
      window.getSelection()?.removeAllRanges()
    } catch {
      // Toasted by the Database interceptor; keep the selection bar up.
    } finally {
      setSavingHighlight(false)
    }
  }


  // The Work's piles/ideas in the header, edited in place with the same
  // pill lists and link endpoints as the Work page. Only shown when the
  // server includes workPiles/workIdeas on the article.
  const refreshWorkPills = useCallback(async () => {
    try {
      const response = await db.getArticle(id)
      const loaded = db.articleFromResponse(response.data)
      if (loaded) {
        setArticle(prev =>
          prev
            ? {
                ...prev,
                workPiles: loaded.workPiles,
                workIdeas: loaded.workIdeas,
                state: loaded.state,
              }
            : prev,
        )
      }
    } catch {
      // Header pills keep their optimistic state; the interceptor toasted.
    }
  }, [id])

  const workPillOps = (kind: 'pile' | 'idea') => {
    const workId = db.articleWorkId(article)
    const key = kind === 'pile' ? 'workPiles' : 'workIdeas'
    return {
      addExisting: (item: { _id?: string; name?: string | null }) => {
        if (!workId || !item._id) return
        setArticle(prev =>
          prev
            ? {
                ...prev,
                [key]: [
                  ...(prev[key] || []),
                  { _id: item._id as string, name: item.name || '' },
                ],
              }
            : prev,
        )
        db.addLinkToRecord(kind, item._id, db.types.work, workId)
          .then(() => refreshWorkPills())
          .catch(() => refreshWorkPills())
      },
      createNew: (name: string) => {
        if (!workId) return
        db.createAndLinkToRecord(kind, name, db.types.work, workId)
          .then(() => refreshWorkPills())
          .catch(() => refreshWorkPills())
      },
      remove: (itemId: string) => {
        if (!workId) return
        setArticle(prev =>
          prev
            ? { ...prev, [key]: (prev[key] || []).filter(x => x._id !== itemId) }
            : prev,
        )
        db.removeFromRecord(kind, itemId, db.types.work, workId)
          .then(() => refreshWorkPills())
          .catch(() => refreshWorkPills())
      },
    }
  }

  // Text-to-speech v0: speak the plain-text paragraphs in order.
  const toggleSpeech = () => {
    if (!('speechSynthesis' in window)) {
      showToast({ kind: 'info', message: 'Speech is not available in this browser.' })
      return
    }
    if (speaking === 'playing') {
      window.speechSynthesis.pause()
      setSpeaking('paused')
      return
    }
    if (speaking === 'paused') {
      window.speechSynthesis.resume()
      setSpeaking('playing')
      return
    }
    const { paragraphs } = markdownToPlainText(article?.markdown)
    const lines = [
      ...(article?.title ? [article.title] : []),
      ...paragraphs,
    ]
    if (!lines.length) return
    window.speechSynthesis.cancel()
    lines.forEach((line, index) => {
      const utterance = new SpeechSynthesisUtterance(line)
      if (index === lines.length - 1) {
        utterance.onend = () => setSpeaking('off')
        utterance.onerror = () => setSpeaking('off')
      }
      window.speechSynthesis.speak(utterance)
    })
    setSpeaking('playing')
  }

  const stopSpeech = useCallback(() => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel()
    setSpeaking('off')
  }, [])

  useEffect(() => stopSpeech, [id, stopSpeech])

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
  const meta = [
    article.byline,
    article.siteName,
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
      {meta ? <p className="article-meta">{meta}</p> : null}
      <div className="article-actions">
        {article.state === 'archived' ? (
          <button className="button compact" disabled={busy} onClick={() => setArchived(false)}>
            Unarchive
          </button>
        ) : (
          <button className="button compact" disabled={busy} onClick={() => setArchived(true)}>
            Archive / mark done
          </button>
        )}
        <a href={article.url} target="_blank" rel="noreferrer">
          Original
        </a>
        {workId ? <Link to={`/work/${workId}`}>Work</Link> : null}
        {article.markdown ? (
          <button className="button compact" onClick={toggleSpeech}>
            {speaking === 'playing'
              ? 'Pause'
              : speaking === 'paused'
                ? 'Resume'
                : 'Listen'}
          </button>
        ) : null}
        {speaking !== 'off' ? (
          <button className="button compact" onClick={stopSpeech}>
            Stop
          </button>
        ) : null}
      </div>

      {workId && (article.workPiles || article.workIdeas) ? (
        <div className="article-work-pills">
          {article.workPiles ? (
            <div className="article-work-pill-row">
              <span className="article-work-pill-label">Piles</span>
              <PilesPillList
                value={article.workPiles}
                onAddExisting={workPillOps('pile').addExisting}
                onCreateNew={workPillOps('pile').createNew}
                onRemove={workPillOps('pile').remove}
                inputId="article-work-pile"
                dontAutofocus
                compact
              />
            </div>
          ) : null}
          {article.workIdeas ? (
            <div className="article-work-pill-row">
              <span className="article-work-pill-label">Ideas</span>
              <IdeasPillList
                value={article.workIdeas}
                onAddExisting={workPillOps('idea').addExisting}
                onCreateNew={workPillOps('idea').createNew}
                onRemove={workPillOps('idea').remove}
                inputId="article-work-idea"
                dontAutofocus
              />
            </div>
          ) : null}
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
          onMouseUp={onBodyPointerUp}
          onTouchEnd={onBodyPointerUp}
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

      {pending ? (
        <div className="article-selection-bar" role="toolbar" aria-label="Highlight selection">
          <span className="article-selection-text">
            {pending.text.length > 90
              ? pending.text.slice(0, 90) + '…'
              : pending.text}
          </span>
          <input
            type="text"
            className="article-take-input"
            placeholder="Add a take…"
            aria-label="Take"
            value={take}
            onChange={event => setTake(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') saveHighlight(true)
            }}
          />
          <div className="article-selection-pills">
            <span className="article-work-pill-label">Ideas</span>
            <IdeasPillList
              value={stagedIdeas}
              onAddExisting={item => setStagedIdeas(prev => stagePill(prev, item))}
              onCreateNew={name => setStagedIdeas(prev => stageNewPill(prev, name))}
              onRemove={ideaId =>
                setStagedIdeas(prev => prev.filter(p => p._id !== ideaId))
              }
              inputId="article-highlight-idea"
              dontAutofocus
            />
          </div>
          <div className="article-selection-pills">
            <span className="article-work-pill-label">Piles</span>
            <PilesPillList
              value={stagedPiles}
              onAddExisting={item => setStagedPiles(prev => stagePill(prev, item))}
              onCreateNew={name => setStagedPiles(prev => stageNewPill(prev, name))}
              onRemove={pileId =>
                setStagedPiles(prev => prev.filter(p => p._id !== pileId))
              }
              inputId="article-highlight-pile"
              dontAutofocus
              compact
            />
          </div>
          <button
            className="button compact"
            disabled={savingHighlight}
            onClick={() => saveHighlight(false)}
          >
            Highlight
          </button>
          <button
            className="button compact"
            disabled={savingHighlight}
            onClick={() => saveHighlight(true)}
          >
            Save with take
          </button>
          <button
            className="button compact"
            aria-label="Dismiss"
            onClick={() => {
              setPending(null)
              setTake('')
              setStagedIdeas([])
              setStagedPiles([])
            }}
          >
            Close
          </button>
        </div>
      ) : null}
    </div>
  )
}

export default Article
