// Unified reading/listening position for a saved article
// (Whispersync-style pick-up-and-put-down): one canonical spot per
// article, anchored to the article's body plain text, so listening
// on a walk and then opening the article lands where listening
// stopped, and reading ahead then pressing play starts the audio
// where reading stopped.
//
// Canonical form: a character offset into the body plain text
// (markdownToPlainText(markdown).text — paragraphs joined with a
// blank line), plus the anchor text at that offset so the spot can
// be re-found if the body is refetched/re-pasted, the source of the
// last activity ('read' | 'listen'), and its timestamp. Latest
// activity wins, like the PDF reading position: stale writes are
// refused, future stamps are clamped by the controller.
//
// The body text is deliberately NOT the spoken text: the spoken
// form leads with a generated intro and the title, inserts image
// descriptions, and expands numbers/abbreviations, and it changes
// shape between renders. Alignment words bridge the two: each word
// carries its spoken-text offsets and a flag on non-body words
// (intro + image descriptions), and the word sequence maps onto
// body tokens with the same piece-matching walk the web player's
// highlight uses (site/ArticleListen.tsx mapSpokenToTokens; native
// mirrors it in CommonplaceKit mapTtsWordsToBody). Keep the
// matching rules in step with those.
//
// `progress` (scroll fraction) and `tts.positionSeconds` stay as
// derived/display values, maintained on every canonical write, so
// queue progress bars and existing players keep working unchanged.

import { markdownToPlainText } from './articleFetch.js'

export type ArticlePositionSource = 'read' | 'listen'

export interface ArticlePosition {
  // Character offset into the body plain text.
  charOffset: number
  // Body text at the offset (a snippet), for re-anchoring after the
  // body changes and for clients scrolling the spot into view.
  anchorText: string
  source: ArticlePositionSource
  // Epoch ms of the activity that set this position. 0 = age
  // unknown (derived from a legacy progress fraction, which has no
  // timestamp).
  updatedAt: number
}

// The slice of an alignment word the conversions need. Words are in
// spoken order with global start/end seconds; imageDescription
// marks non-body words (spoken intro, image descriptions).
export interface PositionWord {
  w: string
  start: number
  end: number
  charStart: number
  charEnd: number
  imageDescription?: boolean
}

export const ANCHOR_CHARS = 120

export function articleBodyText(markdown: string | null | undefined): string {
  return markdownToPlainText(markdown ?? '').text
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

export function anchorTextAt(body: string, charOffset: number): string {
  const at = clamp(Math.round(charOffset), 0, body.length)
  return body.slice(at, at + ANCHOR_CHARS).trim()
}

// Whitespace-normalized view of a text with a map back to original
// offsets, so an anchor snippet captured from rendered DOM text
// (different line breaks, collapsed spaces) can be found in the
// body plain text and vice versa.
function normalizedWithMap(text: string): { norm: string; map: number[] } {
  let norm = ''
  const map: number[] = []
  let pendingSpaceAt = -1
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (/\s/.test(ch)) {
      if (norm && pendingSpaceAt < 0) pendingSpaceAt = i
      continue
    }
    if (pendingSpaceAt >= 0) {
      norm += ' '
      map.push(pendingSpaceAt)
      pendingSpaceAt = -1
    }
    norm += ch
    map.push(i)
  }
  return { norm, map }
}

const normalizeSnippet = (text: string) =>
  text.replace(/\s+/g, ' ').trim()

// Find anchor text in the body. When the snippet occurs more than
// once, the occurrence nearest `hintOffset` (the client's scroll
// fraction mapped into the body, or the previous offset) wins, so
// a repeated paragraph does not yank the position to its first
// copy. Returns -1 when not found.
export function findAnchorOffset(
  body: string,
  anchorText: string,
  hintOffset?: number | null
): number {
  const snippet = normalizeSnippet(anchorText).slice(0, ANCHOR_CHARS)
  if (!snippet || !body) return -1
  const { norm, map } = normalizedWithMap(body)
  const hint =
    hintOffset != null && Number.isFinite(hintOffset)
      ? clamp(hintOffset, 0, body.length)
      : null
  let best = -1
  let bestDistance = Infinity
  let from = 0
  for (;;) {
    const at = norm.indexOf(snippet, from)
    if (at < 0) break
    const offset = map[at] ?? at
    if (hint == null) return offset
    const distance = Math.abs(offset - hint)
    if (distance < bestDistance) {
      bestDistance = distance
      best = offset
    }
    from = at + 1
  }
  return best
}

export function offsetFromProgress(body: string, progress: number): number {
  if (!body.length) return 0
  return Math.round(clamp(progress, 0, 1) * body.length)
}

export function progressFromOffset(body: string, charOffset: number): number {
  if (!body.length) return 0
  return clamp(charOffset / body.length, 0, 1)
}

// --- alignment word <-> body mapping --------------------------------
// Same piece-matching walk as the web highlight (see header). Spoken
// words flagged non-body (intro, image descriptions) are skipped
// outright here — the server knows which they are, so the walk
// never has to guess. Unflagged words that still do not match
// (number expansions, abbreviations) stay unmapped.

const normToken = (token: string) =>
  token
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '')

const piecesOf = (norm: string): string[] =>
  norm.split(/[^a-z0-9']+/).filter((p) => p && /[^']/.test(p))

export interface WordBodySpan {
  start: number
  end: number
}

// Map each alignment word to its span in the body plain text, or
// null (non-body or unmatched). Index-aligned with `words`.
export function mapWordsToBodyText(
  words: PositionWord[],
  body: string
): Array<WordBodySpan | null> {
  const mapping: Array<WordBodySpan | null> = words.map(() => null)
  const bodyPieces: Array<{ norm: string; start: number; end: number }> = []
  const tokenRe = /\S+/g
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(body))) {
    const norm = normToken(match[0])
    for (const piece of piecesOf(norm)) {
      bodyPieces.push({
        norm: piece,
        start: match.index,
        end: match.index + match[0].length,
      })
    }
  }
  const spokenPieces: Array<{ word: number; norm: string }> = []
  const firstPieceOfWord: number[] = []
  words.forEach((word, index) => {
    firstPieceOfWord.push(spokenPieces.length)
    if (word.imageDescription) return
    for (const piece of piecesOf(normToken(word.w))) {
      spokenPieces.push({ word: index, norm: piece })
    }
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
  const findLock = (s: number, fromB: number, limit: number, minRun: number) => {
    const needed = Math.min(minRun, spokenPieces.length - s)
    if (needed <= 0) return -1
    const end = Math.min(bodyPieces.length, fromB + limit)
    for (let b = fromB; b < end; b++) {
      if (
        bodyPieces[b].norm === spokenPieces[s].norm &&
        forwardRun(s, b) >= needed
      ) {
        return b
      }
    }
    return -1
  }

  // First lock: earliest spoken piece with a verified run, taking
  // its strongest candidate — the spoken title's phrase reappears
  // in the body and must not latch mid-article (see web player).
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
      const found = findLock(s, b, 400, 6)
      if (found >= 0) {
        b = found
        misses = 0
      }
    }
  }
  return mapping
}

// Listening seconds -> body offset. The word being spoken at that
// second anchors it; inside the intro / an image description the
// position is the next body word (listening has not reached the
// body yet, or is between paragraphs). Unmapped words fall back to
// the nearest mapped neighbour. Null when there is no usable
// alignment, so the caller can use a fraction estimate instead.
export function offsetFromSeconds(
  words: PositionWord[],
  body: string,
  seconds: number
): number | null {
  if (!words.length || !body.length) return null
  const mapping = mapWordsToBodyText(words, body)
  // First word not yet finished at `seconds`; at/past the end that
  // is the last word, whose end is the body end.
  let index = words.findIndex((w) => w.end > seconds)
  if (index < 0) return body.length
  for (let i = index; i < words.length; i++) {
    const span = mapping[i]
    if (span) return span.start
  }
  for (let i = index - 1; i >= 0; i--) {
    const span = mapping[i]
    if (span) return span.end
  }
  return null
}

// Body offset -> listening seconds: the start of the first mapped
// word at or after the offset. An offset inside the title/intro
// region (before the first body word) starts at that word, which
// skips the intro — reading position is in the body by definition.
// Past the last mapped word: the audio duration when known.
export function secondsFromOffset(
  words: PositionWord[],
  body: string,
  charOffset: number,
  durationSeconds?: number | null
): number | null {
  if (!words.length || !body.length) return null
  const mapping = mapWordsToBodyText(words, body)
  for (let i = 0; i < words.length; i++) {
    const span = mapping[i]
    if (span && span.end > charOffset) return words[i].start
  }
  if (durationSeconds != null && durationSeconds > 0) return durationSeconds
  const last = words[words.length - 1]
  return last ? last.end : null
}

// Fraction estimate when no alignment exists yet (audio not
// rendered, or alignment cache gone): seconds and body offset are
// both roughly linear in the text. Exact conversion replaces the
// estimate when the render completes.
export function offsetFromSecondsEstimate(
  body: string,
  seconds: number,
  durationSeconds: number | null | undefined
): number {
  if (!body.length || !durationSeconds || durationSeconds <= 0) return 0
  return Math.round(clamp(seconds / durationSeconds, 0, 1) * body.length)
}

export function secondsFromOffsetEstimate(
  body: string,
  charOffset: number,
  durationSeconds: number | null | undefined
): number | null {
  if (!body.length || !durationSeconds || durationSeconds <= 0) return null
  return Math.round(progressFromOffset(body, charOffset) * durationSeconds * 1000) / 1000
}

// --- canonical position resolution ----------------------------------

export interface PositionInput {
  source: ArticlePositionSource
  // Epoch ms of the activity; the controller clamps future stamps.
  updatedAt: number
  charOffset?: number | null
  anchorText?: string | null
  // Scroll fraction, as a hint for anchor search and as the
  // fallback when no anchor resolves.
  progress?: number | null
  positionSeconds?: number | null
}

export interface ResolvedPosition extends ArticlePosition {
  // Derived display values to store alongside.
  progress: number
  // Null when no audio timing is known at all; the stored
  // positionSeconds is then left alone until a render completes.
  positionSeconds: number | null
}

// Resolve any client input shape (reading anchor/fraction,
// listening seconds, or a direct offset) into the canonical
// position plus derived progress/seconds.
export function resolvePositionInput(
  input: PositionInput,
  body: string,
  words: PositionWord[] | null,
  durationSeconds: number | null | undefined
): ResolvedPosition {
  let charOffset: number | null = null
  if (input.source === 'listen' && input.positionSeconds != null) {
    charOffset =
      (words
        ? offsetFromSeconds(words, body, input.positionSeconds)
        : null) ??
      offsetFromSecondsEstimate(body, input.positionSeconds, durationSeconds)
  }
  if (charOffset == null && input.anchorText) {
    const hint =
      input.progress != null
        ? offsetFromProgress(body, input.progress)
        : input.charOffset
    const found = findAnchorOffset(body, input.anchorText, hint)
    if (found >= 0) charOffset = found
  }
  if (charOffset == null && input.charOffset != null) {
    charOffset = input.charOffset
  }
  if (charOffset == null && input.progress != null) {
    charOffset = offsetFromProgress(body, input.progress)
  }
  if (charOffset == null && input.positionSeconds != null) {
    charOffset =
      (words
        ? offsetFromSeconds(words, body, input.positionSeconds)
        : null) ??
      offsetFromSecondsEstimate(body, input.positionSeconds, durationSeconds)
  }
  charOffset = clamp(Math.round(charOffset ?? 0), 0, body.length)

  // Derived seconds: a listening write keeps its exact seconds; a
  // reading write converts through the alignment, or estimates
  // from the duration so pressing play lands near the reading spot
  // even before/without alignment.
  let positionSeconds: number | null = null
  if (input.source === 'listen' && input.positionSeconds != null) {
    positionSeconds =
      durationSeconds && durationSeconds > 0
        ? clamp(input.positionSeconds, 0, durationSeconds)
        : Math.max(0, input.positionSeconds)
  } else if (words) {
    positionSeconds = secondsFromOffset(words, body, charOffset, durationSeconds)
  }
  if (positionSeconds == null) {
    positionSeconds = secondsFromOffsetEstimate(body, charOffset, durationSeconds)
  }
  if (positionSeconds != null) {
    positionSeconds = Math.round(positionSeconds * 1000) / 1000
  }

  return {
    charOffset,
    anchorText: anchorTextAt(body, charOffset),
    source: input.source,
    updatedAt: input.updatedAt,
    progress: Math.round(progressFromOffset(body, charOffset) * 10000) / 10000,
    positionSeconds,
  }
}

// Lazy derivation for articles written before the unified position
// existed: listening carries a timestamp, reading progress does
// not, so a known listening position is the newer activity and
// progress only seeds when nothing was ever listened to. Returns
// null when the article was never started.
export function deriveLegacyPosition(input: {
  body: string
  progress?: number | null
  positionSeconds?: number | null
  positionUpdatedAt?: Date | string | number | null
  words?: PositionWord[] | null
  durationSeconds?: number | null
}): ArticlePosition | null {
  const { body } = input
  if (!body.length) return null
  const seconds = input.positionSeconds ?? 0
  if (seconds > 0) {
    const charOffset =
      (input.words
        ? offsetFromSeconds(input.words, body, seconds)
        : null) ??
      offsetFromSecondsEstimate(body, seconds, input.durationSeconds)
    const stamp = input.positionUpdatedAt
      ? new Date(input.positionUpdatedAt).getTime()
      : 0
    return {
      charOffset: clamp(charOffset, 0, body.length),
      anchorText: anchorTextAt(body, charOffset),
      source: 'listen',
      updatedAt: Number.isNaN(stamp) ? 0 : stamp,
    }
  }
  const progress = input.progress ?? 0
  if (progress > 0) {
    const charOffset = offsetFromProgress(body, progress)
    return {
      charOffset,
      anchorText: anchorTextAt(body, charOffset),
      source: 'read',
      updatedAt: 0,
    }
  }
  return null
}

// Latest activity wins. An equal stamp applies (same device
// re-saving), a strictly older stamp is refused so a stale device
// cannot clobber a newer position. Age-unknown (0) never outranks
// a stamped position.
export function shouldApplyPosition(
  existing: ArticlePosition | null | undefined,
  incomingUpdatedAt: number
): boolean {
  if (!existing) return true
  return incomingUpdatedAt >= existing.updatedAt
}

// Re-anchor a stored position against the current body (the body
// may have been refetched or re-pasted since): if the anchor text
// is found somewhere else, the offset follows it.
export function reanchorPosition(
  position: ArticlePosition,
  body: string
): ArticlePosition {
  if (!body.length) return { ...position, charOffset: 0 }
  const charOffset = clamp(position.charOffset, 0, body.length)
  if (position.anchorText) {
    const found = findAnchorOffset(body, position.anchorText, charOffset)
    if (found >= 0 && found !== charOffset) {
      return { ...position, charOffset: found }
    }
  }
  return { ...position, charOffset }
}
