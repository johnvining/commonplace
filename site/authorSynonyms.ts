// Author synonyms on the client: extra names for lookup only, the
// display name stays the canonical name. Mirrors the server rules in
// server/src/utils/authorSynonyms.ts for the bits the UI needs:
// exact-match checks (so no Create row for a known synonym) and
// showing which synonym a query matched.

export interface AuthorSynonymLabels {
  name?: string | null
  synonyms?: string[] | null
}

export function normalizeAuthorName(name: unknown): string {
  return typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').toLowerCase() : ''
}

const WORD_START = `(^|[\\s\\-–—/(\\[{"'“‘:,.;&])`
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Every query word must match the start of a word in the label, with
// trailing punctuation on a query word ignored — the server's
// word-prefix search semantics.
export function labelMatchesQuery(label: string | null | undefined, query: string): boolean {
  const words = (query ?? '')
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.,:;!?'`"~@#$%^&*+=<>/\\|()[\]{}—–-]+$/, ''))
    .filter(Boolean)
  if (!words.length || !label) return false
  return words.every((w) => new RegExp(WORD_START + escapeRegex(w), 'i').test(label))
}

// The synonym a query matched when the canonical name itself does
// not match, for a small "also: …" hint next to the name. Null when
// the name matches (no hint needed) or no synonym does.
export function matchedSynonym(author: AuthorSynonymLabels, query: string): string | null {
  if (!query.trim() || labelMatchesQuery(author.name, query)) return null
  return (author.synonyms ?? []).find((s) => labelMatchesQuery(s, query)) ?? null
}

// Whether the typed text is exactly this author, by name or synonym.
export function isExactAuthorLabel(author: AuthorSynonymLabels, text: string): boolean {
  const wanted = normalizeAuthorName(text)
  if (!wanted) return false
  if (normalizeAuthorName(author.name) === wanted) return true
  return (author.synonyms ?? []).some((s) => normalizeAuthorName(s) === wanted)
}
