// Pure matching of a baked-in PDF highlight quote against the
// Notes already on a Work. No Mongo, no PDF.js: unit-tested
// directly. Thresholds are the ones proven in the Dec 2026
// reverse-anchor trial (59/67 matched, holds were scraps and
// bibliography entries with no Note).
//
// A match must be confident and unambiguous. Anything else is
// held for a human; this module never decides to create a Note.

export interface MatchableNote {
  _id: unknown
  text?: string | null
}

export interface QuoteMatchScore {
  score: number
  shingle: number
  containment: number
  fuzzy: number
}

export interface QuoteMatch<T extends MatchableNote> {
  note: T | null
  score: QuoteMatchScore
  secondScore: QuoteMatchScore
  ambiguous: boolean
  /** Confident, unambiguous, long enough to trust. */
  ok: boolean
  reason: 'matched' | 'no-match' | 'ambiguous' | 'too-short' | 'no-notes'
}

const LIGATURES: Array<[string, string]> = [
  ['ﬁ', 'fi'],
  ['ﬂ', 'fl'],
  ['ﬀ', 'ff'],
  ['ﬃ', 'ffi'],
  ['ﬄ', 'ffl'],
]

export function normalizeWords(text: string | null | undefined): string[] {
  let t = (text ?? '').toLowerCase()
  for (const [from, to] of LIGATURES) t = t.split(from).join(to)
  // Rejoin hyphenated line breaks before punctuation is stripped.
  t = t.replace(/(\w)-\s+(\w)/g, '$1$2')
  return t
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

export function wordShingles(words: string[], n = 6): Set<string> {
  if (words.length === 0) return new Set()
  if (words.length < n) return new Set([words.join(' ')])
  const out = new Set<string>()
  for (let i = 0; i + n <= words.length; i++) {
    out.add(words.slice(i, i + n).join(' '))
  }
  return out
}

// Normalized edit similarity in [0,1]. Strings are capped: this is
// a fallback signal for OCR garble, not the primary match, and a
// full Levenshtein on book-length Notes would be quadratic waste.
function fuzzyRatio(a: string, b: string): number {
  const cap = 2000
  const s = a.slice(0, cap)
  const t = b.slice(0, cap)
  if (!s || !t) return 0
  if (s === t) return 1
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i)
  for (let i = 1; i <= s.length; i++) {
    const cur = [i]
    for (let j = 1; j <= t.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1)
      )
    }
    prev = cur
  }
  return 1 - prev[t.length] / Math.max(s.length, t.length)
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

export function scoreQuoteAgainstNote(
  quote: string,
  noteText: string | null | undefined
): QuoteMatchScore {
  const iw = normalizeWords(quote)
  const ow = normalizeWords(noteText)
  if (iw.length === 0 || ow.length === 0) {
    return { score: 0, shingle: 0, containment: 0, fuzzy: 0 }
  }
  const ish = wordShingles(iw)
  const osh = wordShingles(ow)
  let shared = 0
  for (const s of ish) if (osh.has(s)) shared++
  const shingle =
    ish.size && osh.size ? shared / Math.min(ish.size, osh.size) : 0
  const iset = new Set(iw)
  const oset = new Set(ow)
  let sharedWords = 0
  for (const w of iset) if (oset.has(w)) sharedWords++
  const containment = sharedWords / Math.min(iset.size, oset.size)
  const fuzzy = fuzzyRatio(iw.join(' '), ow.join(' '))
  const score = Math.max(
    shingle,
    Math.min(iw.length, ow.length) < 12 ? containment : 0,
    fuzzy > 0.85 ? fuzzy : 0
  )
  return {
    score: round3(score),
    shingle: round3(shingle),
    containment: round3(containment),
    fuzzy: round3(fuzzy),
  }
}

export function scorePasses(s: QuoteMatchScore): boolean {
  return s.containment >= 0.55 || s.shingle >= 0.35 || s.fuzzy > 0.85
}

const ZERO: QuoteMatchScore = { score: 0, shingle: 0, containment: 0, fuzzy: 0 }

export function matchQuoteToNotes<T extends MatchableNote>(
  quote: string,
  notes: T[]
): QuoteMatch<T> {
  if (normalizeWords(quote).length < 3) {
    return {
      note: null,
      score: ZERO,
      secondScore: ZERO,
      ambiguous: false,
      ok: false,
      reason: 'too-short',
    }
  }
  if (notes.length === 0) {
    return {
      note: null,
      score: ZERO,
      secondScore: ZERO,
      ambiguous: false,
      ok: false,
      reason: 'no-notes',
    }
  }
  const scored = notes
    .map((note) => ({ note, score: scoreQuoteAgainstNote(quote, note.text) }))
    .sort((a, b) => b.score.score - a.score.score)
  const best = scored[0]
  const second = scored[1]
  const ambiguous = Boolean(
    second &&
      String(second.note._id) !== String(best.note._id) &&
      scorePasses(second.score) &&
      second.score.score >= best.score.score - 0.05
  )
  const ok = scorePasses(best.score) && !ambiguous
  return {
    note: best.note,
    score: best.score,
    secondScore: second?.score ?? ZERO,
    ambiguous,
    ok,
    reason: ok ? 'matched' : ambiguous ? 'ambiguous' : 'no-match',
  }
}
