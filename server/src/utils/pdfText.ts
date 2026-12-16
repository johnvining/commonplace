// Pure helpers for searching inside attached PDFs. The text comes
// from the PDF's own text layer only — no OCR anywhere in this
// feature, so a scanned PDF with no text layer contributes nothing.
// Kept free of Mongo/OpenAI/pdfjs imports so the chunking, snippet
// and ranking rules are unit-testable without a database.

export interface PdfTextItem {
  str: string
  hasEOL?: boolean
}

// Join one page's pdfjs text items into readable text. Items are
// fragments (often single words or line pieces); hasEOL marks line
// ends. A word hyphenated across a line break rejoins without the
// hyphen, the way the reader's selection cleanup does it.
export function pageTextFromItems(items: PdfTextItem[]): string {
  let text = ''
  for (const item of items) {
    const str = item.str ?? ''
    if (str) {
      if (text && !text.endsWith('\n') && !text.endsWith(' ') && !str.startsWith(' ')) {
        text += ' '
      }
      text += str
    }
    if (item.hasEOL) text += '\n'
  }
  return text
    .replace(/([A-Za-z])-\n([a-z])/g, '$1$2')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const CHUNK_MAX_CHARS = 1200
export const CHUNK_OVERLAP_CHARS = 180

function splitLong(text: string, maxChars: number): string[] {
  const parts: string[] = []
  let rest = text
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(' ', maxChars)
    if (cut < maxChars / 2) cut = maxChars
    parts.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) parts.push(rest)
  return parts
}

// Split page text into overlapping chunks for embedding. Paragraphs
// and sentences are packed up to maxChars; each chunk after the
// first repeats the tail of the previous one so a passage that
// straddles a boundary is whole in at least one chunk. Short
// fragments (page numbers, running heads alone on a page) still
// chunk — the caller decides whether a page has enough text.
export function chunkPageText(
  text: string,
  maxChars = CHUNK_MAX_CHARS,
  overlapChars = CHUNK_OVERLAP_CHARS
): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  if (clean.length <= maxChars) return [clean]

  const sentences = clean
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“'(])/)
    .flatMap((s) => splitLong(s, maxChars))

  const chunks: string[] = []
  let current = ''
  for (const sentence of sentences) {
    if (current && current.length + 1 + sentence.length > maxChars) {
      chunks.push(current)
      const tail = current.slice(-overlapChars)
      const tailStart = tail.indexOf(' ')
      current = (tailStart >= 0 ? tail.slice(tailStart + 1) : tail) + ' ' + sentence
    } else {
      current = current ? current + ' ' + sentence : sentence
    }
  }
  if (current.trim()) chunks.push(current.trim())
  return chunks
}

// A short excerpt of a chunk around the query phrase, for search
// results. Semantic-only hits (phrase absent) show the chunk head.
export function snippetForQuery(text: string, query: string, maxChars = 300): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxChars) return clean
  const phrase = query.replace(/"/g, '').trim().toLowerCase()
  const idx = phrase ? clean.toLowerCase().indexOf(phrase) : -1
  if (idx === -1) return clean.slice(0, maxChars).trimEnd() + '…'
  const start = Math.max(0, idx - Math.floor(maxChars / 3))
  const end = Math.min(clean.length, start + maxChars)
  return (
    (start > 0 ? '…' : '') +
    clean.slice(start, end).trim() +
    (end < clean.length ? '…' : '')
  )
}

export function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// True when a highlight quote already covers this chunk: the
// passage is already a Note (the highlight), which search weights
// above raw PDF text, so the chunk is suppressed rather than shown
// as a duplicate of it. Short quotes (a term, a name) do not
// suppress a whole chunk.
export function chunkCoveredByHighlight(chunk: string, quotes: string[]): boolean {
  const normalizedChunk = normalizeForMatch(chunk)
  if (!normalizedChunk) return false
  for (const quote of quotes) {
    const q = normalizeForMatch(quote)
    if (q.length < 40) continue
    if (normalizedChunk.includes(q) || q.includes(normalizedChunk)) return true
  }
  return false
}

export interface PdfChunkCandidate {
  id: string
  pdfId: string
  page: number
  // Keyword score, normalized 0..1 by the caller (phrase hits > 1).
  keyword: number
  // Cosine similarity to the query embedding, 0 when unavailable.
  semantic: number
}

export interface RankedPdfChunk extends PdfChunkCandidate {
  hybrid: number
  semanticOnly: boolean
}

// How unified search weighs the same hybrid relevance by kind.
// Weighting, not a partition: a strongly relevant PDF passage still
// surfaces above a weak note hit, but at equal relevance a note
// outranks raw PDF text, and a note that is an active highlight
// outranks both — highlighted material is what was deliberately
// marked, so it carries the most weight.
export const SEARCH_WEIGHTS = {
  highlightedNote: 1.25,
  note: 1,
  pdfPassage: 0.55,
} as const

export function weightedSearchScore(
  kind: keyof typeof SEARCH_WEIGHTS,
  hybrid: number
): number {
  return hybrid * SEARCH_WEIGHTS[kind]
}

// Rank PDF chunk candidates the same hybrid way notes are ranked
// (0.6 keyword + 0.4 semantic), then thin them out: best chunk per
// page, at most maxPerPdf pages from one file, so one long book
// cannot fill the results. This ranking orders passages among
// themselves; weightedSearchScore places them against notes.
export function rankPdfChunks(
  candidates: PdfChunkCandidate[],
  { limit = 10, maxPerPdf = 2, minHybrid = 0.15 } = {}
): RankedPdfChunk[] {
  const byId = new Map<string, RankedPdfChunk>()
  for (const c of candidates) {
    const hybrid = 0.6 * Math.min(c.keyword, 1) + 0.4 * Math.max(c.semantic, 0)
    const prev = byId.get(c.id)
    if (!prev || hybrid > prev.hybrid) {
      byId.set(c.id, { ...c, hybrid, semanticOnly: c.semantic > 0 && c.keyword === 0 })
    }
  }
  const ranked = [...byId.values()]
    .filter((c) => c.hybrid >= minHybrid)
    .sort((a, b) => b.hybrid - a.hybrid)

  const seenPages = new Set<string>()
  const perPdf = new Map<string, number>()
  const out: RankedPdfChunk[] = []
  for (const c of ranked) {
    const pageKey = c.pdfId + ':' + c.page
    if (seenPages.has(pageKey)) continue
    if ((perPdf.get(c.pdfId) ?? 0) >= maxPerPdf) continue
    seenPages.add(pageKey)
    perPdf.set(c.pdfId, (perPdf.get(c.pdfId) ?? 0) + 1)
    out.push(c)
    if (out.length >= limit) break
  }
  return out
}
