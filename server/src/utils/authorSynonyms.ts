// Author synonyms: extra names for one canonical author record, kept
// only to help lookup ("C. S. Peirce" also found as "Charles Sanders
// Peirce"). The display name stays the canonical name; a synonym never
// replaces it. Pure helpers, no database imports, so the matching and
// ranking rules are unit-testable without Mongo.
import { escapeRegexInput, sanitizeSearchInput } from './searchInput.js'

export interface AuthorLabels {
  name?: string | null
  synonyms?: string[] | null
}

// Names compare whole, ignoring case and runs of whitespace, so
// "Charles  Sanders Peirce" and "charles sanders peirce" are one name.
export function normalizeAuthorName(name: unknown): string {
  return typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').toLowerCase() : ''
}

// Clean a synonyms value on its way in: an array, or one
// semicolon-separated string. Trims, collapses whitespace, drops
// empties, dedupes ignoring case (first spelling wins), and drops any
// synonym that is just the author's own name again.
export function cleanSynonyms(input: unknown, ownName?: string | null): string[] {
  const parts: string[] = []
  const push = (value: unknown) => {
    if (typeof value !== 'string') return
    for (const part of value.split(';')) parts.push(part)
  }
  if (Array.isArray(input)) input.forEach(push)
  else push(input)

  const own = normalizeAuthorName(ownName)
  const seen = new Set<string>()
  const cleaned: string[] = []
  for (const part of parts) {
    const synonym = part.trim().replace(/\s+/g, ' ')
    const key = normalizeAuthorName(synonym)
    if (!key || key === own || seen.has(key)) continue
    seen.add(key)
    cleaned.push(synonym)
  }
  return cleaned
}

// The same word-prefix semantics as wordPrefixFilter in searchInput.ts:
// every query word must match the start of a word in the label, and
// trailing punctuation on a query word is ignored. Kept in step with
// that filter so the Mongo candidates and this JS re-check agree.
const WORD_START = `(^|[\\s\\-–—/(\\[{"'“‘:,.;&])`

export function labelMatchesQuery(label: string | null | undefined, query: unknown): boolean {
  const words = sanitizeSearchInput(query)
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.,:;!?'`"~@#$%^&*+=<>/\\|()[\]{}—–-]+$/, ''))
    .filter(Boolean)
  if (!words.length || !label) return false
  return words.every((w) => new RegExp(WORD_START + escapeRegexInput(w), 'i').test(label))
}

// An author matches when the name matches, or when any single synonym
// matches. Words never combine across synonyms, nor across name and
// synonym: "charles peirce" finds the synonym "Charles Sanders
// Peirce" on its own, but a query borrowing one word from the name
// and one from a synonym finds nothing.
export function authorMatchesQuery(author: AuthorLabels, query: unknown): boolean {
  if (labelMatchesQuery(author.name, query)) return true
  return (author.synonyms ?? []).some((synonym) => labelMatchesQuery(synonym, query))
}

// How an author matched a query, best first: exact name, exact
// synonym, name prefix, synonym prefix, then the rest (a word-prefix
// match somewhere inside a label). Name-only authors keep the old
// rankByName order: exact, prefix, rest.
export function authorRankGroup(author: AuthorLabels, query: unknown): number {
  const q = normalizeAuthorName(typeof query === 'string' ? query : '')
  if (!q) return 4
  const name = normalizeAuthorName(author.name)
  const synonyms = (author.synonyms ?? []).map(normalizeAuthorName)
  if (name === q) return 0
  if (synonyms.includes(q)) return 1
  if (name.startsWith(q)) return 2
  if (synonyms.some((s) => s.startsWith(q))) return 3
  return 4
}

// Order author matches for a picker: by rank group above, then
// alphabetically by canonical name within each group.
export function rankAuthors<T extends AuthorLabels>(authors: T[], query: unknown): T[] {
  return authors
    .map((author, i) => ({ author, i, group: authorRankGroup(author, query) }))
    .sort(
      (a, b) =>
        a.group - b.group ||
        normalizeAuthorName(a.author.name).localeCompare(normalizeAuthorName(b.author.name)) ||
        a.i - b.i
    )
    .map(({ author }) => author)
}

// The label that best explains a match: the name, unless a synonym
// matches strictly better (an exact synonym outranks a name prefix,
// and scores like an exact name). Falls back to the name when
// nothing matches.
export function bestAuthorLabel(author: AuthorLabels, query: unknown): string {
  const name = author.name ?? ''
  const q = normalizeAuthorName(typeof query === 'string' ? query : '')
  if (!q) return name
  const labelGroup = (label: string, exact: number, prefix: number) => {
    const normalized = normalizeAuthorName(label)
    if (normalized === q) return exact
    if (normalized.startsWith(q)) return prefix
    if (labelMatchesQuery(label, query)) return 4
    return 5
  }
  let best = name
  let bestGroup = labelGroup(name, 0, 2)
  for (const synonym of author.synonyms ?? []) {
    const group = labelGroup(synonym, 1, 3)
    if (group < bestGroup) {
      best = synonym
      bestGroup = group
    }
  }
  return best
}

// Whether a whole name is this author exactly: by canonical name, by
// synonym, or not at all (case and whitespace ignored).
export function exactAuthorMatch(author: AuthorLabels, name: unknown): 'name' | 'synonym' | null {
  const wanted = normalizeAuthorName(name)
  if (!wanted) return null
  if (normalizeAuthorName(author.name) === wanted) return 'name'
  if ((author.synonyms ?? []).some((s) => normalizeAuthorName(s) === wanted)) return 'synonym'
  return null
}

// An anchored regex matching a whole name or synonym exactly,
// ignoring case and how much whitespace sits between words. For
// Mongo lookups where normalizeAuthorName cannot run.
export function exactAuthorLabelRegex(name: string): RegExp {
  const words = name.trim().split(/\s+/).filter(Boolean).map(escapeRegexInput)
  return new RegExp(`^\\s*${words.join('\\s+')}\\s*$`, 'i')
}

// Create guard (#605): the existing author a new name would
// duplicate — the name exactly matches their canonical name or
// one of their synonyms (case/whitespace ignored). Quick-create
// paths check this before creating, so the same person is never
// duplicated under the other spelling; the write path answers
// 409 with this author named instead.
export function duplicateAuthorForCreate<T extends AuthorLabels>(
  name: unknown,
  authors: T[]
): { author: T; via: 'name' | 'synonym' } | null {
  for (const author of authors) {
    const via = exactAuthorMatch(author, name)
    if (via) return { author, via }
  }
  return null
}

// The first synonym in `synonyms` that another author already answers
// to, by name or by synonym. Ambiguity is worse than refusal, so the
// write path rejects these instead of letting two authors share a
// lookup name.
export function synonymConflict<T extends AuthorLabels>(
  synonyms: string[],
  others: T[]
): { synonym: string; other: T } | null {
  for (const synonym of synonyms) {
    for (const other of others) {
      if (exactAuthorMatch(other, synonym)) return { synonym, other }
    }
  }
  return null
}

// The synonyms a keeper author ends up with after absorbing another
// author: its own, plus the absorbed author's name and synonyms,
// cleaned against the keeper's name. Merging "Charles Sanders
// Peirce" into "C. S. Peirce" keeps the long name findable.
export function mergedSynonyms(keeper: AuthorLabels, absorbed: AuthorLabels): string[] {
  return cleanSynonyms(
    [...(keeper.synonyms ?? []), absorbed.name ?? '', ...(absorbed.synonyms ?? [])],
    keeper.name
  )
}
