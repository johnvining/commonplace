import { useCallback, useEffect, useRef, useState } from 'react'
import * as db from './Database'
import type { ArticleTts, ArticleTtsWord } from './Database'

// Listen to a saved article: server-rendered TTS audio (ElevenLabs,
// cached on the server; mock placeholder tones until a key is set —
// labelled as such). Replaces the speechSynthesis v0. The player
// highlights the current word in the article body and a click on a
// word seeks there; highlight-note marks keep their own click
// behaviour, and text selection is untouched.

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2]
const POLL_MS = 1500
const POSITION_SAVE_MS = 10000

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`
}

// --- DOM word mapping -------------------------------------------------
// Alignment words index the normalized spoken text (title first,
// numbers expanded), not the rendered body. Map each word to a span
// of the body's concatenated text by sequential token matching,
// anchored on the first run of three consecutive matches so the
// spoken title does not latch onto early body words. Words with no
// match (expanded numbers, dates) stay unmapped and simply do not
// highlight.

interface DomToken {
  norm: string
  start: number
  end: number
}

const normToken = (token: string) =>
  token.toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '')

function bodyText(root: HTMLElement): string {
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
  while ((node = walker.nextNode())) full += (node as Text).data
  return full
}

function mapWordsToBody(
  root: HTMLElement,
  words: ArticleTtsWord[],
): Array<{ start: number; end: number } | null> {
  const full = bodyText(root)
  const tokens: DomToken[] = []
  const tokenRe = /\S+/g
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(full))) {
    const norm = normToken(match[0])
    if (norm) tokens.push({ norm, start: match.index, end: match.index + match[0].length })
  }
  const spoken = words.map(w => normToken(w.w))
  const mapping: Array<{ start: number; end: number } | null> = words.map(() => null)

  // Anchor: first i (spoken) / j (body) with three consecutive matches.
  let anchorI = -1
  let anchorJ = -1
  outer: for (let i = 0; i + 2 < spoken.length; i++) {
    if (!spoken[i]) continue
    for (let j = 0; j + 2 < tokens.length; j++) {
      if (
        tokens[j].norm === spoken[i] &&
        tokens[j + 1].norm === spoken[i + 1] &&
        tokens[j + 2].norm === spoken[i + 2]
      ) {
        anchorI = i
        anchorJ = j
        break outer
      }
    }
  }
  if (anchorI < 0) return mapping

  let j = anchorJ
  for (let i = anchorI; i < spoken.length; i++) {
    if (!spoken[i]) continue
    // Look ahead a few body tokens: punctuation-only or image-caption
    // tokens in the body have no spoken counterpart, and vice versa.
    for (let look = 0; look <= 5 && j + look < tokens.length; look++) {
      if (tokens[j + look].norm === spoken[i]) {
        mapping[i] = { start: tokens[j + look].start, end: tokens[j + look].end }
        j = j + look + 1
        break
      }
    }
  }
  return mapping
}

function unwrapCurrent(root: HTMLElement) {
  root.querySelectorAll('mark.tts-current').forEach(mark => {
    const parent = mark.parentNode
    if (!parent) return
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark)
    parent.removeChild(mark)
    parent.normalize()
  })
}

// Wrap [start, end) of the concatenated body text in mark.tts-current.
function wrapCurrent(root: HTMLElement, start: number, end: number) {
  unwrapCurrent(root)
  const segments: Array<{ node: Text; start: number; end: number }> = []
  let full = 0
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
    segments.push({ node: text, start: full, end: full + text.length })
    full += text.length
  }
  const overlapping = segments.filter(s => s.end > start && s.start < end)
  for (const segment of [...overlapping].reverse()) {
    const localStart = Math.max(0, start - segment.start)
    const localEnd = Math.min(segment.node.length, end - segment.start)
    if (localEnd <= localStart) continue
    let middle = segment.node
    if (localEnd < middle.length) middle.splitText(localEnd)
    if (localStart > 0) middle = middle.splitText(localStart)
    const mark = document.createElement('mark')
    mark.className = 'tts-current'
    middle.parentNode?.insertBefore(mark, middle)
    mark.appendChild(middle)
  }
  return root.querySelector('mark.tts-current')
}

// Concatenated-text offset of a click, or null.
function clickOffset(root: HTMLElement, event: MouseEvent): number | null {
  const doc = document as any
  let node: Node | null = null
  let offset = 0
  if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(event.clientX, event.clientY)
    if (!range) return null
    node = range.startContainer
    offset = range.startOffset
  } else if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(event.clientX, event.clientY)
    if (!position) return null
    node = position.offsetNode
    offset = position.offset
  }
  if (!node || node.nodeType !== Node.TEXT_NODE || !root.contains(node)) return null
  let full = 0
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let current: Node | null
  while ((current = walker.nextNode())) {
    if (current === node) return full + offset
    full += (current as Text).length
  }
  return null
}

// --- Player ------------------------------------------------------------

export default function ArticleListen({
  articleId,
  bodyRef,
}: {
  articleId: string
  bodyRef: React.RefObject<HTMLDivElement | null>
}) {
  const [tts, setTts] = useState<ArticleTts | null>(null)
  const [starting, setStarting] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [speed, setSpeed] = useState(() => {
    const saved = Number(localStorage.getItem('article-tts-speed'))
    return SPEEDS.includes(saved) ? saved : 1
  })
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const wordsRef = useRef<ArticleTtsWord[]>([])
  const mappingRef = useRef<Array<{ start: number; end: number } | null>>([])
  const currentWordRef = useRef(-1)
  const resumedRef = useRef(false)
  const lastSavedRef = useRef(0)
  const pollRef = useRef<number | null>(null)
  const wantPlayRef = useRef(false)

  const ready = tts?.status === 'ready'
  const rendering = tts?.status === 'queued' || tts?.status === 'rendering' || starting

  const savePosition = useCallback(
    (seconds: number) => {
      lastSavedRef.current = Date.now()
      db.putArticleTtsPosition(articleId, seconds).catch(() => {})
    },
    [articleId],
  )

  // Initial status (no render started): if audio is already cached,
  // the player is ready to resume where listening left off.
  useEffect(() => {
    let cancelled = false
    db.getArticleTts(articleId)
      .then(status => {
        if (!cancelled) setTts(status)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [articleId])

  // Load alignment + build the DOM mapping once audio is ready.
  useEffect(() => {
    if (!ready) return
    let cancelled = false
    db.getArticleTtsAlignment(articleId)
      .then(alignment => {
        if (cancelled) return
        wordsRef.current = alignment.words
        if (bodyRef.current) {
          mappingRef.current = mapWordsToBody(bodyRef.current, alignment.words)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [ready, articleId, bodyRef])

  const pollUntilDone = useCallback(() => {
    if (pollRef.current != null) window.clearInterval(pollRef.current)
    pollRef.current = window.setInterval(() => {
      db.getArticleTts(articleId)
        .then(status => {
          setTts(status)
          if (status.status === 'ready' || status.status === 'failed') {
            if (pollRef.current != null) window.clearInterval(pollRef.current)
            pollRef.current = null
            if (status.status === 'ready' && wantPlayRef.current) {
              wantPlayRef.current = false
              // Audio element mounts with the ready state; play on
              // the next tick once its src is set.
              window.setTimeout(() => audioRef.current?.play().catch(() => {}), 50)
            }
          }
        })
        .catch(() => {})
    }, POLL_MS)
  }, [articleId])

  useEffect(
    () => () => {
      if (pollRef.current != null) window.clearInterval(pollRef.current)
      const audio = audioRef.current
      if (audio && audio.currentTime > 0) {
        db.putArticleTtsPosition(articleId, audio.currentTime).catch(() => {})
      }
      if (bodyRef.current) unwrapCurrent(bodyRef.current)
    },
    [articleId, bodyRef],
  )

  const startListening = async () => {
    if (ready) {
      const audio = audioRef.current
      if (!audio) return
      if (audio.paused) audio.play().catch(() => {})
      else audio.pause()
      return
    }
    if (rendering) return
    setStarting(true)
    wantPlayRef.current = true
    try {
      const status = await db.startArticleTts(articleId)
      setTts(status)
      if (status.status === 'ready') {
        window.setTimeout(() => audioRef.current?.play().catch(() => {}), 50)
      } else if (status.status !== 'failed') {
        pollUntilDone()
      }
    } catch {
      // Toasted by the Database interceptor.
    } finally {
      setStarting(false)
    }
  }

  const highlightAt = useCallback(
    (time: number) => {
      const words = wordsRef.current
      const root = bodyRef.current
      if (!words.length || !root) return
      // Binary search: last word that has started.
      let lo = 0
      let hi = words.length - 1
      let index = -1
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (words[mid].start <= time) {
          index = mid
          lo = mid + 1
        } else {
          hi = mid - 1
        }
      }
      if (index === currentWordRef.current) return
      currentWordRef.current = index
      const span = index >= 0 ? mappingRef.current[index] : null
      if (!span) {
        unwrapCurrent(root)
        return
      }
      const mark = wrapCurrent(root, span.start, span.end)
      if (mark) {
        const rect = mark.getBoundingClientRect()
        if (rect.top < 80 || rect.bottom > window.innerHeight - 80) {
          mark.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }
      }
    },
    [bodyRef],
  )

  // Click a word to seek (only once audio exists; selection and
  // highlight-note clicks keep their existing behaviour).
  useEffect(() => {
    const root = bodyRef.current
    if (!root || !ready) return
    const onClick = (event: MouseEvent) => {
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed) return
      if ((event.target as Element).closest?.('mark[data-note-id]')) return
      const offset = clickOffset(root, event)
      if (offset == null) return
      const mapping = mappingRef.current
      let best = -1
      let bestDistance = Infinity
      for (let i = 0; i < mapping.length; i++) {
        const span = mapping[i]
        if (!span) continue
        if (offset >= span.start && offset <= span.end) {
          best = i
          break
        }
        const distance = Math.min(Math.abs(offset - span.start), Math.abs(offset - span.end))
        if (distance < bestDistance) {
          bestDistance = distance
          best = i
        }
      }
      if (best < 0 || bestDistance > 40) return
      const audio = audioRef.current
      if (!audio) return
      audio.currentTime = wordsRef.current[best].start
      audio.play().catch(() => {})
    }
    root.addEventListener('click', onClick)
    return () => root.removeEventListener('click', onClick)
  }, [ready, bodyRef])

  const seekBy = (delta: number) => {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = Math.min(
      Math.max(0, audio.currentTime + delta),
      Number.isFinite(audio.duration) ? audio.duration : audio.currentTime + delta,
    )
  }

  return (
    <>
      <button className="button compact" onClick={startListening} disabled={rendering}>
        {rendering
          ? 'Preparing audio…'
          : ready
            ? playing
              ? 'Pause'
              : tts && tts.positionSeconds > 5 && currentTime === 0
                ? 'Resume listening'
                : 'Listen'
            : tts?.status === 'failed'
              ? 'Retry listen'
              : 'Listen'}
      </button>
      {tts?.status === 'failed' && tts.error ? (
        <span className="article-tts-error" role="status">
          {tts.error}
        </span>
      ) : null}
      {ready ? (
        <div className="article-tts-player" role="region" aria-label="Listen">
          <audio
            ref={audioRef}
            src={db.articleTtsAudioUrl(articleId)}
            preload="metadata"
            onLoadedMetadata={event => {
              const audio = event.currentTarget
              audio.playbackRate = speed
              setDuration(audio.duration || tts.durationSeconds || 0)
              if (
                !resumedRef.current &&
                tts.positionSeconds > 5 &&
                audio.duration &&
                tts.positionSeconds < audio.duration - 5
              ) {
                audio.currentTime = tts.positionSeconds
                setCurrentTime(tts.positionSeconds)
              }
              resumedRef.current = true
            }}
            onPlay={() => setPlaying(true)}
            onPause={event => {
              setPlaying(false)
              savePosition(event.currentTarget.currentTime)
            }}
            onEnded={() => {
              setPlaying(false)
              savePosition(0)
            }}
            onTimeUpdate={event => {
              const time = event.currentTarget.currentTime
              setCurrentTime(time)
              highlightAt(time)
              if (Date.now() - lastSavedRef.current > POSITION_SAVE_MS) {
                savePosition(time)
              }
            }}
          />
          <button
            className="button compact"
            onClick={() => {
              const audio = audioRef.current
              if (!audio) return
              if (audio.paused) audio.play().catch(() => {})
              else audio.pause()
            }}
          >
            {playing ? 'Pause' : 'Play'}
          </button>
          <button className="button compact" onClick={() => seekBy(-15)} aria-label="Back 15 seconds">
            −15s
          </button>
          <button className="button compact" onClick={() => seekBy(15)} aria-label="Forward 15 seconds">
            +15s
          </button>
          <span className="article-tts-time">
            {formatTime(currentTime)} / {formatTime(duration || tts.durationSeconds || 0)}
          </span>
          <input
            type="range"
            className="article-tts-seek"
            aria-label="Seek"
            min={0}
            max={duration || tts.durationSeconds || 0}
            step={0.1}
            value={currentTime}
            onChange={event => {
              const audio = audioRef.current
              if (!audio) return
              audio.currentTime = Number(event.target.value)
              setCurrentTime(audio.currentTime)
              highlightAt(audio.currentTime)
            }}
          />
          <select
            className="article-tts-speed"
            aria-label="Playback speed"
            value={speed}
            onChange={event => {
              const value = Number(event.target.value)
              setSpeed(value)
              localStorage.setItem('article-tts-speed', String(value))
              if (audioRef.current) audioRef.current.playbackRate = value
            }}
          >
            {SPEEDS.map(value => (
              <option key={value} value={value}>
                {value}×
              </option>
            ))}
          </select>
          {tts.mock ? (
            <span className="article-tts-mock">Mock audio — no API key on server</span>
          ) : tts.estCostUsd != null ? (
            <span className="article-tts-cost">
              {tts.modelId} · ${tts.estCostUsd.toFixed(2)}
            </span>
          ) : null}
        </div>
      ) : rendering ? (
        <span className="article-tts-status" role="status">
          Rendering audio{tts?.mode === 'mock' ? ' (mock)' : ''}…
        </span>
      ) : null}
    </>
  )
}
