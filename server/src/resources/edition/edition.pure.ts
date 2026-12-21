// Pure edition logic: no DB, no network, no Commonplace models.
// Feed parsing, dedupe, clustering, sections, AI validation, ranking, and layout all
// live here so they can be tested without Mongo (see
// server/test/edition.test.js). The service layer owns persistence.

export interface ParsedFeedItem {
  title: string
  url: string
  guid: string
  author: string | null
  publishedAt: Date | null
  summary: string
  content: string
}

export interface ParsedFeed {
  title: string | null
  items: ParsedFeedItem[]
}

export interface StoryItem {
  id: string
  feedId: string
  feedTitle: string
  folder: string | null
  sourceWeight: number // 0.5 background, 1 normal, 2 heavy
  /** Feed is must-read: keep until handled, carry across editions.
   *  Distinct from sourceWeight, which only nudges ranking. */
  mustRead?: boolean
  /** Edition date (YYYY-MM-DD) the story first appeared in. */
  firstEditionDate?: string | null
  /** Item ids folded into this one by dedupe/clustering. */
  memberIds?: string[]
  title: string
  url: string
  canonicalUrl: string
  author: string | null
  outlet: string | null
  publishedAt: Date | null
  summary: string
  markdown: string
  wordCount: number
  summaryOnly: boolean
}

export interface Story {
  /** Representative item id. */
  id: string
  item: StoryItem
  alsoCovered: Array<{ title: string; url: string; outlet: string | null }>
  clusterSize: number
  section: string
  /** AI topic label for the cluster, when grouped/assessed. */
  topic?: string | null
  /** 0-100: will this matter in a month or a year? Primary rank axis. */
  longTermImportance?: number
  longTermRationale?: string | null
  /** 0-100 heated/vitriolic language. AI-scored, fallback estimated.
   *  Ranking penalizes it (weights.vitriol); it never hides a story. */
  vitriol?: number
  /** Any member feed is must-read; cluster inherits the guarantee. */
  mustRead: boolean
  /** Read, dismissed, or saved to Read Later. Highlight/email do not count. */
  handled: boolean
  memberIds: string[]
  score: number
  breakdown: Record<string, number>
  reasons: string[]
}

export interface RankWeights {
  longTerm: number
  source: number
  cluster: number
  depth: number
  affinity: number
  freshness: number
  /** Multiplier on the vitriol penalty. 0 = tone ignored. */
  vitriol: number
}

export const DEFAULT_WEIGHTS: RankWeights = {
  longTerm: 1,
  source: 1,
  cluster: 1,
  depth: 1,
  affinity: 1,
  freshness: 1,
  vitriol: 1,
}

/** Stories kept per section; the rest go to also-in-feeds.
 *  Settings-tunable (settings.perSectionCap). Must-read bypasses it. */
export const DEFAULT_PER_SECTION_CAP = 10

/**
 * Fixed newspaper sections, in front-to-back order. This is the
 * primary sort after Still to read and the front page — not a
 * freeform theme list. AI assigns the section (feed folder is a
 * prior); deterministic keywords are the fallback.
 */
export const SECTIONS = [
  'Politics',
  'World',
  'Business',
  'Technology',
  'Science',
  'Culture',
  'Sports',
  'Local',
  'Essays',
] as const
export type Section = (typeof SECTIONS)[number]
export const DEFAULT_SECTION_ORDER: string[] = [...SECTIONS]

// --- text helpers ---------------------------------------------------

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘',
  rdquo: '”', ldquo: '“',
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
}

export function stripHtml(s: string): string {
  return decodeEntities(
    s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim()
}

const TRACKING = new Set([
  'fbclid', 'gclid', 'dclid', 'mc_cid', 'mc_eid', 'igshid', 'ref_src',
  'ref_url', '_ga', 'yclid', 'twclid', 'li_fat_id',
])

/** Canonical form for dedupe. Mirrors normalizeUrl in articleFetch. */
export function canonicalUrl(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, '')
  if (
    (url.protocol === 'http:' && url.port === '80') ||
    (url.protocol === 'https:' && url.port === '443')
  ) {
    url.port = ''
  }
  url.hash = ''
  url.username = ''
  url.password = ''
  const params = [...url.searchParams.entries()]
    .filter(
      ([k]) =>
        !k.toLowerCase().startsWith('utm_') && !TRACKING.has(k.toLowerCase())
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  url.search = ''
  for (const [k, v] of params) url.searchParams.append(k, v)
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '')
  return url.toString()
}

export function dekFrom(summary: string, markdown: string, max = 280): string {
  const source = stripHtml(summary) || stripHtml(markdown)
  if (source.length <= max) return source
  const cut = source.slice(0, max)
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf(' '))
  return (stop > 80 ? cut.slice(0, stop + 1) : cut).trim()
}

// --- feed parsing (RSS 2.0 + Atom, regex over well-formed XML) ------

function tagText(block: string, names: string[]): string | null {
  for (const name of names) {
    const m = block.match(
      new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')
    )
    if (m) {
      const text = stripHtml(m[1])
      if (text) return text
    }
  }
  return null
}

function tagRaw(block: string, names: string[]): string | null {
  for (const name of names) {
    const m = block.match(
      new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')
    )
    if (m) {
      const raw = m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim()
      if (raw) return raw
    }
  }
  return null
}

function atomLink(block: string): string | null {
  const links = [...block.matchAll(/<link\b([^>]*)\/?>/gi)]
  let fallback: string | null = null
  for (const [, attrs] of links) {
    const href = attrs.match(/href\s*=\s*"([^"]+)"/i)?.[1]
    if (!href) continue
    const rel = attrs.match(/rel\s*=\s*"([^"]+)"/i)?.[1]
    if (!rel || rel === 'alternate') return decodeEntities(href)
    fallback ??= decodeEntities(href)
  }
  return fallback
}

function parseDate(raw: string | null): Date | null {
  if (!raw) return null
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

export function parseFeedXml(xml: string): ParsedFeed {
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml)
  const head = xml.split(/<(?:item|entry)[\s>]/i)[0]
  const title = tagText(head, ['title'])
  const blocks = isAtom
    ? [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].map((m) => m[1])
    : [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((m) => m[1])

  const items: ParsedFeedItem[] = []
  for (const block of blocks) {
    const itemTitle = tagText(block, ['title'])
    const link = isAtom
      ? atomLink(block)
      : tagText(block, ['link']) ?? atomLink(block)
    if (!itemTitle || !link) continue
    const url = canonicalUrl(link)
    if (!url) continue
    const guid = tagText(block, ['guid', 'id']) ?? url
    const author =
      tagText(block, ['dc:creator', 'author', 'name']) ??
      tagText(block.match(/<author\b[^>]*>([\s\S]*?)<\/author>/i)?.[1] ?? '', [
        'name',
      ])
    const publishedAt = parseDate(
      tagText(block, ['pubDate', 'published', 'updated', 'dc:date'])
    )
    const summary = tagText(block, ['description', 'summary']) ?? ''
    const content =
      tagRaw(block, ['content:encoded', 'content']) ?? summary
    items.push({
      title: itemTitle,
      url,
      guid,
      author: author && author.length <= 120 ? author : null,
      publishedAt,
      summary,
      content,
    })
  }
  return { title, items }
}

// --- OPML ------------------------------------------------------------

export interface OpmlFeed {
  title: string
  xmlUrl: string
  htmlUrl: string | null
  folder: string | null
}

export function parseOpml(xml: string): OpmlFeed[] {
  const feeds: OpmlFeed[] = []
  // Walk outlines keeping a folder stack by nesting depth. OPML from
  // real readers is shallow: folders contain feed outlines.
  const tokenRe = /<outline\b([^>]*?)(\/?)>|<\/outline>/gi
  const stack: Array<string | null> = []
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(xml))) {
    if (m[0].startsWith('</')) {
      stack.pop()
      continue
    }
    const attrs = m[1]
    const attr = (name: string) =>
      attrs.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i'))?.[1] ?? null
    const xmlUrl = attr('xmlUrl')
    const label = decodeEntities(attr('text') ?? attr('title') ?? '')
    if (xmlUrl) {
      const canonical = canonicalUrl(decodeEntities(xmlUrl))
      if (canonical) {
        feeds.push({
          title: label || canonical,
          xmlUrl: canonical,
          htmlUrl: attr('htmlUrl') ? decodeEntities(attr('htmlUrl') as string) : null,
          folder: stack.filter(Boolean).at(-1) ?? null,
        })
      }
    }
    if (!m[2]) stack.push(xmlUrl ? null : label || null)
  }
  return feeds
}

const xmlEscape = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

export function buildOpml(feeds: OpmlFeed[]): string {
  const byFolder = new Map<string, OpmlFeed[]>()
  for (const f of feeds) {
    const key = f.folder ?? ''
    byFolder.set(key, [...(byFolder.get(key) ?? []), f])
  }
  const line = (f: OpmlFeed, indent: string) =>
    `${indent}<outline text="${xmlEscape(f.title)}" title="${xmlEscape(f.title)}" type="rss" xmlUrl="${xmlEscape(f.xmlUrl)}"${f.htmlUrl ? ` htmlUrl="${xmlEscape(f.htmlUrl)}"` : ''}/>`
  const body: string[] = []
  for (const [folder, list] of byFolder) {
    if (!folder) {
      body.push(...list.map((f) => line(f, '    ')))
    } else {
      body.push(`    <outline text="${xmlEscape(folder)}" title="${xmlEscape(folder)}">`)
      body.push(...list.map((f) => line(f, '      ')))
      body.push('    </outline>')
    }
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head><title>edition feeds</title></head>',
    '  <body>',
    ...body,
    '  </body>',
    '</opml>',
    '',
  ].join('\n')
}

// --- dedupe + clustering ---------------------------------------------

const STOP = new Set(
  'the a an and or of to in on for with as at by from is are was were be it its this that after before over under new says say'.split(' ')
)

export function titleTokens(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
  )
}

export function titleSimilarity(a: string, b: string): number {
  const ta = titleTokens(a)
  const tb = titleTokens(b)
  if (!ta.size || !tb.size) return 0
  let shared = 0
  for (const t of ta) if (tb.has(t)) shared++
  return shared / Math.min(ta.size, tb.size)
}

/** Exact duplicates: same canonical URL, or near-identical title from
 *  the same feed. Keeps the fullest copy. */
export function dedupeItems(items: StoryItem[]): StoryItem[] {
  const byKey = new Map<string, StoryItem>()
  for (const raw of items) {
    const item: StoryItem = {
      ...raw,
      memberIds: raw.memberIds ?? [raw.id],
    }
    const keys = [
      `url:${item.canonicalUrl}`,
      `title:${item.feedId}:${[...titleTokens(item.title)].sort().join(' ')}`,
    ]
    const existingKey = keys.find((k) => byKey.has(k))
    if (!existingKey) {
      for (const k of keys) byKey.set(k, item)
      continue
    }
    const existing = byKey.get(existingKey) as StoryItem
    const merged: StoryItem = {
      ...(item.wordCount > existing.wordCount ? item : existing),
      // A duplicate from a must-read feed makes the keeper must-read.
      mustRead: Boolean(existing.mustRead || item.mustRead),
      memberIds: [
        ...new Set([
          ...(existing.memberIds ?? [existing.id]),
          ...(item.memberIds ?? [item.id]),
        ]),
      ],
    }
    for (const [k, v] of byKey) if (v === existing) byKey.set(k, merged)
    for (const k of keys) byKey.set(k, merged)
  }
  return [...new Set(byKey.values())]
}

/** Same story across outlets: title similarity at or above the
 *  threshold, different feeds. Representative is the fullest text
 *  from the heaviest source. */
export function clusterItems(
  items: StoryItem[],
  threshold = 0.6
): Array<{
  item: StoryItem
  alsoCovered: Story['alsoCovered']
  mustRead: boolean
  memberIds: string[]
  members: StoryItem[]
  topic?: string | null
}> {
  const clusters: StoryItem[][] = []
  for (const item of items) {
    const home = clusters.find((c) =>
      c.some(
        (other) =>
          other.feedId !== item.feedId &&
          titleSimilarity(other.title, item.title) >= threshold
      )
    )
    if (home) home.push(item)
    else clusters.push([item])
  }
  return clusters.map((members) => {
    const sorted = [...members].sort(
      (a, b) =>
        b.wordCount * b.sourceWeight - a.wordCount * a.sourceWeight
    )
    const [item, ...rest] = sorted
    return {
      // Readable text stays the fullest version; the guarantee
      // inherits from any member feed.
      item: { ...item, mustRead: members.some((m) => m.mustRead) },
      mustRead: members.some((m) => m.mustRead),
      memberIds: [
        ...new Set(members.flatMap((m) => m.memberIds ?? [m.id])),
      ],
      members,
      alsoCovered: rest.map((r) => ({
        title: r.title,
        url: r.url,
        outlet: r.outlet ?? r.feedTitle,
      })),
    }
  })
}

// --- sections ----------------------------------------------------------
// Fixed taxonomy (SECTIONS above). AI assigns the section at build
// time with the feed folder as a prior; this deterministic path is
// the fallback when AI is unconfigured or fails, and the prior the
// service passes in.

const SECTION_KEYWORDS: Record<string, string[]> = {
  Politics: ['election', 'senate', 'congress', 'president', 'governor', 'legislature', 'campaign', 'vote', 'voters', 'policy', 'court', 'supreme court', 'democrat', 'republican'],
  World: ['war', 'minister', 'border', 'treaty', 'summit', 'ceasefire', 'refugees', 'diplomat'],
  Business: ['market', 'stocks', 'earnings', 'merger', 'bank', 'inflation', 'jobs report', 'revenue', 'investors', 'tariff'],
  Technology: ['software', 'chip', 'ai', 'computer', 'internet', 'app', 'data', 'phone', 'algorithm', 'semiconductor'],
  Science: ['study', 'research', 'climate', 'species', 'physics', 'vaccine', 'space', 'telescope', 'genome'],
  Culture: ['film', 'book', 'music', 'art', 'novel', 'theatre', 'theater', 'museum', 'album', 'poet'],
  Sports: ['game', 'season', 'league', 'coach', 'tournament', 'championship', 'goal', 'touchdown', 'playoffs', 'athlete'],
  Local: ['city council', 'county', 'school board', 'mayor', 'zoning', 'neighborhood'],
  Essays: ['essay', 'meditation', 'notes on', 'in praise', 'on the'],
}

/** Folder names people actually use, mapped to sections. */
const FOLDER_ALIASES: Record<string, string> = {
  pol: 'Politics', politics: 'Politics', gov: 'Politics', government: 'Politics',
  world: 'World', international: 'World', foreign: 'World',
  business: 'Business', biz: 'Business', economy: 'Business', finance: 'Business', markets: 'Business',
  tech: 'Technology', technology: 'Technology', computing: 'Technology',
  science: 'Science', sci: 'Science',
  culture: 'Culture', arts: 'Culture', books: 'Culture', film: 'Culture', music: 'Culture',
  sports: 'Sports', sport: 'Sports',
  local: 'Local', city: 'Local', regional: 'Local',
  essays: 'Essays', essay: 'Essays', longform: 'Essays', 'long form': 'Essays',
}

export function sectionForFolder(folder: string | null | undefined): string | null {
  if (!folder) return null
  return FOLDER_ALIASES[folder.trim().toLowerCase()] ?? null
}

export function isSection(v: unknown): v is string {
  return typeof v === 'string' && (SECTIONS as readonly string[]).includes(v)
}

/** Deterministic section: feed folder prior first, then learned
 *  feed/author lean (from user reassignments), then keywords.
 *  No signal at all lands in World, the general-news section. */
export function assignSection(
  item: StoryItem,
  learned: Record<string, string> = {}
): string {
  const folder = sectionForFolder(item.folder)
  if (folder) return folder
  const lean =
    learned[`feed:${item.feedId}`] ??
    (item.author ? learned[`author:${item.author.toLowerCase()}`] : undefined)
  if (lean && isSection(lean)) return lean
  const haystack = ` ${item.title} ${item.summary} `.toLowerCase()
  let best: string | null = null
  let bestHits = 0
  for (const section of SECTIONS) {
    const hits = SECTION_KEYWORDS[section].filter((w) =>
      haystack.includes(w)
    ).length
    if (hits > bestHits) {
      best = section
      bestHits = hits
    }
  }
  return best ?? 'World'
}


// --- AI grouping + assessment (validation is pure) ---------------------
// The service asks the model, once per chunk at build time, to
// group similar stories and assess each one (section, long-term
// importance, topic). Nothing the model returns is trusted raw:
// ids are checked against the input, groups are capped and
// de-overlapped, scores clamped, sections checked against the
// fixed list. Deterministic clustering + fallback scoring publish
// the edition whenever AI is unconfigured, fails, or times out.

export const AI_GROUP_MAX = 8
export const AI_CHUNK_SIZE = 50

export interface AiGroup {
  ids: string[]
  topic: string | null
}

export interface AiAssessment {
  id: string
  section: string | null
  longTermImportance: number | null
  /** 0-100 heated/vitriolic language, alongside long-term. */
  vitriol: number | null
  rationale: string | null
  topic: string | null
}

/** A 0-100 AI score, clamped and rounded; anything else is absent
 *  (null), and the deterministic fallback fills it in later. */
export function clampAiScore(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.round(Math.max(0, Math.min(100, v)))
    : null
}

const cleanLabel = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null

/** Validate model groups: only ids from the input, each id in at
 *  most one group (first wins), groups of 2..AI_GROUP_MAX. */
export function validateAiGroups(
  raw: unknown,
  validIds: Set<string>
): AiGroup[] {
  if (!Array.isArray(raw)) return []
  const used = new Set<string>()
  const groups: AiGroup[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const r = entry as Record<string, unknown>
    const rawIds = Array.isArray(r.ids) ? r.ids : []
    const ids: string[] = []
    for (const id of rawIds) {
      if (typeof id !== 'string') continue
      if (!validIds.has(id) || used.has(id) || ids.includes(id)) continue
      ids.push(id)
      if (ids.length >= AI_GROUP_MAX) break
    }
    if (ids.length < 2) continue
    for (const id of ids) used.add(id)
    groups.push({ ids, topic: cleanLabel(r.topic, 80) })
  }
  return groups
}

export function validateAiAssessments(
  raw: unknown,
  validIds: Set<string>
): Map<string, AiAssessment> {
  const out = new Map<string, AiAssessment>()
  if (!Array.isArray(raw)) return out
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const r = entry as Record<string, unknown>
    if (typeof r.id !== 'string' || !validIds.has(r.id) || out.has(r.id)) {
      continue
    }
    out.set(r.id, {
      id: r.id,
      section: isSection(r.section) ? r.section : null,
      longTermImportance: clampAiScore(r.longTermImportance),
      vitriol: clampAiScore(r.vitriol),
      rationale: cleanLabel(r.rationale, 160),
      topic: cleanLabel(r.topic, 80),
    })
  }
  return out
}

/** The assessment a merged (dedupe/cluster/AI-group) story carries.
 *  The representative's own assessment wins field by field — its
 *  text is what the reader sees. Fields it lacks fill from the
 *  members: strongest long-term score, and the most heated vitriol,
 *  so a vitriolic angle folded into the cluster is not hidden by a
 *  calm representative that simply was not assessed. */
export function mergeAiAssessments(
  assessments: AiAssessment[],
  representativeId: string
): AiAssessment | null {
  if (!assessments.length) return null
  const rep = assessments.find((a) => a.id === representativeId)
  const strongest = [...assessments].sort(
    (a, b) => (b.longTermImportance ?? -1) - (a.longTermImportance ?? -1)
  )[0]
  const mostHeated = [...assessments].sort(
    (a, b) => (b.vitriol ?? -1) - (a.vitriol ?? -1)
  )[0]
  return {
    id: representativeId,
    section: rep?.section ?? strongest.section,
    longTermImportance:
      rep?.longTermImportance ?? strongest.longTermImportance,
    vitriol: rep?.vitriol ?? mostHeated.vitriol,
    rationale: rep?.rationale ?? strongest.rationale,
    topic: rep?.topic ?? strongest.topic,
  }
}

export interface Cluster {
  item: StoryItem
  alsoCovered: Story['alsoCovered']
  mustRead: boolean
  memberIds: string[]
  members: StoryItem[]
  topic?: string | null
}

/** Merge deterministic clusters the AI grouped as the same event /
 *  topic. Representative is the fullest text from the heaviest
 *  source; the rest become "also covered by". Must-read inherits
 *  from any member, as with deterministic clustering. */
export function applyAiGroups(
  clusters: Cluster[],
  groups: AiGroup[]
): Cluster[] {
  if (!groups.length) return clusters
  const byId = new Map(clusters.map((c) => [c.item.id, c]))
  const grouped = new Set<string>()
  const merged: Cluster[] = []
  for (const group of groups) {
    const parts = group.ids
      .map((id) => byId.get(id))
      .filter((c): c is Cluster => Boolean(c) && !grouped.has(c!.item.id))
    if (parts.length < 2) continue
    for (const part of parts) grouped.add(part.item.id)
    const members = parts.flatMap((c) => c.members)
    const sorted = [...members].sort(
      (a, b) => b.wordCount * b.sourceWeight - a.wordCount * a.sourceWeight
    )
    const [rep, ...rest] = sorted
    merged.push({
      item: { ...rep, mustRead: members.some((m) => m.mustRead) },
      mustRead: members.some((m) => m.mustRead),
      memberIds: [...new Set(members.flatMap((m) => m.memberIds ?? [m.id]))],
      members,
      topic: group.topic,
      alsoCovered: rest.map((r) => ({
        title: r.title,
        url: r.url,
        outlet: r.outlet ?? r.feedTitle,
      })),
    })
  }
  return [...merged, ...clusters.filter((c) => !grouped.has(c.item.id))]
}

export function chunk<T>(list: T[], size = AI_CHUNK_SIZE): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

// --- long-term importance fallback -------------------------------------
// When AI is unavailable the score is estimated from signals on
// hand. It is deliberately coarse: depth, multi-outlet coverage,
// and source weight lift it; a sports result or score line — the
// canonical ephemeral story — drops it unless it is a championship
// or record. AI scores replace this whenever they exist.

const EPHEMERAL_SPORTS =
  /\b(score|scores|beat|beats|defeat|defeats|win over|loss to|recap|box score|standings|injury report|trade rumor)\b/i
const LASTING_SPORTS =
  /\b(championship|title|record|retire|retirement|hall of fame|dynasty|olympic)\b/i

export function fallbackLongTermImportance(story: {
  item: StoryItem
  clusterSize: number
  section: string
}): number {
  const { item } = story
  let score = 35
  score += Math.min(25, Math.max(0, Math.log10(item.wordCount + 10) - 2) * 18)
  score += Math.min(18, (story.clusterSize - 1) * 6)
  score += item.sourceWeight >= 2 ? 8 : item.sourceWeight <= 0.5 ? -6 : 0
  if (item.summaryOnly) score -= 8
  if (story.section === 'Essays' || story.section === 'Science') score += 8
  if (story.section === 'Sports') {
    const text = `${item.title} ${item.summary}`
    if (EPHEMERAL_SPORTS.test(text) && !LASTING_SPORTS.test(text)) score -= 30
    else if (LASTING_SPORTS.test(text)) score += 15
    else score -= 10
  }
  return Math.round(Math.max(0, Math.min(100, score)))
}

// --- vitriol fallback ----------------------------------------------------
// When AI is unavailable, tone is estimated from the title + summary
// (the same text the AI sees): loaded words, shouting caps, and
// exclamation. Deliberately modest — ordinary news stays low, only
// stacked signals climb, and it caps below a true rant. AI scores
// replace this whenever they exist.

const LOADED_WORDS =
  /\b(corrupt|stupid|idiotic|idiot|disgrace(?:ful)?|outrage(?:ous)?|shameful|traitor|evil|insane|pathetic|disgusting|liar|lying|fraud|scam|humiliat\w*|furious|despicable|vile|moron\w*|thug\w*|inhuman|barbaric|deranged|lunatic\w*)\b/gi
const POINTED_WORDS =
  /\b(slams?|blasts?|rips?|destroys?|crushes?|annihilat\w*|meltdown|fury|rage|rant|hypocri\w*)\b/gi

export function fallbackVitriol(item: {
  title: string
  summary: string
}): number {
  const text = `${item.title} ${item.summary}`
  let score = 5
  const loaded = text.match(LOADED_WORDS)?.length ?? 0
  const pointed = text.match(POINTED_WORDS)?.length ?? 0
  score += Math.min(45, loaded * 11)
  score += Math.min(15, pointed * 5)
  score += Math.min(18, (text.match(/!/g)?.length ?? 0) * 6)
  // Shouting: share of 3+ letter words that are all caps. A lone
  // acronym (NASA, Senate bill S. 1234) must not read as a rant.
  const words = text.match(/[A-Za-z]{3,}/g) ?? []
  const caps = words.filter((w) => w === w.toUpperCase()).length
  if (caps >= 2 && words.length) {
    score += Math.min(25, (caps / words.length) * 40)
  }
  return Math.round(Math.max(0, Math.min(85, score)))
}

// --- feedback affinity ---------------------------------------------------
// Thumbs up/down (and the older save/email/highlight/dismiss
// signals) become affinity per feed, author, section, and AI topic.
// Effects decay with a 90-day half-life so taste can change, and
// are squashed to -1..1. Feedback applies from the next edition;
// today's frozen layout never reorders. It can sink an ephemeral
// story but never hides a must-read one — the guarantee is in
// layoutEdition, upstream of score.

export interface FeedbackTarget {
  key: string
  weight: number
}

/** What a thumbs up/down on this story teaches. Lead feed/author
 *  count full; cluster member feeds/authors count half, so one
 *  story does not fully credit or blame every outlet that covered
 *  it. Section and topic count full. */
export function feedbackTargets(story: {
  item: StoryItem
  members?: StoryItem[]
  section: string
  topic?: string | null
}): FeedbackTarget[] {
  const targets = new Map<string, number>()
  const add = (key: string, weight: number) =>
    targets.set(key, Math.max(targets.get(key) ?? 0, weight))
  add(`feed:${story.item.feedId}`, 1)
  if (story.item.author) add(`author:${story.item.author.toLowerCase()}`, 1)
  for (const member of story.members ?? []) {
    if (member.id === story.item.id) continue
    add(`feed:${member.feedId}`, 0.5)
    if (member.author) add(`author:${member.author.toLowerCase()}`, 0.5)
  }
  add(`section:${story.section}`, 1)
  if (story.topic) add(`topic:${story.topic.toLowerCase()}`, 1)
  return [...targets].map(([key, weight]) => ({ key, weight }))
}

export interface AffinityEvent {
  targets: FeedbackTarget[]
  /** +1 liked/saved, -1 disliked/dismissed; fractional allowed. */
  value: number
  at: Date
}

export const AFFINITY_HALF_LIFE_DAYS = 90

export function decayFactor(at: Date, now: Date): number {
  const days = Math.max(0, (now.getTime() - at.getTime()) / 86_400_000)
  return Math.pow(0.5, days / AFFINITY_HALF_LIFE_DAYS)
}

/** Raw decayed sums per key (for the settings inspect view). */
export function affinitySums(
  events: AffinityEvent[],
  now: Date
): Record<string, number> {
  const raw: Record<string, number> = {}
  for (const event of events) {
    const decayed = event.value * decayFactor(event.at, now)
    if (!decayed) continue
    for (const target of event.targets) {
      raw[target.key] = (raw[target.key] ?? 0) + decayed * target.weight
    }
  }
  return raw
}

export function computeAffinityFromEvents(
  events: AffinityEvent[],
  now: Date
): Affinity {
  const affinity: Affinity = {}
  for (const [key, value] of Object.entries(affinitySums(events, now))) {
    affinity[key] = Math.tanh(value / 3)
  }
  return affinity
}

// --- ranking -----------------------------------------------------------

export interface Affinity {
  /** -1..1 per key: feed:<id>, author:<lower>, section:<name>, topic:<lower> */
  [key: string]: number
}

export function scoreStory(
  story: Omit<Story, 'score' | 'breakdown' | 'reasons'>,
  opts: {
    now: Date
    weights?: RankWeights
    affinity?: Affinity
  }
): Story {
  const w = { ...DEFAULT_WEIGHTS, ...(opts.weights ?? {}) }
  const item = story.item
  const reasons: string[] = []

  // Primary axis: long-term importance (AI-scored 0-100, fallback
  // estimated). Blend at default weights, max points: longTerm 7,
  // cluster 1.8, source 1.58, depth 1.5, affinity 1.5, freshness
  // 0.5, vitriol -2.5 — long-term is roughly half the score, so
  // breaking news still surfaces when coverage/source/depth all
  // push the same way, but a routine update does not outrank a
  // lasting story, and a heated one pays for its tone
  // (settings.vitriolWeight scales the penalty; 0 ignores tone).
  const longTermImportance =
    story.longTermImportance ??
    fallbackLongTermImportance({
      item,
      clusterSize: story.clusterSize,
      section: story.section,
    })
  const longTerm = (longTermImportance / 100) * 7
  if (story.longTermRationale) reasons.push(story.longTermRationale)
  reasons.push(`long-term importance ${longTermImportance}/100`)

  const vitriol = story.vitriol ?? fallbackVitriol(item)
  if (vitriol >= 30) reasons.push(`heated tone (vitriol ${vitriol}/100)`)

  const source = Math.log2(item.sourceWeight + 1) // 0.58 / 1 / 1.58
  if (item.sourceWeight >= 2) reasons.push('heavy source')
  if (item.sourceWeight <= 0.5) reasons.push('background source')

  const cluster = Math.min(3, story.clusterSize - 1) * 0.6
  if (story.clusterSize > 1) {
    reasons.push(`covered by ${story.clusterSize} outlets`)
  }

  const depth = Math.min(1.5, Math.log10(item.wordCount + 10) - 1)
  if (item.wordCount >= 1200) reasons.push('long-form')
  if (item.summaryOnly) reasons.push('summary only')

  const aff = opts.affinity ?? {}
  const affinityRaw =
    (aff[`feed:${item.feedId}`] ?? 0) +
    (item.author ? (aff[`author:${item.author.toLowerCase()}`] ?? 0) : 0) +
    (aff[`section:${story.section}`] ?? 0) +
    (story.topic ? (aff[`topic:${story.topic.toLowerCase()}`] ?? 0) : 0)
  const affinity = Math.max(-1.5, Math.min(1.5, affinityRaw))
  if (affinity > 0.3) reasons.push('you rate this kind of thing up')
  if (affinity < -0.3) reasons.push('you rate this kind of thing down')

  const ageHours = item.publishedAt
    ? Math.max(0, (opts.now.getTime() - item.publishedAt.getTime()) / 3_600_000)
    : 24
  const freshness = Math.max(0, 1 - ageHours / 48)

  const breakdown = {
    longTerm: longTerm * w.longTerm,
    source: source * w.source,
    cluster: cluster * w.cluster,
    depth: depth * w.depth,
    affinity: affinity * w.affinity,
    freshness: freshness * 0.5 * w.freshness,
    vitriol: vitriol ? -(vitriol / 100) * 2.5 * w.vitriol : 0,
  }
  const score = Object.values(breakdown).reduce((a, b) => a + b, 0)
  return { ...story, longTermImportance, vitriol, score, breakdown, reasons }
}

// --- layout --------------------------------------------------------------

export interface EditionLayout {
  /** Unhandled must-read stories, oldest first. Outside the
   *  per-section cap. */
  stillToRead: Story[]
  frontLead: Story | null
  frontSecondary: Story[]
  frontBriefs: Story[]
  sections: Array<{ section: string; lead: Story | null; stories: Story[] }>
  alsoInFeeds: Story[]
  total: number
}

/** Frozen layout: top N per section (default 10), front page drawn
 *  from those section winners with diversity caps, then sections in
 *  fixed newspaper order (opts.sectionOrder); everything past a
 *  section's cap is demoted to also-in-feeds. Every story in the
 *  edition appears exactly once in the layout (front page stories
 *  are not repeated in their section). */
export function layoutEdition(
  stories: Story[],
  opts: {
    perSectionCap?: number
    sectionOrder?: string[]
    yesterdayLeadSection?: string | null
  } = {}
): EditionLayout {
  const perSectionCap = Math.max(
    1,
    Math.floor(opts.perSectionCap ?? DEFAULT_PER_SECTION_CAP)
  )
  // Must-read is a guarantee, not a score boost: unhandled must-read
  // stories (today's fresh ones included) live only in Still to
  // read, oldest first, never capped, capped-out, or demoted — the
  // per-section cap below never sees them.
  const stillToRead = selectStillToRead(stories)
  const stillIds = new Set(stillToRead.map((s) => s.id))
  const ranked = stories
    .filter((s) => !stillIds.has(s.id))
    .sort((a, b) => b.score - a.score)
  const perSection = new Map<string, number>()
  const inEdition: Story[] = []
  const alsoInFeeds: Story[] = []
  for (const s of ranked) {
    const kept = perSection.get(s.section) ?? 0
    if (kept < perSectionCap) {
      inEdition.push(s)
      perSection.set(s.section, kept + 1)
    } else {
      alsoInFeeds.push(s)
    }
  }

  // Lead: top story, unless yesterday's lead section repeats and the
  // runner-up from another section is within 15% — rotate the lead.
  let lead: Story | null = inEdition[0] ?? null
  if (lead && opts.yesterdayLeadSection === lead.section) {
    const alt = inEdition.find((s) => s.section !== lead?.section)
    if (alt && alt.score >= lead.score * 0.85) lead = alt
  }

  const used = new Set<string>(lead ? [lead.id] : [])
  const sectionCount = new Map<string, number>(lead ? [[lead.section, 1]] : [])
  const feedCount = new Map<string, number>(
    lead ? [[lead.item.feedId, 1]] : []
  )
  const take = (limit: number, maxPerSection: number, maxPerFeed: number) => {
    const picked: Story[] = []
    for (const s of inEdition) {
      if (picked.length >= limit) break
      if (used.has(s.id)) continue
      if ((sectionCount.get(s.section) ?? 0) >= maxPerSection) continue
      if ((feedCount.get(s.item.feedId) ?? 0) >= maxPerFeed) continue
      picked.push(s)
      used.add(s.id)
      sectionCount.set(s.section, (sectionCount.get(s.section) ?? 0) + 1)
      feedCount.set(s.item.feedId, (feedCount.get(s.item.feedId) ?? 0) + 1)
    }
    return picked
  }

  const frontSecondary = take(4, 2, 2)
  const frontBriefs = take(6, 3, 2)

  // Fixed newspaper order; unknown names in a custom order are
  // dropped, missing sections appended in canonical order so no
  // story loses its section. Empty sections are omitted. Within a
  // section, inEdition order is score order — long-term first.
  const order = [
    ...(opts.sectionOrder ?? []).filter(isSection),
    ...SECTIONS.filter((s) => !(opts.sectionOrder ?? []).includes(s)),
  ]
  const sections = [...new Set(order)]
    .map((section) => {
      const rest = inEdition.filter(
        (s) => s.section === section && !used.has(s.id)
      )
      return { section, lead: rest[0] ?? null, stories: rest.slice(1) }
    })
    .filter((s) => s.lead)

  return {
    stillToRead,
    frontLead: lead,
    frontSecondary,
    frontBriefs,
    sections,
    alsoInFeeds,
    total: inEdition.length,
  }
}

/** Handled = read, dismissed, or saved to Read Later. Highlighting
 *  alone does not clear a must-read story (you may highlight and
 *  still owe the read), and neither does opening the email compose
 *  window. */
export function isHandled(state: {
  readAt?: unknown
  dismissedAt?: unknown
  readLaterAt?: unknown
}): boolean {
  return Boolean(state.readAt || state.dismissedAt || state.readLaterAt)
}

const storyAgeKey = (s: Story): string =>
  s.item.firstEditionDate ??
  (s.item.publishedAt ? editionDateKey(s.item.publishedAt) : '9999-12-31')

/** The Still to read block: every unhandled must-read story, debt
 *  order (oldest first), never importance order. */
export function selectStillToRead(stories: Story[]): Story[] {
  return stories
    .filter((s) => s.mustRead && !s.handled)
    .sort((a, b) => storyAgeKey(a).localeCompare(storyAgeKey(b)))
}

/** Age label for a carried story: today / from yesterday / from
 *  Tuesday (within the week) / N days old. */
export function ageLabel(
  firstEditionDate: string | null | undefined,
  editionDate: string
): string {
  if (!firstEditionDate || firstEditionDate >= editionDate) return 'today'
  const first = new Date(firstEditionDate + 'T12:00:00')
  const now = new Date(editionDate + 'T12:00:00')
  const days = Math.round((now.getTime() - first.getTime()) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'from yesterday'
  if (days < 7) {
    return (
      'from ' +
      first.toLocaleDateString('en-US', { weekday: 'long' })
    )
  }
  return `${days} days old`
}

/** Progress line accounting for both kinds of story. */
export function editionProgress(
  lookedAt: number,
  total: number,
  stillToRead: number
): string {
  const still =
    stillToRead > 0 ? ` · ${stillToRead} still to read` : ''
  if (total > 0 && lookedAt >= total) {
    return `That's today's edition${still}.`
  }
  return `Looked at ${lookedAt} of ${total}${still}.`
}

/** Local calendar date key, YYYY-MM-DD. */
export function editionDateKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// --- publish days: weekdays, non-holiday (John, 2026-12-21) -------
// "Only publish weekdays non holiday." The scheduled fetch/publish
// runs only on publishDays (JS weekday numbers, 0 = Sunday ..
// 6 = Saturday; default Mon-Fri), skipping US federal holidays
// when skipHolidays is on (default). No weekend/holiday edition;
// must-read carryover and unplaced ephemeral items accumulate into
// the next published edition. Manual fetch-now ignores this and
// works any day.

export const DEFAULT_PUBLISH_DAYS = [1, 2, 3, 4, 5]

export interface PublishSchedule {
  /** JS weekday numbers (0 = Sunday .. 6 = Saturday). */
  publishDays: number[]
  skipHolidays: boolean
}

/** Settings as stored may predate these fields (undefined =
 *  default); an explicitly stored empty publishDays stays empty. */
export function resolvePublishSchedule(
  settings?: {
    publishDays?: unknown
    skipHolidays?: unknown
  } | null
): PublishSchedule {
  let publishDays = [...DEFAULT_PUBLISH_DAYS]
  if (Array.isArray(settings?.publishDays)) {
    publishDays = [
      ...new Set(
        settings.publishDays.filter(
          (d): d is number =>
            Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6
        )
      ),
    ].sort((a, b) => a - b)
  }
  return {
    publishDays,
    skipHolidays: settings?.skipHolidays !== false,
  }
}

export interface FederalHoliday {
  name: string
  /** Actual calendar date, YYYY-MM-DD. */
  date: string
  /** Federal observed date: fixed-date holidays falling on
   *  Saturday are observed the Friday before, on Sunday the
   *  Monday after; otherwise the date itself. */
  observedDate: string
}

const dateKeyUTC = (y: number, m: number, d: number): string => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${y}-${pad(m)}-${pad(d)}`
}

const parseDateKeyUTC = (dateKey: string): Date =>
  new Date(dateKey + 'T12:00:00Z')

const shiftDateKey = (dateKey: string, days: number): string => {
  const d = parseDateKeyUTC(dateKey)
  d.setUTCDate(d.getUTCDate() + days)
  return dateKeyUTC(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())
}

/** The n-th `weekday` (0 = Sunday) of a month, as a date key. */
function nthWeekdayOfMonth(
  year: number,
  month: number,
  weekday: number,
  n: number
): string {
  const first = new Date(Date.UTC(year, month - 1, 1, 12))
  const offset = (weekday - first.getUTCDay() + 7) % 7
  return dateKeyUTC(year, month, 1 + offset + (n - 1) * 7)
}

function lastWeekdayOfMonth(
  year: number,
  month: number,
  weekday: number
): string {
  const last = new Date(Date.UTC(year, month, 0, 12))
  const offset = (last.getUTCDay() - weekday + 7) % 7
  return dateKeyUTC(year, month, last.getUTCDate() - offset)
}

/** US federal holidays for a year, computed from the rules (no
 *  per-year table): fixed dates plus nth/last-weekday rules. */
export function federalHolidays(year: number): FederalHoliday[] {
  const fixed = (name: string, month: number, day: number): FederalHoliday => {
    const date = dateKeyUTC(year, month, day)
    const weekday = parseDateKeyUTC(date).getUTCDay()
    const observedDate =
      weekday === 6
        ? shiftDateKey(date, -1)
        : weekday === 0
          ? shiftDateKey(date, 1)
          : date
    return { name, date, observedDate }
  }
  const ruled = (name: string, date: string): FederalHoliday => ({
    name,
    date,
    observedDate: date,
  })
  return [
    fixed("New Year's Day", 1, 1),
    ruled('Martin Luther King Jr. Day', nthWeekdayOfMonth(year, 1, 1, 3)),
    ruled("Washington's Birthday", nthWeekdayOfMonth(year, 2, 1, 3)),
    ruled('Memorial Day', lastWeekdayOfMonth(year, 5, 1)),
    fixed('Juneteenth National Independence Day', 6, 19),
    fixed('Independence Day', 7, 4),
    ruled('Labor Day', nthWeekdayOfMonth(year, 9, 1, 1)),
    ruled('Columbus Day', nthWeekdayOfMonth(year, 10, 1, 2)),
    fixed('Veterans Day', 11, 11),
    ruled('Thanksgiving Day', nthWeekdayOfMonth(year, 11, 4, 4)),
    fixed('Christmas Day', 12, 25),
  ]
}

/** Holiday name when a date key is a federal holiday's actual or
 *  observed date, else null. Both count: the observed Friday/
 *  Monday is skipped, and the holiday itself never publishes even
 *  if weekend days are enabled. Checks next year's list too, for
 *  a Saturday Jan 1 observed on Dec 31 of this year. */
export function federalHolidayOn(dateKey: string): string | null {
  const year = Number(dateKey.slice(0, 4))
  for (const holiday of [
    ...federalHolidays(year),
    ...federalHolidays(year + 1),
  ]) {
    if (holiday.date === dateKey || holiday.observedDate === dateKey) {
      return holiday.name
    }
  }
  return null
}

/** Whether the scheduled fetch/publish runs on this date key. */
export function isPublishDay(
  dateKey: string,
  schedule?: Partial<PublishSchedule> | null
): boolean {
  const { publishDays, skipHolidays } = resolvePublishSchedule(
    schedule ?? undefined
  )
  if (!publishDays.includes(parseDateKeyUTC(dateKey).getUTCDay())) {
    return false
  }
  return !(skipHolidays && federalHolidayOn(dateKey))
}

/** First publish day after `dateKey` (or on/after it with
 *  inclusive), as a date key; null when publishDays is empty. */
export function nextPublishDay(
  dateKey: string,
  schedule?: Partial<PublishSchedule> | null,
  opts?: { inclusive?: boolean }
): string | null {
  const resolved = resolvePublishSchedule(schedule ?? undefined)
  if (!resolved.publishDays.length) return null
  for (let offset = opts?.inclusive ? 0 : 1; offset <= 370; offset++) {
    const candidate = shiftDateKey(dateKey, offset)
    if (isPublishDay(candidate, resolved)) return candidate
  }
  return null
}
