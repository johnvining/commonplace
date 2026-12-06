// Kindle notebook exports as structured clippings (#64).
//
// Two source shapes are accepted, because Kindle hands readers
// both: the Amazon "Notebook" HTML export (bookTitle / authors /
// sectionHeading / noteHeading / noteText divs) and the device's
// "My Clippings.txt" (`==========` separators). Parsing is pure
// and dependency-free — the HTML shape is a flat run of classed
// divs, so a targeted scan beats pulling in a DOM for it.

export type KindleEntryKind = 'highlight' | 'note' | 'bookmark'

export interface KindleEntry {
  kind: KindleEntryKind
  section: string
  page: string
  locationStart: number | null
  locationEnd: number | null
  text: string
}

export interface KindleBook {
  title: string
  authors: string[]
  entries: KindleEntry[]
}

export interface KindleClipping {
  text: string
  take: string
  page: string
  section: string
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  mdash: '—', ndash: '–', hellip: '…',
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return NAMED_ENTITIES[body] ?? whole
  })
}

function htmlToText(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n')
  return decodeEntities(withBreaks.replace(/<[^>]*>/g, ''))
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

function parseHeading(heading: string) {
  const kind: KindleEntryKind = /^\s*note\b/i.test(heading)
    ? 'note'
    : /^\s*bookmark\b/i.test(heading)
      ? 'bookmark'
      : 'highlight'
  const page = heading.match(/page\s+([0-9]+[a-z]*|[ivxlcdm]+)\b/i)?.[1] ?? ''
  const location = heading.match(/location\s+([0-9,]+)(?:\s*[-–]\s*([0-9,]+))?/i)
  const locationStart = location ? Number(location[1].replace(/,/g, '')) : null
  const locationEnd = location?.[2]
    ? Number(location[2].replace(/,/g, ''))
    : locationStart
  return { kind, page, locationStart, locationEnd }
}

const splitAuthors = (raw: string): string[] =>
  raw.split(/;|\n/).map((a) => a.trim()).filter(Boolean)

export function parseKindleNotebookHtml(html: string): KindleBook[] {
  const tokenRe =
    /<div[^>]*class="[^"]*\b(bookTitle|authors|sectionHeading|noteHeading|noteText)\b[^"]*"[^>]*>(.*?)<\/div>/gis
  const books: KindleBook[] = []
  let book: KindleBook | null = null
  let section = ''
  let pendingHeading: ReturnType<typeof parseHeading> | null = null

  for (const match of html.matchAll(tokenRe)) {
    const cls = match[1].toLowerCase()
    const text = htmlToText(match[2])
    if (cls === 'booktitle') {
      book = { title: text, authors: [], entries: [] }
      books.push(book)
      section = ''
      pendingHeading = null
    } else if (cls === 'authors') {
      if (book) book.authors = splitAuthors(text)
    } else if (cls === 'sectionheading') {
      section = text
    } else if (cls === 'noteheading') {
      pendingHeading = parseHeading(text)
    } else if (cls === 'notetext' && book && pendingHeading) {
      book.entries.push({ ...pendingHeading, section, text })
      pendingHeading = null
    }
  }
  return books.filter((b) => b.title || b.entries.length)
}

export function parseMyClippings(content: string): KindleBook[] {
  const books: KindleBook[] = []
  const byKey = new Map<string, KindleBook>()
  for (const block of content.split(/\r?\n==========\r?\n?/)) {
    const lines = block.split(/\r?\n/)
    const first = lines.findIndex((l) => l.trim())
    if (first < 0) continue
    const titleLine = lines[first].trim()
    const titleMatch = titleLine.match(/^(.*?)(?:\s*\(([^()]*)\)\s*)?$/)
    const title = (titleMatch?.[1] ?? titleLine).trim()
    const author = (titleMatch?.[2] ?? '').trim()
    const meta = lines.slice(first + 1).find((l) => l.trim().startsWith('- Your '))
    if (!meta) continue
    const heading = meta.trim().replace(/^-\s*Your\s+/i, '')
    const metaIndex = lines.indexOf(meta)
    const text = lines.slice(metaIndex + 1).join('\n').trim()
    const key = `${title.toLowerCase()}|${author.toLowerCase()}`
    let book = byKey.get(key)
    if (!book) {
      book = { title, authors: author ? [author] : [], entries: [] }
      byKey.set(key, book)
      books.push(book)
    }
    book.entries.push({ ...parseHeading(heading), section: '', text })
  }
  return books
}

export function parseKindleExport(content: string): KindleBook[] {
  if (/class="[^"]*\b(noteHeading|bookTitle)\b/i.test(content)) {
    return parseKindleNotebookHtml(content)
  }
  if (/^==========$/m.test(content)) return parseMyClippings(content)
  return []
}

const rangesTouch = (entry: KindleEntry, highlight: KindleEntry) => {
  if (entry.locationStart == null || highlight.locationStart == null) {
    return Boolean(entry.page && entry.page === highlight.page)
  }
  const start = entry.locationStart
  const end = entry.locationEnd ?? entry.locationStart
  const hStart = highlight.locationStart
  const hEnd = highlight.locationEnd ?? highlight.locationStart
  return start <= hEnd && end >= hStart
}

const pageLabel = (entry: KindleEntry) =>
  entry.page ||
  (entry.locationStart != null
    ? `Location ${entry.locationStart}${entry.locationEnd && entry.locationEnd !== entry.locationStart ? `-${entry.locationEnd}` : ''}`
    : '')

// Highlights become notes; a reader's own note that immediately
// follows its highlight (overlapping it, as Amazon exports them)
// becomes that note's take instead of a separate note.
export function groupKindleEntries(entries: KindleEntry[]): KindleClipping[] {
  const clippings: Array<KindleClipping & { source?: KindleEntry }> = []
  for (const entry of entries) {
    if (entry.kind === 'bookmark' || !entry.text) continue
    const last = clippings[clippings.length - 1]
    if (
      entry.kind === 'note' && last?.source?.kind === 'highlight' &&
      rangesTouch(entry, last.source)
    ) {
      last.take = last.take ? `${last.take}\n\n${entry.text}` : entry.text
      continue
    }
    clippings.push({
      text: entry.kind === 'highlight' ? entry.text : '',
      take: entry.kind === 'note' ? entry.text : '',
      page: pageLabel(entry),
      section: entry.section,
      source: entry,
    })
  }
  return clippings.map(({ source: _source, ...clipping }) => clipping)
}
