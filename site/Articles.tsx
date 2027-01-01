import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import * as db from './Database'
import type { Article, ArticleSaveTokenStatus } from './Database'
import { buildSaveBookmarklet } from './articleBookmarklet'
import {
  bookmarkletSectionMode,
  bookmarkletStatusLine,
} from './articlesBookmarkletSection'
import { showToast } from './Toast'
import readLaterFavicon from 'url:./favicon-read-later.svg'
import readLaterFaviconDark from 'url:./favicon-read-later-dark.svg'
import { useSurfaceFavicon } from './favicon'
import { isEditingFocus, publishIfChanged, useSilentPoll } from './silentRefresh'
import { isPlainLeftClick } from './utils'
import { articleAudioView, audioIsPreparing } from './articleAudioStatus'
import {
  audioDurationLabel,
  canGoNext,
  canGoPrevious,
  listeningFraction,
  mergePlaylistQueue,
  nextPlaylistIndex,
  playlistIndex,
  playlistItems,
  playlistStartSeconds,
  shouldAdoptUnifiedPosition,
  playlistTotalSeconds,
  previousAction,
} from './articlePlaylist'
import ListenMiniPlayer, {
  BookIcon,
  LISTEN_SPEEDS,
  MusicListIcon,
  PauseIcon,
  PlayCircleIcon,
  PlayIcon,
  WaveformIcon,
} from './ListenMiniPlayer'

type Tab = 'unread' | 'listen' | 'archived' | 'all'

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'unread', label: 'Unread' },
  // Unread articles with audio prepared, playable as a playlist.
  { key: 'listen', label: 'Listen' },
  { key: 'archived', label: 'Archive' },
  { key: 'all', label: 'All' },
]

function metaLine(article: Article): string {
  const parts: string[] = []
  // Author record capitalization wins, same as the reader; the raw
  // extracted byline is only a fallback when no author is attached.
  const authorNames = (article.workAuthors ?? [])
    .map((a) => a.name)
    .filter(Boolean)
  if (authorNames.length) parts.push(authorNames.join(', '))
  else if (article.byline) parts.push(article.byline)
  const outlet = article.workOutlet || article.siteName
  if (outlet) parts.push(outlet)
  if (article.readingMinutes) {
    parts.push(`${Math.max(1, Math.round(article.readingMinutes))} min`)
  }
  const highlights = article.highlightCount ?? article.highlights?.length ?? 0
  if (highlights) {
    parts.push(`${highlights} highlight${highlights === 1 ? '' : 's'}`)
  }
  if (article.state === 'archived') parts.push('archived')
  if (article.tts?.status === 'ready' && article.tts.voiceName) {
    parts.push(`voice ${article.tts.voiceName}`)
  }
  return parts.join(' · ')
}

// iOS playlist row meta: byline · outlet · audio duration · N% listened.
function listenMetaLine(
  article: Article,
  live: { id: string | null; currentTime: number; duration: number },
): string {
  const parts: string[] = []
  const authorNames = (article.workAuthors ?? []).map((a) => a.name).filter(Boolean)
  if (authorNames.length) parts.push(authorNames.join(', '))
  else if (article.byline) parts.push(article.byline)
  const outlet = article.workOutlet || article.siteName
  if (outlet) parts.push(outlet)
  const duration = audioDurationLabel(article.tts?.durationSeconds)
  if (duration) parts.push(duration)
  const fraction = listeningFraction(article, live)
  if (fraction != null && fraction > 0 && fraction < 1) {
    parts.push(`${Math.round(fraction * 100)}% listened`)
  }
  return parts.join(' · ')
}

// Audio state for one queue row: Prepare audio when there is none,
// Preparing… while a render runs, Audio ready · N min when it exists,
// Retry after a failure. Preparing is on demand only — this button is
// the press that spends; a ready row has no button and never re-renders.
function ArticleAudioControl({
  article,
  onTts,
}: {
  article: Article
  onTts: (id: string, tts: Article['tts']) => void
}) {
  const [starting, setStarting] = useState(false)
  const view = articleAudioView(article.tts)

  if (view.kind === 'preparing' || view.kind === 'ready') {
    return (
      <span className="articles-row-audio" role="status">
        {view.label}
      </span>
    )
  }
  // No text to speak until the fetch is fixed; a retry of the audio
  // would only fail the same way.
  if (article.fetchStatus === 'failed') return null

  const prepare = async () => {
    if (starting) return
    setStarting(true)
    try {
      const tts = await db.startArticleTts(article._id)
      onTts(article._id, {
        status: tts.status,
        mock: tts.mock,
        durationSeconds: tts.durationSeconds ?? null,
        positionSeconds: tts.positionSeconds,
        error: tts.error ?? null,
      })
    } catch {
      // Toasted by the Database interceptor; row keeps its old state.
    } finally {
      setStarting(false)
    }
  }

  return (
    <button
      type="button"
      className="articles-row-audio-button"
      onClick={prepare}
      disabled={starting}
      title={
        view.kind === 'failed' && view.error
          ? `Audio failed: ${view.error}`
          : 'Render listening audio for this article'
      }
    >
      {starting ? 'Preparing audio…' : view.label}
    </button>
  )
}

// The read-later queue: save a URL, read it here later, archive when done.
function Articles(props: any) {
  useSurfaceFavicon(readLaterFavicon, readLaterFaviconDark)
  const [searchParams, setSearchParams] = useSearchParams()
  // The tab lives in the URL (?tab=listen), so each tab is a plain
  // anchor with a real href: Cmd/Ctrl/middle-click opens that queue
  // in a background tab, a plain click switches in place.
  const tabParam = searchParams.get('tab')
  const tab: Tab = TABS.some((t) => t.key === tabParam) ? (tabParam as Tab) : 'unread'
  const setTab = useCallback(
    (next: Tab) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev)
          if (next === 'unread') params.delete('tab')
          else params.set('tab', next)
          return params
        },
        { replace: true }
      )
    },
    [setSearchParams]
  )
  const [articles, setArticles] = useState<Article[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [url, setUrl] = useState('')
  const [saving, setSaving] = useState(false)
  const bookmarkletRef = useRef<HTMLAnchorElement | null>(null)
  const saveBookmarkletRef = useRef<HTMLAnchorElement | null>(null)
  const autoSavedRef = useRef<string | null>(null)
  const [saveTokenStatus, setSaveTokenStatus] =
    useState<ArticleSaveTokenStatus | null>(null)
  // Plaintext exists only right after create/rotate; it is never
  // fetched back, so the bookmarklet can only be copied then.
  const [newSaveToken, setNewSaveToken] = useState('')
  const [saveTokenBusy, setSaveTokenBusy] = useState(false)
  const [managingBookmarklet, setManagingBookmarklet] = useState(false)
  // Listen playlist playback (tab === 'listen'): one <audio> element
  // plays the ready articles back to back; the now-playing row is
  // highlighted and scrolled into view as playback moves.
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [queue, setQueue] = useState<Article[]>([])
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [buffering, setBuffering] = useState(false)
  const [playlistError, setPlaylistError] = useState('')
  const [speed, setSpeed] = useState(() => {
    const saved = Number(localStorage.getItem('article-tts-speed'))
    return LISTEN_SPEEDS.includes(saved) ? saved : 1
  })
  const skipOnFailureRef = useRef(false)
  const queueRef = useRef<Article[]>([])
  queueRef.current = queue
  const playingIdRef = useRef<string | null>(null)
  playingIdRef.current = playingId
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const rowRefs = useRef(new Map<string, HTMLLIElement>())
  const lastPositionSaveRef = useRef(0)

  props.setPageTitle('read later')

  // Only the latest load may publish: switching tabs (or a silent
  // poll for the previous tab) must not let a slower earlier
  // response replace the current tab's list.
  const loadSeqRef = useRef(0)
  const load = useCallback(async (which: Tab, silent = false) => {
    const seq = ++loadSeqRef.current
    if (!silent) {
      setLoading(true)
      setLoadError('')
    }
    try {
      const response =
        which === 'listen'
          ? await db.getArticles('unread', 'ready')
          : await db.getArticles(which)
      if (seq !== loadSeqRef.current) return
      const fresh = db.articlesFromResponse(response.data)
      // Silent cycles publish only on change (#530): no loading
      // flash, and the playlist queue effect never re-runs for
      // an identical queue.
      if (silent) publishIfChanged(setArticles, fresh)
      else setArticles(fresh)
    } catch (error: any) {
      if (seq !== loadSeqRef.current) return
      if (!silent) {
        setLoadError(error?.response?.data?.message || 'Could not load the queue.')
      }
    } finally {
      if (!silent && seq === loadSeqRef.current) setLoading(false)
    }
  }, [])

  // Silent auto-refresh (#530). Skipped while saving a URL or
  // typing in the save box; playback state is separate and
  // the queue merge keeps the playing article.
  useSilentPoll(async () => {
    if (saving || isEditingFocus()) return
    await load(tab, true)
  })

  useEffect(() => {
    load(tab)
  }, [tab, load])

  const setArticleTts = useCallback((id: string, tts: Article['tts']) => {
    setArticles(prev =>
      prev.map(a => (a._id === id ? { ...a, tts } : a)),
    )
  }, [])

  const savePlaylistPosition = useCallback(
    (id: string, seconds: number) => {
      // Unified position (#609), stamped with the activity time
      // like the single-article player, so reading (web or
      // native) resumes where playlist listening stopped and a
      // delayed save cannot outrank newer activity elsewhere.
      // Finished saves the duration: the canonical spot is the
      // end, and the next start treats near-end as start-over.
      db.putArticlePosition(id, {
        source: 'listen',
        updatedAt: Date.now(),
        positionSeconds: seconds,
      }).catch(() => {})
      setArticles(prev =>
        prev.map(a =>
          a._id === id && a.tts
            ? { ...a, tts: { ...a.tts, positionSeconds: seconds } }
            : a,
        ),
      )
    },
    [],
  )

  const startPlaylistArticle = useCallback(
    (article: Article, items: Article[], skipOnFailure: boolean) => {
      const audio = audioRef.current
      if (!audio) return
      const prevId = playingIdRef.current
      if (prevId && prevId !== article._id && audio.currentTime > 0) {
        savePlaylistPosition(prevId, audio.currentTime)
      }
      skipOnFailureRef.current = skipOnFailure
      setPlaylistError('')
      setQueue(items)
      setPlayingId(article._id)
      setCurrentTime(playlistStartSeconds(article))
      setDuration(article.tts?.durationSeconds ?? 0)
      audio.src = db.articleTtsAudioUrl(article._id)
      audio.playbackRate = speed
      const startAt = playlistStartSeconds(article)
      const seek = () => {
        if (startAt > 0) audio.currentTime = startAt
        audio.removeEventListener('loadedmetadata', seek)
      }
      audio.addEventListener('loadedmetadata', seek)
      void audio.play().catch(() => {})
      // Honor the unified position (#609): the list snapshot can
      // predate reading/listening on another surface, so fetch
      // the canonical spot and adopt it if it differs and
      // playback has not moved on. Advance (next/previous/
      // ended) goes through this same start path.
      db.getArticlePosition(article._id)
        .then((position) => {
          if (!position || playingIdRef.current !== article._id) return
          const fresh = playlistStartSeconds(
            article,
            position.positionSeconds,
          )
          if (
            position.positionSeconds != null &&
            shouldAdoptUnifiedPosition(startAt, fresh, audio.currentTime)
          ) {
            audio.currentTime = fresh
            setCurrentTime(fresh)
          }
        })
        .catch(() => {})
    },
    [savePlaylistPosition, speed],
  )

  const playPlaylistArticle = useCallback(
    (article: Article, items: Article[]) => {
      const audio = audioRef.current
      if (!audio) return
      if (playingIdRef.current === article._id && audio.src) {
        setQueue(items)
        if (audio.paused) void audio.play().catch(() => {})
        else audio.pause()
        return
      }
      startPlaylistArticle(article, items, false)
    },
    [startPlaylistArticle],
  )

  // iOS playAll: toggles the current player, else starts at the top
  // and skips past failures.
  const playAll = useCallback(
    (items: Article[]) => {
      const audio = audioRef.current
      if (playingIdRef.current && audio?.src) {
        if (audio.paused) void audio.play().catch(() => {})
        else audio.pause()
        return
      }
      if (items.length) startPlaylistArticle(items[0], items, true)
    },
    [startPlaylistArticle],
  )

  const stopPlaylist = useCallback(() => {
    const audio = audioRef.current
    if (playingIdRef.current && audio && audio.currentTime > 0) {
      savePlaylistPosition(playingIdRef.current, audio.currentTime)
    }
    audio?.pause()
    if (audio) audio.removeAttribute('src')
    setPlayingId(null)
    setIsPlaying(false)
    setCurrentTime(0)
    setBuffering(false)
  }, [savePlaylistPosition])

  const nextArticle = useCallback(() => {
    const items = queueRef.current
    const idx = playlistIndex(items, playingIdRef.current)
    if (canGoNext(items, idx)) startPlaylistArticle(items[idx + 1], items, true)
  }, [startPlaylistArticle])

  const previousArticle = useCallback(() => {
    const audio = audioRef.current
    const items = queueRef.current
    const action = previousAction(items, playingIdRef.current, audio?.currentTime ?? 0)
    if (action === 'restart') {
      if (audio) audio.currentTime = 0
      setCurrentTime(0)
      if (playingIdRef.current) savePlaylistPosition(playingIdRef.current, 0)
    } else if (action >= 0) {
      startPlaylistArticle(items[action], items, false)
    }
  }, [savePlaylistPosition, startPlaylistArticle])

  const onPlaylistEnded = useCallback(() => {
    const items = queueRef.current
    const finished = items.find((a) => a._id === playingIdRef.current)
    if (finished?.tts?.durationSeconds) {
      savePlaylistPosition(finished._id, finished.tts.durationSeconds)
    }
    const nextIndex = nextPlaylistIndex(items, playingIdRef.current)
    if (nextIndex === -1) {
      setPlayingId(null)
      setIsPlaying(false)
      setCurrentTime(0)
      return
    }
    startPlaylistArticle(items[nextIndex], items, true)
  }, [savePlaylistPosition, startPlaylistArticle])

  const onPlaylistError = useCallback(() => {
    setBuffering(false)
    setPlaylistError('Could not play this audio.')
    if (skipOnFailureRef.current) {
      const items = queueRef.current
      const idx = playlistIndex(items, playingIdRef.current)
      if (canGoNext(items, idx)) startPlaylistArticle(items[idx + 1], items, true)
    }
  }, [startPlaylistArticle])

  // Queue updates keep the playing article (iOS updateQueue).
  useEffect(() => {
    if (tab !== 'unread' && tab !== 'listen') return
    const eligible = playlistItems(articles)
    setQueue((prev) => {
      const current = prev.find((a) => a._id === playingIdRef.current) ?? null
      return mergePlaylistQueue(
        eligible,
        current,
        playlistIndex(prev, playingIdRef.current),
      )
    })
  }, [articles, tab])

  // Jump to the now-playing row as playback moves.
  useEffect(() => {
    if (tab === 'listen' && playingId) {
      rowRefs.current
        .get(playingId)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [tab, playingId])

  // Media Session: lock-screen / hardware-key transport, the web
  // equivalent of the iOS lock-screen controls.
  const currentArticle = queue.find((a) => a._id === playingId) ?? null
  useEffect(() => {
    if (!currentArticle || !('mediaSession' in navigator)) return
    const authors = (currentArticle.workAuthors ?? []).map((a) => a.name).filter(Boolean)
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentArticle.title || currentArticle.url,
      artist: authors.join(', ') || currentArticle.byline || undefined,
      album: 'Listen playlist',
    })
    navigator.mediaSession.setActionHandler('play', () => audioRef.current?.play())
    navigator.mediaSession.setActionHandler('pause', () => audioRef.current?.pause())
    navigator.mediaSession.setActionHandler('previoustrack', previousArticle)
    navigator.mediaSession.setActionHandler('nexttrack', nextArticle)
    navigator.mediaSession.setActionHandler('seekbackward', () => {
      const a = audioRef.current
      if (a) a.currentTime = Math.max(0, a.currentTime - 15)
    })
    navigator.mediaSession.setActionHandler('seekforward', () => {
      const a = audioRef.current
      if (a) a.currentTime = a.currentTime + 15
    })
  }, [currentArticle, nextArticle, previousArticle])

  // Rows with a render in flight poll until ready/failed; settled
  // rows never poll.
  const preparingIds = articles
    .filter(a => audioIsPreparing(a.tts))
    .map(a => a._id)
    .join(',')
  useEffect(() => {
    if (!preparingIds) return
    const ids = preparingIds.split(',')
    const timer = window.setInterval(() => {
      ids.forEach(id => {
        db.getArticleTts(id)
          .then(tts =>
            setArticleTts(id, {
              status: tts.status,
              mock: tts.mock,
              durationSeconds: tts.durationSeconds ?? null,
              positionSeconds: tts.positionSeconds,
              error: tts.error ?? null,
            }),
          )
          .catch(() => {})
      })
    }, 5000)
    return () => window.clearInterval(timer)
  }, [preparingIds, setArticleTts])

  // React refuses javascript: hrefs, so the bookmarklet's href is set
  // directly on the element. Drag it to the bookmarks bar; clicking it
  // on any page opens this queue with that page's URL to save.
  useEffect(() => {
    const link = bookmarkletRef.current
    if (!link) return
    const target = `${window.location.origin}/articles?save=`
    link.href =
      `javascript:void(window.open('${target}'+encodeURIComponent(location.href),'_blank'))`
  }, [saveTokenStatus, newSaveToken, managingBookmarklet])

  useEffect(() => {
    db.getArticleSaveTokenStatus()
      .then(setSaveTokenStatus)
      .catch(() => setSaveTokenStatus({ exists: false }))
  }, [])

  // Same javascript: href workaround as the URL bookmarklet above.
  useEffect(() => {
    const link = saveBookmarkletRef.current
    if (!link || !newSaveToken) return
    link.href = buildSaveBookmarklet(window.location.origin, newSaveToken)
  }, [newSaveToken])

  const createSaveToken = async () => {
    if (
      saveTokenStatus?.exists &&
      !window.confirm(
        'Rotate the save token? Every existing copy of the bookmarklet stops working.',
      )
    ) {
      return
    }
    setSaveTokenBusy(true)
    try {
      const status = await db.createArticleSaveToken()
      setNewSaveToken(status.token || '')
      setSaveTokenStatus({ ...status, exists: true, token: undefined })
      showToast({
        kind: 'success',
        message: 'Save token created. Drag the bookmarklet to your bookmarks bar now.',
      })
    } catch {
      // Toasted by the Database interceptor.
    } finally {
      setSaveTokenBusy(false)
    }
  }

  const revokeSaveToken = async () => {
    if (!window.confirm('Revoke the save token? The bookmarklet stops working.')) {
      return
    }
    setSaveTokenBusy(true)
    try {
      setSaveTokenStatus(await db.deleteArticleSaveToken())
      setNewSaveToken('')
      setManagingBookmarklet(false)
      showToast({ kind: 'success', message: 'Save token revoked.' })
    } catch {
      // Toasted by the Database interceptor.
    } finally {
      setSaveTokenBusy(false)
    }
  }

  const save = useCallback(
    async (rawUrl: string) => {
      const trimmed = rawUrl.trim()
      if (!trimmed || saving) return
      setSaving(true)
      try {
        const response = await db.createArticle(trimmed)
        const article = db.articleFromResponse(response.data)
        setUrl('')
        if (article?.fetchStatus === 'failed') {
          showToast({
            kind: 'error',
            message: 'Saved, but fetching the article failed. Open it to paste the text.',
          })
        } else {
          showToast({
            kind: 'success',
            message: article?.outcome === 'upgraded' ? 'Upgraded the existing article.' : article?.existed ? 'Already in your queue.' : 'Saved to read later.',
          })
        }
        if (tab !== 'unread') setTab('unread')
        else load('unread')
      } catch {
        // The Database interceptor already toasted the server's message.
      } finally {
        setSaving(false)
      }
    },
    [saving, tab, load],
  )

  // ?save=<url> (the bookmarklet) saves on load, then clears the param
  // so a refresh doesn't save again.
  useEffect(() => {
    const toSave = searchParams.get('save')
    if (!toSave || autoSavedRef.current === toSave) return
    autoSavedRef.current = toSave
    const next = new URLSearchParams(searchParams)
    next.delete('save')
    setSearchParams(next, { replace: true })
    save(toSave)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  const setArchived = async (article: Article, archived: boolean) => {
    try {
      await db.updateArticle(article._id, {
        state: archived ? 'archived' : 'unread',
      })
      setArticles(prev =>
        tab === 'all'
          ? prev.map(a =>
              a._id === article._id
                ? { ...a, state: archived ? 'archived' : 'unread' }
                : a,
            )
          : prev.filter(a => a._id !== article._id),
      )
      showToast({
        kind: 'success',
        message: archived ? 'Archived.' : 'Moved back to unread.',
      })
    } catch {
      // Toasted by the Database interceptor.
    }
  }

  const remove = async (article: Article) => {
    if (!window.confirm(`Delete "${article.title || article.url}" from the queue?`)) {
      return
    }
    try {
      await db.deleteArticle(article._id)
      setArticles(prev => prev.filter(a => a._id !== article._id))
      showToast({ kind: 'success', message: 'Deleted.' })
    } catch {
      // Toasted by the Database interceptor.
    }
  }

  const listenItems = tab === 'listen' ? playlistItems(articles) : queue
  const bannerItems = playlistItems(articles)
  const currentIndex = playlistIndex(queue, playingId)
  const live = { id: playingId, currentTime, duration }

  return (
    <div className={'articles' + (playingId ? ' articles-has-playlist-bar' : '')}>
      <h1 className="articles-title">read later</h1>

      <div className="articles-tabs" role="tablist" aria-label="Queue">
        {TABS.map(({ key, label }) => (
          <a
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={'articles-tab' + (tab === key ? ' selected' : '')}
            href={key === 'unread' ? '/articles' : `/articles?tab=${key}`}
            onClick={(event) => {
              if (!isPlainLeftClick(event)) return
              event.preventDefault()
              setTab(key)
            }}
          >
            {label}
          </a>
        ))}
      </div>

      <form
        className="articles-save"
        onSubmit={event => {
          event.preventDefault()
          save(url)
        }}
      >
        <input
          type="text"
          inputMode="url"
          placeholder="Paste a URL to save"
          aria-label="URL to save"
          value={url}
          onChange={event => setUrl(event.target.value)}
        />
        <button type="submit" className="button compact" disabled={saving || !url.trim()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </form>
      {(() => {
        const mode = bookmarkletSectionMode({
          statusLoaded: saveTokenStatus !== null,
          tokenExists: !!saveTokenStatus?.exists,
          newToken: newSaveToken,
          managing: managingBookmarklet,
        })
        if (mode === 'loading') return null
        if (mode === 'compact') {
          return (
            <p className="articles-bookmarklet-compact">
              {bookmarkletStatusLine(saveTokenStatus || {})}
              {' · '}
              <button
                type="button"
                className="articles-manage-link"
                onClick={() => setManagingBookmarklet(true)}
              >
                Manage
              </button>
            </p>
          )
        }
        return (
          <section className="articles-save-token" aria-label="Save from logged-in sites">
            <h2 className="articles-save-token-title">Save from logged-in sites</h2>
            <p>
              For WSJ and other login walls: this bookmarklet runs on the
              article page, where you are signed in, and sends the page text
              here.
            </p>
            {saveTokenStatus?.exists ? (
              <p className="articles-save-token-meta">
                {bookmarkletStatusLine(saveTokenStatus)}.
              </p>
            ) : null}
            <div className="articles-save-token-actions">
              <button
                className="button compact"
                onClick={createSaveToken}
                disabled={saveTokenBusy}
              >
                {saveTokenStatus?.exists ? 'Rotate token' : 'Create save token'}
              </button>
              {saveTokenStatus?.exists ? (
                <button
                  className="button compact articles-delete"
                  onClick={revokeSaveToken}
                  disabled={saveTokenBusy}
                >
                  Revoke
                </button>
              ) : null}
              {saveTokenStatus?.exists && !newSaveToken ? (
                <button
                  className="button compact"
                  onClick={() => setManagingBookmarklet(false)}
                >
                  Hide
                </button>
              ) : null}
            </div>
            {newSaveToken ? (
              <>
                <p>
                  Drag{' '}
                  <a
                    ref={saveBookmarkletRef}
                    href="/articles"
                    onClick={event => {
                      if (!isPlainLeftClick(event)) return
                      event.preventDefault()
                      showToast({
                        kind: 'info',
                        message:
                          'Drag this link to your bookmarks bar, then click it on a logged-in article page.',
                      })
                    }}
                  >
                    Save to Commonplace
                  </a>{' '}
                  to your bookmarks bar. It is shown once; copy it now if you
                  need it elsewhere:
                </p>
                <textarea
                  className="articles-save-token-text"
                  readOnly
                  rows={3}
                  value={buildSaveBookmarklet(window.location.origin, newSaveToken)}
                  onFocus={event => event.target.select()}
                  aria-label="Bookmarklet code"
                />
                <div className="articles-save-token-actions">
                  <button
                    className="button compact"
                    onClick={() => {
                      setNewSaveToken('')
                      setManagingBookmarklet(false)
                    }}
                  >
                    Done
                  </button>
                </div>
              </>
            ) : saveTokenStatus?.exists ? (
              <p>
                The bookmarklet itself is only shown when the token is
                created. Rotate to get a fresh one.
              </p>
            ) : null}
            <p className="articles-bookmarklet">
              Or drag{' '}
              <a
                ref={bookmarkletRef}
                href="/articles"
                onClick={event => {
                  if (!isPlainLeftClick(event)) return
                  event.preventDefault()
                  showToast({
                    kind: 'info',
                    message:
                      'Drag this link to your bookmarks bar, then click it on a page to save that page.',
                  })
                }}
              >
                Save link to Commonplace
              </a>{' '}
              to save a page by URL only (no login-wall text).
            </p>
            <p className="articles-save-token-meta">
              Anyone holding the bookmarklet can save articles to your queue —
              nothing else; it cannot read your notes. Rotating or revoking
              kills every old copy. On iOS, Safari makes bookmarklets awkward
              to install; a Shortcut/share extension is later work.
            </p>
          </section>
        )
      })()}

      {tab === 'unread' && !loading && !loadError ? (
        <div className="articles-listen-banner">
          <a
            className="articles-listen-banner-main"
            href="/articles?tab=listen"
            onClick={(event) => {
              if (!isPlainLeftClick(event)) return
              event.preventDefault()
              setTab('listen')
            }}
            aria-label="Open listen playlist"
          >
            <span className="articles-listen-banner-icon"><MusicListIcon /></span>
            <span className="articles-listen-banner-text">
              <span className="articles-listen-banner-title">Listen playlist</span>
              <span className="articles-listen-banner-subtitle">
                {currentArticle
                  ? `Now: ${currentArticle.title || currentArticle.url}`
                  : bannerItems.length === 0
                    ? 'Prepare audio on an article to add it here'
                    : `${bannerItems.length} ready article${bannerItems.length === 1 ? '' : 's'}${
                        audioDurationLabel(playlistTotalSeconds(bannerItems))
                          ? ` · ${audioDurationLabel(playlistTotalSeconds(bannerItems))}`
                          : ''
                      }`}
              </span>
            </span>
          </a>
          <button
            type="button"
            className="articles-listen-banner-play"
            disabled={bannerItems.length === 0}
            onClick={() => playAll(bannerItems)}
            aria-label={isPlaying ? 'Pause playlist' : 'Play playlist'}
          >
            <PlayCircleIcon pause={isPlaying} />
          </button>
          <span className="articles-listen-banner-chevron" aria-hidden="true">›</span>
        </div>
      ) : null}

      {loading ? (
        <p className="articles-empty">Loading…</p>
      ) : loadError ? (
        <p className="articles-empty">
          {loadError}{' '}
          <button className="button compact" onClick={() => load(tab)}>
            Retry
          </button>
        </p>
      ) : articles.length === 0 ? (
        tab === 'listen' ? (
          <div className="articles-listen-empty">
            <span className="articles-listen-empty-icon"><MusicListIcon /></span>
            <h2>No ready audio yet</h2>
            <p>
              Prepare audio from an unread article's menu. Once it says Audio
              ready, the article appears here automatically.
            </p>
          </div>
        ) : (
          <p className="articles-empty">
            {tab === 'archived'
              ? 'Nothing archived yet.'
              : 'Nothing to read. Save a URL above.'}
          </p>
        )
      ) : (
        <>
          {tab === 'listen' ? (
            <div className="articles-listen-summary">
              <div>
                <div className="articles-listen-summary-title">Unread with audio</div>
                <div className="articles-listen-summary-line">
                  {listenItems.length} article{listenItems.length === 1 ? '' : 's'}
                  {audioDurationLabel(playlistTotalSeconds(listenItems))
                    ? ` · ${audioDurationLabel(playlistTotalSeconds(listenItems))}`
                    : ''}
                </div>
              </div>
              <button
                type="button"
                className="button compact articles-listen-playall"
                onClick={() => playAll(listenItems)}
              >
                {isPlaying ? <PauseIcon /> : <PlayIcon />}
                {isPlaying ? 'Pause' : 'Play all'}
              </button>
            </div>
          ) : null}
          <ul className="articles-list">
          {(tab === 'listen' ? listenItems : articles).map((article, index) => {
            const progress = Math.min(1, Math.max(0, article.progress || 0))
            const failed = article.fetchStatus === 'failed'
            if (tab === 'listen') {
              const isCurrent = playingId === article._id
              const fraction = listeningFraction(article, live)
              return (
                <li
                  key={article._id}
                  ref={el => {
                    if (el) rowRefs.current.set(article._id, el)
                    else rowRefs.current.delete(article._id)
                  }}
                  className={'articles-listen-row' + (isCurrent ? ' now-playing' : '')}
                >
                  <button
                    type="button"
                    className="articles-listen-row-main"
                    onClick={() => playPlaylistArticle(article, listenItems)}
                    aria-label={
                      isCurrent
                        ? `Pause or resume ${article.title || 'article'}`
                        : `Play from ${article.title || 'article'}`
                    }
                  >
                    <span className="articles-listen-row-number">
                      {isCurrent ? <WaveformIcon /> : index + 1}
                    </span>
                    <span className="articles-listen-row-text">
                      <span className="articles-listen-row-title">
                        {article.title || article.url}
                      </span>
                      <span className="articles-listen-row-meta">
                        {listenMetaLine(article, live)}
                      </span>
                      {fraction != null && fraction > 0 && fraction < 1 ? (
                        <span className="articles-listen-progress" aria-hidden="true">
                          <span style={{ width: `${fraction * 100}%` }} />
                        </span>
                      ) : null}
                    </span>
                    <span className="articles-listen-row-play">
                      <PlayCircleIcon pause={isCurrent && isPlaying} />
                    </span>
                  </button>
                  <Link
                    to={`/article/${article._id}`} state={{ returnTo: '/articles' }}
                    className="articles-listen-row-open"
                    aria-label="Open article"
                  >
                    <BookIcon />
                  </Link>
                </li>
              )
            }
            return (
              <li
                key={article._id}
                ref={el => {
                  if (el) rowRefs.current.set(article._id, el)
                  else rowRefs.current.delete(article._id)
                }}
                className="articles-row"
              >
                <div className="articles-row-main">
                  <Link to={`/article/${article._id}`} state={{ returnTo: '/articles' }} className="articles-row-title">
                    {article.title || article.url}
                  </Link>
                  <div className="articles-row-meta">
                    {metaLine(article)}
                    {!failed && metaLine(article) ? ' · ' : null}
                    <ArticleAudioControl article={article} onTts={setArticleTts} />
                  </div>
                  {failed ? (
                    <div className="articles-row-error">
                      Fetch failed{article.fetchError ? `: ${article.fetchError}` : ''}.{' '}
                      <Link to={`/article/${article._id}`} state={{ returnTo: '/articles' }}>Open to paste the text</Link> or
                      refetch.
                    </div>
                  ) : article.fetchStatus === 'partial' ? (
                    <div className="articles-row-error">
                      Only part of this article could be fetched.
                    </div>
                  ) : null}
                  {progress > 0 ? (
                    <div
                      className="articles-progress"
                      role="progressbar"
                      aria-valuenow={Math.round(progress * 100)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Reading progress"
                    >
                      <div
                        className="articles-progress-bar"
                        style={{ width: `${Math.round(progress * 100)}%` }}
                      />
                    </div>
                  ) : null}
                </div>
                <div className="articles-row-actions">
                  {article.state === 'archived' ? (
                    <button
                      type="button"
                      className="button compact"
                      onClick={() => setArchived(article, false)}
                    >
                      Unarchive
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button compact"
                      onClick={() => setArchived(article, true)}
                    >
                      Archive
                    </button>
                  )}
                  <button
                    type="button"
                    className="button compact articles-delete"
                    onClick={() => remove(article)}
                  >
                    Delete
                  </button>
                </div>
              </li>
            )
          })}
          </ul>
        </>
      )}

      <audio
        ref={audioRef}
        preload="none"
        onPlay={() => { setIsPlaying(true); setBuffering(false) }}
        onPause={() => {
          setIsPlaying(false)
          const audio = audioRef.current
          if (playingIdRef.current && audio && audio.currentTime > 0) {
            savePlaylistPosition(playingIdRef.current, audio.currentTime)
          }
        }}
        onEnded={onPlaylistEnded}
        onError={onPlaylistError}
        onWaiting={() => setBuffering(true)}
        onPlaying={() => setBuffering(false)}
        onLoadedMetadata={() => {
          const audio = audioRef.current
          if (audio && Number.isFinite(audio.duration)) setDuration(audio.duration)
        }}
        onTimeUpdate={() => {
          const audio = audioRef.current
          if (!playingIdRef.current || !audio) return
          setCurrentTime(audio.currentTime)
          const now = Date.now()
          if (now - lastPositionSaveRef.current > 10000) {
            lastPositionSaveRef.current = now
            savePlaylistPosition(playingIdRef.current, audio.currentTime)
          }
        }}
      />
      {currentArticle ? (
        <div className="articles-playlist-float" role="region" aria-label="Listen playlist">
          <div className="articles-playlist-float-head">
            <span className="articles-playlist-float-icon"><MusicListIcon /></span>
            <span className="articles-playlist-float-text">
              <span className="articles-playlist-float-title">
                {currentArticle.title || currentArticle.url}
              </span>
              {currentIndex >= 0 ? (
                <span className="articles-playlist-float-position">
                  Article {currentIndex + 1} of {queue.length}
                </span>
              ) : null}
            </span>
            {tab !== 'listen' ? (
              <a
                className="articles-playlist-float-btn"
                href="/articles?tab=listen"
                onClick={(event) => {
                  if (!isPlainLeftClick(event)) return
                  event.preventDefault()
                  setTab('listen')
                }}
                aria-label="Open playlist"
              >
                ☰
              </a>
            ) : null}
            <button
              type="button"
              className="articles-playlist-float-btn"
              onClick={stopPlaylist}
              aria-label="Stop playlist"
            >
              ×
            </button>
          </div>
          <ListenMiniPlayer
            playing={isPlaying}
            currentTime={currentTime}
            duration={duration}
            seekMax={duration}
            speed={speed}
            status={
              playlistError ? (
                <div className="listen-mini-status listen-mini-error" role="status">{playlistError}</div>
              ) : buffering ? (
                <div className="listen-mini-status" role="status">Buffering…</div>
              ) : null
            }
            onToggle={() => {
              const audio = audioRef.current
              if (!audio) return
              if (audio.paused) void audio.play().catch(() => {})
              else audio.pause()
            }}
            onSeek={(seconds) => {
              const audio = audioRef.current
              if (audio) audio.currentTime = seconds
              setCurrentTime(seconds)
              if (playingIdRef.current) {
                savePlaylistPosition(playingIdRef.current, seconds)
              }
            }}
            onSkip={(delta) => {
              const audio = audioRef.current
              if (audio) {
                audio.currentTime = Math.max(0, audio.currentTime + delta)
                setCurrentTime(audio.currentTime)
                if (playingIdRef.current) {
                  savePlaylistPosition(playingIdRef.current, audio.currentTime)
                }
              }
            }}
            onSpeed={(value) => {
              setSpeed(value)
              localStorage.setItem('article-tts-speed', String(value))
              if (audioRef.current) audioRef.current.playbackRate = value
            }}
            onPrevious={previousArticle}
            onNext={nextArticle}
            canPrevious={canGoPrevious(currentIndex, currentTime)}
            canNext={canGoNext(queue, currentIndex)}
          />
        </div>
      ) : null}
    </div>
  )
}

export default Articles
