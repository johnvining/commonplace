import { useCallback, useEffect, useRef, useState } from 'react'
import * as db from './Database'
import type { ArticleTts, ArticleTtsWord } from './Database'
import ListenMiniPlayer, { LISTEN_SPEEDS, listenClock } from './ListenMiniPlayer'
import { showToast } from './Toast'

// Listen to a saved article: server-rendered TTS audio (ElevenLabs,
// cached on the server; mock placeholder tones until a key is set —
// labelled as such). Progressive: chunks play as they render, small
// first chunk, so listening starts seconds after Listen. The player
// highlights the current word in the article body and a click on a
// word seeks there; highlight-note marks keep their own click
// behaviour, and text selection is untouched.

const SPEEDS = LISTEN_SPEEDS
const POLL_MS = 1500
const POSITION_SAVE_MS = 10000

// --- DOM word mapping -------------------------------------------------
// Alignment words index the normalized spoken text (title first,
// numbers expanded), not the rendered body. Map each word to a span
// of the body's concatenated text by sequential matching over word
// PIECES: maximal [a-z0-9'] runs after folding curly quotes to
// straight ones. Pieces are what make the walk survive real
// articles (#467 video): the body keeps curly apostrophes,
// hyphenated compounds, "U.S.", and Chinese parentheticals, while
// the alignment splits and expands differently ("open source" for
// "open-source", "U S" for "U.S.", straight quotes). Whole-token
// equality misses on every one of those, one curly quote desynced
// the old walk for good, and its forward-only recovery then
// painted stray common words far down the page.
//
// Locking needs a verified run, not a first triple: the spoken
// title's key phrase usually reappears in the body, so a bare
// triple can latch the title mid-article and displace everything
// after it. The first lock therefore takes the earliest spoken
// piece with a verified run of five or more, every re-lock requires
// six consecutive matching pieces, and re-lock takes the NEAREST
// qualifying spot — the true continuation sits just past the gap,
// while a later repeated phrase is the trap. Six also keeps
// spoken image descriptions (manual Listen, server
// utils/ttsImages.ts) from jumping the highlight: their words
// stay unmapped and the walk re-locks when real body text resumes.
// Native mirrors this in CommonplaceKit `mapTtsWordsToBody`;
// keep them in step.

interface DomToken {
  norm: string
  start: number
  end: number
}

// Fold curly apostrophes to straight ones, lowercase, and strip
// edge punctuation. Interior splitting into pieces happens in
// mapSpokenToTokens.
const normToken = (token: string) =>
  token
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '')

// Split a normalized token into its [a-z0-9'] pieces.
const piecesOf = (norm: string): string[] =>
  norm.split(/[^a-z0-9']+/).filter(p => p && /[^']/.test(p))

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
  return mapSpokenToTokens(spoken, tokens, words.map(w => w.imageDescription === true))
}

// Mark this moment (#608, native #482): the words spoken
// within +/-12s of the play position, and the body span they
// cover. Mirrors CommonplaceKit listenMarkWordRange /
// listenMarkBodyRange; keep them in step.
export function markWordRange(
  words: Array<{ start: number; end: number }>,
  at: number,
  window = 12,
): { first: number; last: number } | null {
  const lo = at - window
  const hi = at + window
  let first: number | null = null
  let last: number | null = null
  words.forEach((word, i) => {
    if (word.end >= lo && word.start <= hi) {
      if (first === null) first = i
      last = i
    }
  })
  return first === null || last === null ? null : { first, last }
}

export function markBodyRange(
  mapping: Array<{ start: number; end: number } | null>,
  range: { first: number; last: number },
): { start: number; end: number } | null {
  let start: number | null = null
  let end: number | null = null
  for (let i = range.first; i <= range.last && i < mapping.length; i++) {
    const mapped = mapping[i]
    if (!mapped) continue
    if (start === null) start = mapped.start
    end = mapped.end
  }
  return start === null || end === null || end <= start ? null : { start, end }
}

// Pure core of the mapping (exported for tests): normalized
// spoken words against normalized body tokens with offsets.
// Matching runs over pieces; a piece carries its whole token's
// span, so a mapped word paints its printed token whole.
export function mapSpokenToTokens(
  spoken: string[],
  tokens: DomToken[],
  flagged?: boolean[],
): Array<{ start: number; end: number } | null> {
  const mapping: Array<{ start: number; end: number } | null> = spoken.map(() => null)

  const bodyPieces: Array<{ norm: string; start: number; end: number }> = []
  for (const token of tokens) {
    for (const piece of piecesOf(token.norm)) {
      bodyPieces.push({ norm: piece, start: token.start, end: token.end })
    }
  }
  const spokenPieces: Array<{ word: number; norm: string }> = []
  const firstPieceOfWord: number[] = []
  spoken.forEach((word, index) => {
    firstPieceOfWord.push(spokenPieces.length)
    // Image-description words (v2 flag, #600) never enter the
    // piece stream: they cannot be painted, and they cannot
    // anchor the first lock or a re-lock. Native does the same
    // in mapTtsWordsToBody.
    if (flagged?.[index]) return
    for (const piece of piecesOf(word)) spokenPieces.push({ word: index, norm: piece })
  })
  firstPieceOfWord.push(spokenPieces.length)
  if (!spokenPieces.length || !bodyPieces.length) return mapping

  const forwardRun = (s: number, b: number) => {
    let run = 0
    while (
      run < 24 &&
      s + run < spokenPieces.length &&
      b + run < bodyPieces.length &&
      bodyPieces[b + run].norm === spokenPieces[s + run].norm
    ) {
      run++
    }
    return run
  }

  // Nearest body piece at or after `fromB` (within `limit`)
  // where the spoken pieces at `s` run at least `minRun` long.
  const findLock = (s: number, fromB: number, limit: number, minRun: number): number => {
    const needed = Math.min(minRun, spokenPieces.length - s)
    if (needed <= 0) return -1
    const end = Math.min(bodyPieces.length, fromB + limit)
    for (let b = fromB; b < end; b++) {
      if (bodyPieces[b].norm === spokenPieces[s].norm && forwardRun(s, b) >= needed) {
        return b
      }
    }
    return -1
  }

  // First lock: the earliest spoken piece (in the opening
  // stretch) that has a run of five or more somewhere in the
  // body, taking that piece's strongest candidate. Five is
  // above the coincidental-triple traps (a repeated heading
  // diverges at three, a title phrase reappears for three)
  // yet short enough for a brief opening paragraph before an
  // image description. A three-run fallback covers tiny or
  // expansion-heavy texts.
  let anchorS = -1
  let anchorB = -1
  for (const minRun of [5, 3]) {
    if (anchorS >= 0) break
    for (let s = 0; s < Math.min(spokenPieces.length, 80) && anchorS < 0; s++) {
      let bestB = -1
      let bestScore = -Infinity
      for (let b = 0; b < bodyPieces.length; b++) {
        if (bodyPieces[b].norm !== spokenPieces[s].norm) continue
        const run = forwardRun(s, b)
        if (run < minRun) continue
        const score = run * 4 - b
        if (score > bestScore) {
          bestScore = score
          bestB = b
        }
      }
      if (bestB >= 0) {
        anchorS = s
        anchorB = bestB
      }
    }
  }
  if (anchorS < 0) return mapping

  let b = anchorB
  let misses = 0
  let s = anchorS
  while (s < spokenPieces.length) {
    const wordIndex = spokenPieces[s].word
    const wordEnd = firstPieceOfWord[wordIndex + 1]
    let wordMatched = false
    while (s < wordEnd) {
      // Look ahead a few body pieces: caption or alt-text pieces
      // in the body have no spoken counterpart, and vice versa.
      for (let look = 0; look <= 5 && b + look < bodyPieces.length; look++) {
        if (bodyPieces[b + look].norm === spokenPieces[s].norm) {
          const piece = bodyPieces[b + look]
          const existing = mapping[wordIndex]
          mapping[wordIndex] = existing
            ? {
                start: Math.min(existing.start, piece.start),
                end: Math.max(existing.end, piece.end),
              }
            : { start: piece.start, end: piece.end }
          b = b + look + 1
          wordMatched = true
          break
        }
      }
      s++
    }
    if (wordMatched) {
      misses = 0
      continue
    }
    misses++
    if (misses >= 4 && s < spokenPieces.length) {
      // Lost sync (unspoken block, description, expansion
      // cluster): re-lock at the nearest verified phrase.
      const found = findLock(s, b, 400, 6)
      if (found >= 0) {
        b = found
        misses = 0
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
// Progressive playback: audio arrives in chunks (small first chunk),
// each playable as soon as it renders. Two <audio> elements alternate
// so the next chunk is preloaded and transitions have no gap; global
// time is chunk.startSeconds + element time. Legacy ready renders
// (no chunkList) play as a single full-audio "chunk". While playing
// or paused mid-article the player bar is fixed to the bottom of the
// viewport, so pause stays reachable as highlight auto-scroll moves
// down the article (the header controls scroll off-screen).

interface PlayableChunk {
  index: number // -1 = legacy full audio
  startSeconds: number
  durationSeconds: number
  url: string
}

export default function ArticleListen({
  articleId,
  bodyRef,
  onPlayingChange,
}: {
  articleId: string
  bodyRef: React.RefObject<HTMLDivElement | null>
  // Lets the reader tell highlight auto-scroll apart from manual
  // reading scroll, so listening never reports as reading.
  onPlayingChange?: (playing: boolean) => void
}) {
  const [tts, setTts] = useState<ArticleTts | null>(null)
  const [starting, setStarting] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [speed, setSpeed] = useState(() => {
    const saved = Number(localStorage.getItem('article-tts-speed'))
    return SPEEDS.includes(saved) ? saved : 1
  })
  const audioRefs = useRef<Array<HTMLAudioElement | null>>([null, null])
  const activeSlotRef = useRef(0)
  const slotChunkRef = useRef<Array<number | null>>([null, null])
  const currentChunkRef = useRef<number | null>(null)
  const ttsRef = useRef<ArticleTts | null>(null)
  const wordsRef = useRef<ArticleTtsWord[]>([])
  const mappingRef = useRef<Array<{ start: number; end: number } | null>>([])
  const currentWordRef = useRef(-1)
  const alignmentForRef = useRef(-1)
  const lastSavedRef = useRef(0)
  // Stamp of the last listening activity this player reported (or
  // adopted on load). A canonical position stamped newer than this
  // — reading ahead here or on another device — is where play
  // picks up.
  const lastListenStampRef = useRef(0)
  const pollRef = useRef<number | null>(null)
  const wantPlayAtRef = useRef<number | null>(null)
  const playingRef = useRef(false)
  const speedRef = useRef(speed)
  speedRef.current = speed

  const ready = tts?.status === 'ready'
  const rendering =
    tts?.status === 'queued' || tts?.status === 'rendering' || starting
  const chunks: PlayableChunk[] = (tts?.chunkList ?? []).map(c => ({
    index: c.index,
    startSeconds: c.startSeconds,
    durationSeconds: c.durationSeconds,
    url: db.articleTtsChunkAudioUrl(articleId, c.index),
  }))
  if (!chunks.length && ready) {
    chunks.push({
      index: -1,
      startSeconds: 0,
      durationSeconds: tts?.durationSeconds ?? 0,
      url: db.articleTtsAudioUrl(articleId),
    })
  }
  const chunksRef = useRef<PlayableChunk[]>([])
  chunksRef.current = chunks
  const playable = chunks.length > 0
  const renderedSeconds = chunks.length
    ? chunks[chunks.length - 1].startSeconds +
      chunks[chunks.length - 1].durationSeconds
    : 0
  const totalSeconds =
    tts?.durationSeconds ?? tts?.estDurationSeconds ?? renderedSeconds
  const barActive = playing || waiting || currentTime > 0

  // Listening reports go to the unified position: the server
  // resolves seconds to the canonical body offset and derives the
  // reading progress, so opening the article lands where listening
  // stopped.
  const savePosition = useCallback(
    (seconds: number) => {
      const updatedAt = Date.now()
      lastSavedRef.current = updatedAt
      lastListenStampRef.current = updatedAt
      db.putArticlePosition(articleId, {
        source: 'listen',
        updatedAt,
        positionSeconds: seconds,
      }).catch(() => {})
    },
    [articleId],
  )

  const fetchAlignment = useCallback(
    (chunksReady: number) => {
      if (alignmentForRef.current === chunksReady) return
      alignmentForRef.current = chunksReady
      db.getArticleTtsAlignment(articleId)
        .then(alignment => {
          wordsRef.current = alignment.words
          if (bodyRef.current) {
            mappingRef.current = mapWordsToBody(bodyRef.current, alignment.words)
          }
          currentWordRef.current = -1
        })
        .catch(() => {
          alignmentForRef.current = -1
        })
    },
    [articleId, bodyRef],
  )

  const loadIntoSlot = useCallback(
    (slot: number, chunk: PlayableChunk, offset: number) => {
      const audio = audioRefs.current[slot]
      if (!audio) return
      if (slotChunkRef.current[slot] !== chunk.index) {
        slotChunkRef.current[slot] = chunk.index
        audio.src = chunk.url
        audio.load()
      }
      audio.playbackRate = speedRef.current
      const seek = () => {
        try {
          audio.currentTime = Math.max(0, offset)
        } catch {
          // Metadata not ready; the loadedmetadata handler retries
          // via pendingSeekRef.
        }
      }
      if (audio.readyState >= 1) seek()
      else {
        audio.addEventListener('loadedmetadata', seek, { once: true })
      }
    },
    [],
  )

  const preloadNext = useCallback(() => {
    const list = chunksRef.current
    const current = currentChunkRef.current
    if (current == null) return
    const position = list.findIndex(c => c.index === current)
    const next = position >= 0 ? list[position + 1] : undefined
    if (!next) return
    const inactive = 1 - activeSlotRef.current
    if (slotChunkRef.current[inactive] !== next.index) {
      loadIntoSlot(inactive, next, 0)
    }
  }, [loadIntoSlot])

  const playAt = useCallback(
    (globalSeconds: number) => {
      const list = chunksRef.current
      if (!list.length) return
      const frontier =
        list[list.length - 1].startSeconds +
        list[list.length - 1].durationSeconds
      const target = Math.min(Math.max(0, globalSeconds), Math.max(0, frontier - 0.05))
      const chunk =
        list.find(
          c =>
            target >= c.startSeconds &&
            target < c.startSeconds + c.durationSeconds,
        ) ?? list[list.length - 1]
      const slot = activeSlotRef.current
      const audio = audioRefs.current[slot]
      if (!audio) return
      // Pause the other element if it was the one playing.
      audioRefs.current[1 - slot]?.pause()
      currentChunkRef.current = chunk.index
      loadIntoSlot(slot, chunk, target - chunk.startSeconds)
      audio.playbackRate = speedRef.current
      audio.play().catch(() => {})
      setCurrentTime(target)
      setWaiting(false)
      preloadNext()
    },
    [loadIntoSlot, preloadNext],
  )

  const applyStatus = useCallback(
    (status: ArticleTts) => {
      ttsRef.current = status
      setTts(status)
      const readyCount = status.chunkList?.length ?? 0
      if (readyCount > 0 || status.status === 'ready') {
        fetchAlignment(status.status === 'ready' ? Number.MAX_SAFE_INTEGER : readyCount)
      }
      // A queued play request (Listen pressed before chunk 1, or
      // playback caught up to the render frontier) starts as soon
      // as the frontier passes the wanted position.
      if (wantPlayAtRef.current != null) {
        const list = status.chunkList ?? []
        const frontier = list.length
          ? list[list.length - 1].startSeconds +
            list[list.length - 1].durationSeconds
          : status.status === 'ready'
            ? (status.durationSeconds ?? 0)
            : 0
        if (frontier > wantPlayAtRef.current) {
          const at = wantPlayAtRef.current
          wantPlayAtRef.current = null
          // chunksRef updates on render; play on the next tick.
          window.setTimeout(() => playAt(at), 50)
        } else if (status.status === 'failed') {
          wantPlayAtRef.current = null
          setWaiting(false)
        }
      }
    },
    [fetchAlignment, playAt],
  )

  const poll = useCallback(() => {
    if (pollRef.current != null) return
    pollRef.current = window.setInterval(() => {
      db.getArticleTts(articleId)
        .then(status => {
          applyStatus(status)
          if (status.status === 'ready' || status.status === 'failed') {
            if (pollRef.current != null) window.clearInterval(pollRef.current)
            pollRef.current = null
          }
        })
        .catch(() => {})
    }, POLL_MS)
  }, [articleId, applyStatus])

  // Initial status (no render started): if audio is already cached
  // (fully or partially), the player can resume where listening
  // left off. A render already in flight keeps polling.
  useEffect(() => {
    let cancelled = false
    db.getArticleTts(articleId)
      .then(status => {
        if (cancelled) return
        applyStatus(status)
        if (status.positionSeconds > 0) {
          setCurrentTime(status.positionSeconds)
        }
        // The canonical position may be newer than the derived
        // seconds (reading ahead after the last listen save):
        // adopt its stamp and seconds so play picks up there.
        db.getArticlePosition(articleId)
          .then(position => {
            if (cancelled || !position) return
            lastListenStampRef.current = new Date(position.updatedAt).getTime()
            if (
              position.positionSeconds != null &&
              position.positionSeconds > 0
            ) {
              setCurrentTime(position.positionSeconds)
            }
          })
          .catch(() => {})
        if (status.status === 'queued' || status.status === 'rendering') {
          poll()
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId])

  useEffect(
    () => () => {
      if (pollRef.current != null) window.clearInterval(pollRef.current)
      const slot = activeSlotRef.current
      const audio = audioRefs.current[slot]
      const chunk = chunksRef.current.find(
        c => c.index === currentChunkRef.current,
      )
      if (audio && chunk && audio.currentTime > 0) {
        db.flushArticlePosition(articleId, {
          source: 'listen',
          updatedAt: Date.now(),
          positionSeconds: chunk.startSeconds + audio.currentTime,
        })
      }
      if (bodyRef.current) unwrapCurrent(bodyRef.current)
    },
    [articleId, bodyRef],
  )

  // Before starting playback, adopt a canonical position stamped
  // newer than this player's last listening activity (read ahead
  // in this tab or another device): play picks up where reading
  // stopped. Returns the seconds to start at, or null to keep the
  // current spot. Never yanks mid-playback — only called on play.
  const freshStartSeconds = async (): Promise<number | null> => {
    try {
      const position = await db.getArticlePosition(articleId)
      if (!position || position.positionSeconds == null) return null
      const stamp = new Date(position.updatedAt).getTime()
      if (stamp <= lastListenStampRef.current) return null
      lastListenStampRef.current = stamp
      const seconds = position.positionSeconds
      const duration = ttsRef.current?.durationSeconds ?? null
      if (duration && seconds >= duration - 5) return 0
      return seconds
    } catch {
      return null
    }
  }

  const startListening = async () => {
    if (playable) {
      togglePlayPause()
      return
    }
    if (rendering) {
      // Render already running (e.g. Prepare pressed on the list):
      // play as soon as the frontier passes the resume point.
      const fresh = await freshStartSeconds()
      const resume = fresh ?? tts?.positionSeconds ?? 0
      wantPlayAtRef.current = Math.min(
        resume,
        renderedSeconds > 0 ? renderedSeconds : resume,
      )
      if (renderedSeconds > wantPlayAtRef.current) {
        const at = wantPlayAtRef.current
        wantPlayAtRef.current = null
        playAt(at)
      } else {
        setWaiting(true)
        poll()
      }
      return
    }
    setStarting(true)
    const fresh = await freshStartSeconds()
    const resume = fresh ?? tts?.positionSeconds ?? 0
    const duration = tts?.durationSeconds ?? null
    wantPlayAtRef.current =
      resume > 5 && !(duration && resume >= duration - 5) ? resume : 0
    setWaiting(true)
    try {
      const status = await db.startArticleTts(articleId)
      applyStatus(status)
      if (status.status !== 'ready' && status.status !== 'failed') {
        poll()
      }
    } catch {
      setWaiting(false)
      wantPlayAtRef.current = null
      // Toasted by the Database interceptor.
    } finally {
      setStarting(false)
    }
  }

  const [marking, setMarking] = useState(false)
  // Mark this moment (#608, native #482): a highlight (becomes
  // a note) spanning the words spoken +/-12s around the play
  // position; never pauses playback.
  const markThisMoment = async () => {
    if (marking) return
    const at = currentTime
    const range = markWordRange(wordsRef.current, at)
    const bodyRange = range ? markBodyRange(mappingRef.current, range) : null
    if (!range || !bodyRange || !bodyRef.current) {
      showToast({ kind: 'error', message: 'No spoken words to mark yet.' })
      return
    }
    const full = bodyText(bodyRef.current)
    let { start, end } = bodyRange
    while (start < end && /\s/.test(full[start])) start++
    while (end > start && /\s/.test(full[end - 1])) end--
    if (end <= start) {
      showToast({ kind: 'error', message: 'No spoken words to mark yet.' })
      return
    }
    setMarking(true)
    try {
      const response = await db.createArticleHighlight(articleId, {
        text: full.slice(start, end),
        prefix: full.slice(Math.max(0, start - 32), start),
        suffix: full.slice(end, end + 32),
        take: `Marked at ${listenClock(at)} while listening`,
      })
      const { highlight, existed } = db.highlightFromResponse(response.data)
      if (!highlight || existed) {
        showToast({ kind: 'success', message: 'Already marked there.' })
      } else {
        showToast({ kind: 'success', message: `Marked ${listenClock(at)}.` })
      }
    } catch {
      showToast({ kind: 'error', message: 'Could not mark this moment. Try again.' })
    } finally {
      setMarking(false)
    }
  }

  const togglePlayPause = async () => {
    if (waiting) {
      // Cancel the auto-resume; stay at the frontier, paused.
      wantPlayAtRef.current = null
      setWaiting(false)
      return
    }
    const slot = activeSlotRef.current
    const audio = audioRefs.current[slot]
    if (playingRef.current) {
      audio?.pause()
      return
    }
    const fresh = await freshStartSeconds()
    if (fresh != null && Math.abs(fresh - currentTime) > 5) {
      playAt(fresh)
      return
    }
    if (audio && currentChunkRef.current != null && audio.src) {
      audio.playbackRate = speedRef.current
      audio.play().catch(() => {})
      setWaiting(false)
      return
    }
    playAt(currentTime > 0 ? currentTime : (tts?.positionSeconds ?? 0))
  }

  const highlightAt = useCallback(
    (time: number) => {
      const words = wordsRef.current
      const root = bodyRef.current
      if (!words.length || !root) return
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
        // Keep the current word clear of the fixed player bar.
        if (rect.top < 80 || rect.bottom > window.innerHeight - 140) {
          mark.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }
      }
    },
    [bodyRef],
  )

  // Click a word to seek within the rendered portion; selection and
  // highlight-mark clicks keep their existing behaviour (open the bar).
  useEffect(() => {
    const root = bodyRef.current
    if (!root || !playable) return
    const onClick = (event: MouseEvent) => {
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed) return
      if ((event.target as Element).closest?.('mark[data-highlight-id]')) return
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
      const start = wordsRef.current[best].start
      const list = chunksRef.current
      const frontier = list.length
        ? list[list.length - 1].startSeconds +
          list[list.length - 1].durationSeconds
        : 0
      if (start >= frontier) return // not rendered yet
      playAt(start)
    }
    root.addEventListener('click', onClick)
    return () => root.removeEventListener('click', onClick)
  }, [playable, bodyRef, playAt])

  const seekTo = (globalSeconds: number) => {
    const target = Math.min(Math.max(0, globalSeconds), renderedSeconds)
    setCurrentTime(target)
    highlightAt(target)
    if (!playable) return
    if (playingRef.current) {
      playAt(target)
      return
    }
    // Paused seek: load the chunk at the offset without playing.
    const list = chunksRef.current
    const chunk =
      list.find(
        c =>
          target >= c.startSeconds &&
          target < c.startSeconds + c.durationSeconds,
      ) ?? list[list.length - 1]
    if (!chunk) return
    currentChunkRef.current = chunk.index
    loadIntoSlot(
      activeSlotRef.current,
      chunk,
      Math.max(0, target - chunk.startSeconds),
    )
    savePosition(target)
  }

  const onEnded = (slot: number) => {
    if (slot !== activeSlotRef.current) return
    const list = chunksRef.current
    const position = list.findIndex(c => c.index === currentChunkRef.current)
    const next = position >= 0 ? list[position + 1] : undefined
    if (next) {
      // Swap to the preloaded element: no gap, speed preserved.
      const inactive = 1 - slot
      activeSlotRef.current = inactive
      currentChunkRef.current = next.index
      const audio = audioRefs.current[inactive]
      if (audio) {
        if (slotChunkRef.current[inactive] !== next.index) {
          loadIntoSlot(inactive, next, 0)
        }
        audio.playbackRate = speedRef.current
        audio.play().catch(() => {})
      }
      setCurrentTime(next.startSeconds)
      preloadNext()
      return
    }
    // End of the rendered frontier.
    const status = ttsRef.current?.status
    if (status === 'queued' || status === 'rendering') {
      // Caught up with the render: wait, then auto-resume.
      playingRef.current = false
      setPlaying(false)
      setWaiting(true)
      wantPlayAtRef.current = renderedSeconds
      savePosition(renderedSeconds)
      poll()
      return
    }
    playingRef.current = false
    setPlaying(false)
    if (status === 'ready') {
      setCurrentTime(0)
      currentChunkRef.current = null
      slotChunkRef.current = [null, null]
      // Finished: the canonical spot is the end (reading reopens
      // there, progress full). Play/playlist treat near-end as
      // start-over, so replay still begins at the top.
      savePosition(totalSeconds)
    }
  }

  const onTimeUpdate = (slot: number) => {
    if (slot !== activeSlotRef.current) return
    const audio = audioRefs.current[slot]
    const chunk = chunksRef.current.find(
      c => c.index === currentChunkRef.current,
    )
    if (!audio || !chunk) return
    const global = chunk.startSeconds + audio.currentTime
    setCurrentTime(global)
    highlightAt(global)
    if (chunk.durationSeconds - audio.currentTime < 30) preloadNext()
    if (Date.now() - lastSavedRef.current > POSITION_SAVE_MS) {
      savePosition(global)
    }
  }


  return (
    <>
      <button
        className="button compact article-listen-button"
        onClick={startListening}
        disabled={starting || (rendering && !playable && waiting)}
      >
        {playing ? (
          <svg
            className="article-listen-icon"
            viewBox="0 0 12 12"
            aria-hidden="true"
          >
            <rect x="2" y="1.5" width="3" height="9" fill="currentColor" />
            <rect x="7" y="1.5" width="3" height="9" fill="currentColor" />
          </svg>
        ) : playable || (!rendering && tts?.status !== 'failed') ? (
          <svg
            className="article-listen-icon"
            viewBox="0 0 12 12"
            aria-hidden="true"
          >
            <path d="M3 1.5 L10 6 L3 10.5 Z" fill="currentColor" />
          </svg>
        ) : null}
        {playable
          ? playing
            ? 'Pause'
            : currentTime > 0 ||
                (tts &&
                  tts.positionSeconds > 5 &&
                  !(tts.durationSeconds && tts.positionSeconds >= tts.durationSeconds - 5))
              ? 'Resume'
              : 'Listen'
          : rendering
            ? (tts?.mode === 'mock'
                ? 'Preparing mock audio…'
                : 'Preparing audio…') +
              (tts?.chunksTotal && tts.chunksTotal > 1
                ? ` ${tts.chunksReady ?? 0}/${tts.chunksTotal}`
                : '')
            : tts?.status === 'failed'
              ? 'Retry listen'
              : 'Listen'}
      </button>
      {tts?.status === 'failed' && tts.error && !playable ? (
        <span className="article-tts-error" role="status">
          {tts.error}
        </span>
      ) : null}
      {playable || waiting ? (
        <div
          className={
            'article-tts-player' +
            (barActive ? ' article-tts-player-sticky' : '')
          }
          role="region"
          aria-label="Listen"
        >
          {[0, 1].map(slot => (
            <audio
              key={slot}
              ref={el => {
                audioRefs.current[slot] = el
              }}
              preload="auto"
              onPlay={() => {
                if (slot === activeSlotRef.current) {
                  playingRef.current = true
                  setPlaying(true)
                  setWaiting(false)
                  onPlayingChange?.(true)
                }
              }}
              onPause={() => {
                if (slot === activeSlotRef.current && playingRef.current) {
                  playingRef.current = false
                  setPlaying(false)
                  onPlayingChange?.(false)
                  const chunk = chunksRef.current.find(
                    c => c.index === currentChunkRef.current,
                  )
                  const audio = audioRefs.current[slot]
                  if (chunk && audio) {
                    savePosition(chunk.startSeconds + audio.currentTime)
                  }
                }
              }}
              onEnded={() => onEnded(slot)}
              onTimeUpdate={() => onTimeUpdate(slot)}
            />
          ))}
          <ListenMiniPlayer
            playing={playing}
            currentTime={currentTime}
            duration={totalSeconds}
            seekMax={rendering ? Math.max(renderedSeconds, 1) : Math.max(totalSeconds, renderedSeconds, 1)}
            speed={speed}
            status={
              waiting ? (
                <div className="listen-mini-status" role="status">
                  {rendering ? 'Preparing the next chunk…' : 'Preparing audio…'}
                </div>
              ) : rendering ? (
                <div className="listen-mini-status" role="status">
                  Preparing audio… {tts?.chunksReady ?? chunks.length}/
                  {tts?.chunksTotal ?? tts?.chunks ?? '?'}
                </div>
              ) : tts?.status === 'failed' ? (
                <div className="listen-mini-status listen-mini-error" role="status">
                  Render failed — playing the part that finished.{' '}
                  <button
                    type="button"
                    className="button compact"
                    onClick={async () => {
                      wantPlayAtRef.current = renderedSeconds
                      setWaiting(true)
                      try {
                        const status = await db.startArticleTts(articleId)
                        applyStatus(status)
                        if (status.status !== 'ready' && status.status !== 'failed') poll()
                      } catch {
                        setWaiting(false)
                        wantPlayAtRef.current = null
                      }
                    }}
                  >
                    Retry render
                  </button>
                </div>
              ) : tts?.mock ? (
                <div className="listen-mini-status" role="status">
                  Mock audio — no API key on server
                </div>
              ) : null
            }
            onToggle={togglePlayPause}
            onMark={markThisMoment}
            onSeek={seekTo}
            onSkip={(delta) => seekTo(currentTime + delta)}
            onSpeed={(value) => {
              setSpeed(value)
              localStorage.setItem('article-tts-speed', String(value))
              audioRefs.current.forEach((audio) => {
                if (audio) audio.playbackRate = value
              })
            }}
          />
        </div>
      ) : null}
    </>
  )
}
