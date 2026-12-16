// How a work's missing year may be filled, strictest first.
//
// A dated source beats a guess, and a blank beats a wrong year.
// The AI fill (fillYears.ts) only ever sees a title and credited
// names, so it can date a book it knows and nothing else: asked
// about a nine-day-old WSJ headline in the Dec 2026 Instapaper
// import, it answered 2023 at "high" confidence. So:
//
//   1. article publishedAt          -> that year
//   2. date parsed from the URL     -> that year
//   3. saved article / outlet piece -> leave blank, never ask AI
//   4. work with a URL              -> leave blank, never ask AI
//      (web-native; if its URL carries no date, a title-only
//      guess is the same failure as 3)
//   5. no credited author           -> leave blank (a bare title
//      is not datable)
//   6. otherwise — author, no URL, no outlet, no article: the
//      book-shaped case — the AI may answer, high confidence
//      only, with the guards in fillYears.ts.
import { guessYearFromUrl } from './urls.js'

export interface WorkYearFacts {
  url?: string | null
  outlet?: string | null
  creditedNames: string[]
  article?: {
    publishedAt?: Date | string | null
    url?: string | null
    canonicalUrl?: string | null
  } | null
}

export type WorkYearPlan =
  | { action: 'fill'; year: number; source: 'publishedAt' | 'url'; basis: string }
  | { action: 'ai' }
  | { action: 'skip'; reason: string }

export function planWorkYear(facts: WorkYearFacts): WorkYearPlan {
  const publishedAt = facts.article?.publishedAt
  if (publishedAt) {
    const d = publishedAt instanceof Date ? publishedAt : new Date(publishedAt)
    if (!Number.isNaN(d.getTime())) {
      return {
        action: 'fill',
        year: d.getUTCFullYear(),
        source: 'publishedAt',
        basis: 'article publishedAt',
      }
    }
  }

  for (const url of [facts.url, facts.article?.canonicalUrl, facts.article?.url]) {
    if (!url) continue
    const year = guessYearFromUrl(url)
    if (year !== null) {
      return { action: 'fill', year, source: 'url', basis: 'date in URL' }
    }
  }

  if (facts.article) return { action: 'skip', reason: 'article without a dated source' }
  if (facts.outlet) return { action: 'skip', reason: 'outlet piece without a dated source' }
  if (facts.url) return { action: 'skip', reason: 'URL carries no date' }
  if (!facts.creditedNames.length) return { action: 'skip', reason: 'no credited author' }
  return { action: 'ai' }
}
