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
import { articleAudioView, audioIsPreparing } from './articleAudioStatus'
import {
  nextPlaylistIndex,
  playlistItems,
  playlistStartSeconds,
  playlistTotalSeconds,
} from './articlePlaylist'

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
  const [tab, setTab] = useState<Tab>('unread')
  const [articles, setArticles] = useState<Article[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [url, setUrl] = useState('')
  const [saving, setSaving] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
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
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const rowRefs = useRef(new Map<string, HTMLLIElement>())
  const lastPositionSaveRef = useRef(0)

  props.setPageTitle('Read later')

  const load = useCallback(async (which: Tab) => {
    setLoading(true)
    setLoadError('')
    try {
      const response =
        which === 'listen'
          ? await db.getArticles('unread', 'ready')
          : await db.getArticles(which)
      setArticles(db.articlesFromResponse(response.data))
    } catch (error: any) {
      setLoadError(error?.response?.data?.message || 'Could not load the queue.')
    } finally {
      setLoading(false)
    }
  }, [])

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
      db.putArticleTtsPosition(id, seconds).catch(() => {})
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

  const playPlaylistArticle = useCallback(
    (article: Article) => {
      const audio = audioRef.current
      if (!audio) return
      if (playingId === article._id && audio.src) {
        if (audio.paused) void audio.play().catch(() => {})
        else audio.pause()
        return
      }
      if (playingId && playingId !== article._id && !audio.paused) {
        savePlaylistPosition(playingId, audio.currentTime)
      }
      audio.src = db.articleTtsAudioUrl(article._id)
      const start = playlistStartSeconds(article)
      const seek = () => {
        if (start > 0) audio.currentTime = start
        audio.removeEventListener('loadedmetadata', seek)
      }
      audio.addEventListener('loadedmetadata', seek)
      setPlayingId(article._id)
      void audio.play().catch(() => {})
      rowRefs.current
        .get(article._id)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    },
    [playingId, savePlaylistPosition],
  )

  const onPlaylistEnded = useCallback(() => {
    const items = playlistItems(articles)
    const finished = items.find(a => a._id === playingId)
    if (finished?.tts?.durationSeconds) {
      savePlaylistPosition(finished._id, finished.tts.durationSeconds)
    }
    const nextIndex = nextPlaylistIndex(items, playingId)
    if (nextIndex === -1) {
      setIsPlaying(false)
      return
    }
    playPlaylistArticle(items[nextIndex])
  }, [articles, playingId, playPlaylistArticle, savePlaylistPosition])

  // Leaving the Listen tab stops the playlist.
  useEffect(() => {
    if (tab !== 'listen') {
      audioRef.current?.pause()
      setIsPlaying(false)
    }
  }, [tab])

  useEffect(() => {
    if (playingId && !articles.some(a => a._id === playingId)) {
      audioRef.current?.pause()
      setPlayingId(null)
      setIsPlaying(false)
    }
  }, [articles, playingId])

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
            message: article?.existed ? 'Already in your queue.' : 'Saved to read later.',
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

  return (
    <div className="articles">
      <h1 className="articles-title">Read later</h1>

      <div className="articles-tabs" role="tablist" aria-label="Queue">
        {TABS.map(({ key, label }) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={'articles-tab' + (tab === key ? ' selected' : '')}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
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
        <p className="articles-empty">
          {tab === 'archived'
            ? 'Nothing archived yet.'
            : tab === 'listen'
              ? 'No unread articles with audio prepared yet. Prepare audio from the Unread tab.'
              : 'Nothing to read. Save a URL above.'}
        </p>
      ) : (
        <>
          {tab === 'listen' ? (
            <div className="articles-playlist-bar">
              <button
                type="button"
                className="button compact"
                onClick={() => {
                  const items = playlistItems(articles)
                  const current =
                    items.find(a => a._id === playingId) ?? items[0]
                  if (current) playPlaylistArticle(current)
                }}
              >
                {isPlaying ? 'Pause' : playingId ? 'Resume' : 'Play all'}
              </button>
              <span className="articles-playlist-meta">
                {playlistItems(articles).length} article
                {playlistItems(articles).length === 1 ? '' : 's'} with audio
                {playlistTotalSeconds(playlistItems(articles)) > 0
                  ? ` · ${Math.max(1, Math.round(playlistTotalSeconds(playlistItems(articles)) / 60))} min total`
                  : ''}
                {playingId
                  ? ` · now playing: ${
                      articles.find(a => a._id === playingId)?.title ?? ''
                    }`
                  : ''}
              </span>
              <audio
                ref={audioRef}
                preload="none"
                onPlay={() => setIsPlaying(true)}
                onPause={() => {
                  setIsPlaying(false)
                  const audio = audioRef.current
                  if (playingId && audio && audio.currentTime > 0) {
                    savePlaylistPosition(playingId, audio.currentTime)
                  }
                }}
                onEnded={onPlaylistEnded}
                onTimeUpdate={() => {
                  const audio = audioRef.current
                  if (!playingId || !audio) return
                  const now = Date.now()
                  if (now - lastPositionSaveRef.current > 10000) {
                    lastPositionSaveRef.current = now
                    savePlaylistPosition(playingId, audio.currentTime)
                  }
                }}
              />
            </div>
          ) : null}
          <ul className="articles-list">
          {articles.map(article => {
            const progress = Math.min(1, Math.max(0, article.progress || 0))
            const failed = article.fetchStatus === 'failed'
            return (
              <li
                key={article._id}
                ref={el => {
                  if (el) rowRefs.current.set(article._id, el)
                  else rowRefs.current.delete(article._id)
                }}
                className={
                  'articles-row' +
                  (tab === 'listen' && playingId === article._id
                    ? ' now-playing'
                    : '')
                }
              >
                <div className="articles-row-main">
                  <Link to={`/article/${article._id}`} className="articles-row-title">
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
                      <Link to={`/article/${article._id}`}>Open to paste the text</Link> or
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
                  {tab === 'listen' ? (
                    <button
                      type="button"
                      className="button compact"
                      onClick={() => playPlaylistArticle(article)}
                    >
                      {playingId === article._id && isPlaying
                        ? 'Pause'
                        : 'Play'}
                    </button>
                  ) : null}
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
    </div>
  )
}

export default Articles
