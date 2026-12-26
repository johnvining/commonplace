// Mark this moment (#608 web, iOS #482): a note, via the
// highlight path, spanning the spoken words ±12s around the
// play position, its take recording the timestamp. Pure helpers
// mirroring native CommonplaceKit listenMarkWordRange /
// listenMarkBodyRange / makeSelectionAnchor, so the note the web
// creates matches the iOS one. Playback never pauses and no
// take bar opens — just a toast (Article.tsx).

export interface ListenMarkWord {
  start: number
  end: number
}

export interface ListenMarkAnchor {
  text: string
  prefix: string
  suffix: string
  overlapsMark: boolean
}

const CONTEXT_CHARS = 80
export const LISTEN_MARK_WINDOW_SECONDS = 12

// Words spoken within `window` seconds of `at`: every word that
// overlaps [at - window, at + window]. Contiguous by
// construction. Returns [first, lastExclusive), or null.
export function listenMarkWordRange(
  words: ListenMarkWord[],
  at: number,
  window: number = LISTEN_MARK_WINDOW_SECONDS,
): [number, number] | null {
  if (!words.length) return null
  const lo = at - window
  const hi = at + window
  let first = -1
  let last = -1
  words.forEach((word, i) => {
    if (word.end >= lo && word.start <= hi) {
      if (first < 0) first = i
      last = i
    }
  })
  if (first < 0) return null
  return [first, last + 1]
}

// The body span covering a marked word range: first mapped
// word's start through the last mapped word's end. Unmapped
// words inside the span (intro, image descriptions) ride along;
// null when none mapped.
export function listenMarkBodyRange(
  mapping: Array<{ start: number; end: number } | null>,
  wordRange: [number, number],
): { start: number; end: number } | null {
  let start: number | null = null
  let end: number | null = null
  for (let i = wordRange[0]; i < wordRange[1]; i++) {
    const range = mapping[i]
    if (!range) continue
    if (start == null) start = range.start
    end = range.end
  }
  if (start == null || end == null || end <= start) return null
  return { start, end }
}

// The highlight anchor for a mark at `at` seconds, in
// concatenated-body-text coordinates with the same 80-char
// prefix/suffix context a selection highlight carries, or null
// when no spoken words map to the body yet.
export function listenMarkAnchor(
  fullText: string,
  words: ListenMarkWord[],
  mapping: Array<{ start: number; end: number } | null>,
  at: number,
): ListenMarkAnchor | null {
  const wordRange = listenMarkWordRange(words, at)
  if (!wordRange) return null
  const bodyRange = listenMarkBodyRange(mapping, wordRange)
  if (!bodyRange) return null
  let start = Math.min(Math.max(0, bodyRange.start), fullText.length)
  let end = Math.min(Math.max(start, bodyRange.end), fullText.length)
  while (start < end && /\s/.test(fullText[start])) start++
  while (end > start && /\s/.test(fullText[end - 1])) end--
  if (end <= start) return null
  return {
    text: fullText.slice(start, end),
    prefix: fullText.slice(Math.max(0, start - CONTEXT_CHARS), start),
    suffix: fullText.slice(end, end + CONTEXT_CHARS),
    overlapsMark: false,
  }
}
