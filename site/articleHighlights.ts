// Locating a saved highlight in an article's rendered text.
//
// A highlight is anchored by its text plus the text immediately before
// (prefix) and after (suffix) it, so a phrase that occurs several times
// in the article can still be re-found at the right occurrence. This
// module is pure (no DOM) so the disambiguation can be unit-tested;
// Article.tsx walks the rendered text nodes, concatenates them, asks
// findHighlightRange where the highlight sits in that string, and wraps
// the corresponding range in <mark> elements.

export interface HighlightAnchor {
  text: string
  prefix?: string | null
  suffix?: string | null
}

export interface HighlightRange {
  start: number
  end: number
}

// Matching is whitespace-insensitive (runs collapse to one space) and
// folds curly quotes/dashes to their straight forms, because the saved
// text may have been through markdown rendering or server-side cleanup
// that changed those. The index map translates positions in the
// normalized string back to positions in the original.
function normalizeWithMap(input: string): { text: string; map: number[] } {
  let text = ''
  const map: number[] = []
  let pendingSpaceAt = -1
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (/\s/.test(ch)) {
      if (text.length > 0 && pendingSpaceAt < 0) pendingSpaceAt = i
      continue
    }
    if (pendingSpaceAt >= 0) {
      text += ' '
      map.push(pendingSpaceAt)
      pendingSpaceAt = -1
    }
    text += foldChar(ch)
    map.push(i)
  }
  return { text, map }
}

function foldChar(ch: string): string {
  switch (ch) {
    case '‘':
    case '’':
      return "'"
    case '“':
    case '”':
      return '"'
    case '–':
    case '—':
      return '-'
    case '\u00a0':
      return ' '
    default:
      return ch
  }
}

function normalize(input: string): string {
  return normalizeWithMap(input).text
}

// How well the context around a candidate occurrence matches the saved
// prefix/suffix: the length of the longest run of prefix characters
// immediately preceding the candidate, plus the same for suffix
// characters immediately following it. Compared on normalized text.
function contextScore(
  full: string,
  start: number,
  end: number,
  prefix: string,
  suffix: string,
): number {
  let score = 0
  // Prefix: walk backwards from the candidate and from the end of the
  // saved prefix. A single separating space on either side is ignored.
  let i = start - 1
  let j = prefix.length - 1
  if (i >= 0 && full[i] === ' ') i--
  if (j >= 0 && prefix[j] === ' ') j--
  while (i >= 0 && j >= 0 && full[i] === prefix[j]) {
    score++
    i--
    j--
  }
  // Suffix: walk forwards from the end of the candidate.
  i = end
  j = 0
  if (i < full.length && full[i] === ' ') i++
  if (j < suffix.length && suffix[j] === ' ') j++
  while (i < full.length && j < suffix.length && full[i] === suffix[j]) {
    score++
    i++
    j++
  }
  return score
}

// The range of the highlight in `fullText`, or null if its text does
// not occur there. When the text occurs more than once, the occurrence
// whose surrounding context best matches prefix/suffix wins; ties (and
// missing context) resolve to the earliest occurrence.
export function findHighlightRange(
  fullText: string,
  anchor: HighlightAnchor,
): HighlightRange | null {
  if (!fullText || !anchor?.text) return null
  const needle = normalize(anchor.text)
  if (!needle) return null
  const { text: full, map } = normalizeWithMap(fullText)
  const prefix = normalize(anchor.prefix || '')
  const suffix = normalize(anchor.suffix || '')

  let bestStart = -1
  let bestScore = -1
  let from = 0
  for (;;) {
    const at = full.indexOf(needle, from)
    if (at < 0) break
    const score = contextScore(full, at, at + needle.length, prefix, suffix)
    if (score > bestScore) {
      bestScore = score
      bestStart = at
    }
    from = at + 1
  }
  if (bestStart < 0) return null
  const start = map[bestStart]
  const lastChar = map[bestStart + needle.length - 1]
  return { start, end: lastChar + 1 }
}

// Start index of the highlight in `fullText`, or -1 if not found.
export function findHighlightIndex(
  fullText: string,
  anchor: HighlightAnchor,
): number {
  const range = findHighlightRange(fullText, anchor)
  return range ? range.start : -1
}
