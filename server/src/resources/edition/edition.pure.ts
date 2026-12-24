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
  /** 'rss' feed item or 'intake' pseudo-feed item (scheduled-job
   *  POST). Ranking/placement treat them identically. */
  sourceKind?: 'rss' | 'intake'
  /** Feed translate toggle: displayed title/dek to English. */
  translate?: boolean
  /** Feed language label (e.g. German). */
  language?: string | null
  /** Intake sectionHint, already migrated to a fixed section. */
  sectionHint?: string | null
  /** Feed publication rate, items/day over recent history.
   *  Slow feeds get a small ranking bonus (see
   *  feedFrequencyBonus) so magazines are not buried by wires. */
  feedItemsPerDay?: number | null
}

export interface Story {
  /** Representative item id. */
  id: string
  item: StoryItem
  alsoCovered: Array<{
    title: string
    url: string
    outlet: string | null
    dek: string
  }>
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
  /** 0-100 strangeness, distinct from importance. Drives the
   *  Weird section only; never boosts normal ranking. */
  weirdness?: number
  /** 0-100 interestingness; primary axis for style/culture. */
  interestingness?: number
  /** English title/dek when translated for display. */
  translatedTitle?: string | null
  translatedDek?: string | null
  /** One line naming how grouped outlets frame the story
   *  differently, when they do. */
  disagreement?: string | null
  /** Prior edition date this story updates (developing story). */
  updateOfDate?: string | null
  updateTopic?: string | null
  /** 0-100 how much is new vs prior coverage; low novelty on an
   *  update is penalized in ranking. */
  novelty?: number
  /** Followed topic this story matched (capped ranking jump). */
  followedTopic?: string | null
  /** Correction/retraction of a story already read or saved:
   *  resurfaces once in Still to read. */
  correction?: boolean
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
export const DEFAULT_PER_SECTION_CAP = 12

/** Stories kept per feed across the whole edition; the rest go
 *  to also-in-feeds. Settings-tunable (settings.perFeedCap).
 *  Must-read bypasses it. Without this, one high-volume feed
 *  (e.g. a foreign wire publishing through the local night)
 *  can fill most of several sections. */
export const DEFAULT_PER_FEED_CAP = 4

/**
 * Fixed newspaper sections, in front-to-back order (John,
 * 2026-12-21). Science folds into Technology; sports lives inside
 * Arts and Culture; Weird is always last and is filled by
 * weirdness score, not by section assignment. This is the
 * primary sort after Still to read and the front page — not a
 * freeform theme list. AI assigns the section by topic (no feed
 * prior); deterministic keywords are the fallback.
 */
export const SECTIONS = [
  'Technology',
  'Business',
  'Politics',
  'World',
  'Local',
  'Arts and Culture',
  'Essays',
  'Weird',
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
  'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'mc_cid',
  'mc_eid', 'igshid', 'ref_src', 'ref_url', '_ga', 'yclid', 'twclid',
  'li_fat_id', 's_cid', 'vero_id', 'oly_anon_id', 'oly_enc_id',
  'mod', 'spm', 'scm', '_hsenc', '_hsmi', 'mkt_tok', 'rb_clickid',
  's_kwcid', 'ef_id', 'gclsrc', 'gad_source', 'sr_share', 'cmpid',
  'icid', 'ncid',
])
const TRACKING_PREFIXES = ['utm_', 'pk_', 'matomo_', 'piwik_', 'hsa_']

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
  if (url.port === '80' || url.port === '443') url.port = ''
  url.protocol = 'https:'
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, '')
  url.hash = ''
  url.username = ''
  url.password = ''
  const params = [...url.searchParams.entries()]
    .filter(
      ([k]) =>
        !TRACKING.has(k.toLowerCase()) &&
        !TRACKING_PREFIXES.some((p) => k.toLowerCase().startsWith(p))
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


// --- headline / byline cleanup (John, 2026-12-21) -------------------
// Feeds decorate: "Opinion | ...", "... - WSJ", "BY JANE DOE -
// AP National Writer", author "None noted." Strip decoration,
// never placeholders. Applied at ingest and again at display
// (serialize) so a frozen edition cleans without regenerating.

const HEADLINE_PREFIX = /^(opinion|editorial|analysis|commentary|live( updates?)?|breaking( news)?|watch|video|podcast|review|news|exclusive|update|corrected|obituary|technology|business|politics|world|local|arts( and culture)?|essays?|sports|culture|science|health|economy|markets)\s*(\||:|—|–|-)\s+/i
const KNOWN_SUFFIX = /\s*(\||—|–|-)\s*(the wall street journal|wsj(\.com)?|the washington post|washington post|barron'?s|marketwatch|the new york times|nyt|associated press|ap news|reuters|cnn|bbc( news)?|npr|the guardian|bloomberg|axios|politico|the atlantic|new york magazine|vox|reason(\.com)?|the new republic|boston review|the new atlantis|isthmus|the cap times|wisconsin state journal|channel 3000|wkow|wort|wisconsin examiner|wisconsin watch|wisconsin public radio|wpr|arts (&|and) letters daily|daily nous|works in progress|rest of world|public domain review|jstor daily|smithsonian( magazine)?|lapham'?s quarterly|not even past|madison365)\.?$/i

export function cleanHeadline(title: string, outlet?: string | null): string {
  let t = (title ?? '').replace(/\s+/g, ' ').trim()
  for (let i = 0; i < 3; i++) {
    const next = t.replace(HEADLINE_PREFIX, '')
    if (next === t) break
    t = next.trim()
  }
  if (outlet) {
    const esc = outlet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    t = t.replace(new RegExp(`\\s*(\\||—|–|-)\\s*${esc}\\.?$`, 'i'), '').trim()
  }
  t = t.replace(KNOWN_SUFFIX, '').trim()
  return t || (title ?? '').trim()
}

const PLACEHOLDER = /^(none( noted)?|unknown|anonymous|no author|not (available|specified)|n\/?a|staff( reports?)?|wire reports?|contributed reporting)\.?$/i
const ROLE_SUFFIX = /\s*[-—–,]\s*(ap\s+)?(national|senior|staff|chief|deputy|associate|contributing|special)?\s*(writer|reporter|correspondent|editor|columnist|critic|analyst|contributor|journalist)s?(\s+for\s+.+)?$/i

function titleCaseName(name: string): string {
  return name.split(/\s+/).map((w) =>
    w.split('-').map((part) => {
      if (/^[A-Z]\.?$/.test(part)) return part[0] + '.'
      const mc = part.match(/^(Mc|Mac)([A-Z]+)$/)
      if (mc) return mc[1] + mc[2][0] + mc[2].slice(1).toLowerCase()
      if (/^O'[A-Z]+$/.test(part)) return "O'" + part[2] + part.slice(3).toLowerCase()
      return part[0] + part.slice(1).toLowerCase()
    }).join('-')
  ).join(' ')
}

export function cleanAuthorName(author: string | null | undefined): string | null {
  if (!author) return null
  let a = author.replace(/\s+/g, ' ').trim()
    .replace(/^(by|byline)\s*[:\-]?\s+/i, '')
    .replace(/\s*\([^)]*@[^)]*\)\s*$/, '')
    .replace(/\s*<[^>]*@[^>]*>\s*$/, '')
    .trim()
  if (!a || PLACEHOLDER.test(a)) return null
  a = a.replace(ROLE_SUFFIX, '').trim().replace(/,$/, '')
  if (!a || PLACEHOLDER.test(a)) return null
  // All-caps bylines ("HILLEL ITALIE") get proper case; mixed
  // case is the author's own styling, leave it.
  if (a === a.toUpperCase() && /[A-Z]{2}/.test(a)) a = titleCaseName(a)
  return a
}

/** Dek/summary placeholder ("None noted.") -> empty, never shown. */
export function cleanDek(dek: string | null | undefined): string {
  const d = (dek ?? '').trim()
  return PLACEHOLDER.test(d) ? '' : d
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
    const encoded = tagRaw(block, ['content:encoded', 'content'])
    // Full-article feeds carry the body in content:encoded; some
    // feeds put a shorter teaser there than in description, so
    // keep whichever carries more text.
    const content =
      encoded && encoded.length >= summary.length ? encoded : summary
    items.push({
      title: cleanHeadline(itemTitle),
      url,
      guid,
      author: cleanAuthorName(author && author.length <= 120 ? author : null),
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
}

export function parseOpml(xml: string): OpmlFeed[] {
  const feeds: OpmlFeed[] = []
  // Feeds have no folder (John, 2026-12-21): OPML nesting is
  // ignored on import, export is flat.
  const tokenRe = /<outline\b([^>]*?)(\/?)>|<\/outline>/gi
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(xml))) {
    if (m[0].startsWith('</')) continue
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
        })
      }
    }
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
  const line = (f: OpmlFeed) =>
    `    <outline text="${xmlEscape(f.title)}" title="${xmlEscape(f.title)}" type="rss" xmlUrl="${xmlEscape(f.xmlUrl)}"${f.htmlUrl ? ` htmlUrl="${xmlEscape(f.htmlUrl)}"` : ''}/>`
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head><title>edition feeds</title></head>',
    '  <body>',
    ...feeds.map(line),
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

// --- same-story evidence -------------------------------------------------
// Grouping gate for both deterministic clustering and AI groups.
// The model (and title overlap alone) happily groups stories that
// share one generic word ("time", "America"), a broad topic, a
// person, or an outlet. A group is only the same story when the
// headlines/deks carry shared event evidence: several shared
// content tokens, or shared named entities/acronyms/numbers.
// When in doubt the stories stay separate — a missed grouping
// costs a duplicate cell, a wrong grouping hides a story and
// invents an "also covered by" that never happened.

const GENERIC = new Set(
  ('time times america american americans world new news opinion live update updates ' +
    'best first another report reports story stories year years day days week ' +
    'how what why watch says said could would should may might one two ' +
    'man woman men women people home state city national local ' +
    'plan plans deal talks chief head top big major key ' +
    'trump family supreme court senate congress president governor administration ' +
    'department committee justice prime minister democrat republican democrats republicans ' +
    'notable quotable letter transcript quiz last minute sen gov rep ' +
    'madison wisconsin county capitol doctor ceo board poll health center program ' +
    'artificial intelligence donald they them their these those than more ever see already instead ' +
    'had has have been were will would there here when where which while about into over under again')
    .split(' ')
)

function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`
  if (w.length > 4 && w.endsWith('ing')) return w.slice(0, -3)
  if (w.length > 5 && w.endsWith('ed')) return w.slice(0, -2)
  if (w.length > 3 && w.endsWith('es')) return w.slice(0, -2)
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1)
  return w
}

function contentTokens(text: string): Set<string> {
  const out = new Set<string>()
  for (const raw of text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)) {
    if (raw.length <= 2 || STOP.has(raw)) continue
    const w = stem(raw)
    if (!GENERIC.has(raw) && !GENERIC.has(w)) out.add(w)
  }
  return out
}

const ENTITY_STOP = new Set(
  'can you your have more time what when where who how why all one two new first last see watch inside after before feel made get got'.split(' ')
)
const TITLE_STARTERS = new Set(
  'the a an how what why when where who opinion live breaking watch listen read inside after before as in on at to for with'.split(' ')
)

/** Named-entity-ish tokens in a headline: capitalized words that
 *  are not sentence starters, acronyms, and numbers. A headline in
 *  full Title Case capitalizes everything, so only its acronyms
 *  and numbers count. */
function entityTokens(title: string): Set<string> {
  const words = title.replace(/[^A-Za-z0-9\s'-]/g, ' ').split(/\s+/).filter(Boolean)
  const alpha = words.filter((w) => /[A-Za-z]/.test(w))
  const capped = alpha.filter((w) => /^[A-Z]/.test(w)).length
  const titleCase = alpha.length >= 4 && capped / alpha.length > 0.7
  const out = new Set<string>()
  words.forEach((word, i) => {
    const lower = word.toLowerCase().replace(/'s$/, '')
    if (/^\d/.test(word)) {
      out.add(lower)
      return
    }
    if (/^[A-Z]{2,}$/.test(word)) {
      out.add(stem(lower))
      return
    }
    if (titleCase) return
    if (!/^[A-Z][a-z]/.test(word)) return
    if (i === 0 && TITLE_STARTERS.has(lower)) return
    if (STOP.has(lower) || GENERIC.has(lower) || ENTITY_STOP.has(lower)) return
    out.add(stem(lower))
  })
  return out
}

export interface StoryEvidenceInput {
  title: string
  summary?: string | null
  dek?: string | null
}

export function sameStoryEvidence(
  a: StoryEvidenceInput,
  b: StoryEvidenceInput
): boolean {
  const ta = contentTokens(cleanHeadline(a.title))
  const tb = contentTokens(cleanHeadline(b.title))
  if (!ta.size || !tb.size) return false
  const shared = [...ta].filter((t) => tb.has(t))
  const jaccard = shared.length / (ta.size + tb.size - shared.length)
  const ea = entityTokens(cleanHeadline(a.title))
  const eb = entityTokens(cleanHeadline(b.title))
  const sharedEntities = [...ea].filter((t) => eb.has(t))
  // Near-identical headlines (wire copy, duplicates).
  if (jaccard >= 0.5 && shared.length >= 2) return true
  // Several shared content tokens: same event, different wording.
  if (shared.length >= 3 && jaccard >= 0.18) return true
  // Two shared named entities/acronyms/numbers.
  if (sharedEntities.length >= 2 && shared.length >= 2) return true
  // Two shared tokens capitalized in both headlines (a name in a
  // Title Case headline, where entity detection above abstains).
  const capitalized = (title: string) =>
    new Set(
      title
        .replace(/[^A-Za-z0-9\s'-]/g, ' ')
        .split(/\s+/)
        .filter((w) => /^[A-Z]/.test(w))
        .map((w) => stem(w.toLowerCase().replace(/'s$/, '')))
    )
  const ca = capitalized(cleanHeadline(a.title))
  const cb = capitalized(cleanHeadline(b.title))
  const sharedCapitalized = shared.filter(
    (t) => t.length >= 5 && ca.has(t) && cb.has(t)
  )
  if (sharedCapitalized.length >= 2) return true
  return false
}

/** Exact duplicates: same canonical URL, or near-identical title from
 *  the same feed. Keeps the fullest copy. */
/** Companion pieces: same outlet, same subject, not the same
 *  event (two essays on one thinker in one issue). Allowed as
 *  related coverage when a named subject appears in both
 *  title/dek and the pieces share real content tokens. Same
 *  outlet alone, or a ubiquitous subject, is not enough. */
export function companionEvidence(
  a: StoryEvidenceInput & { outlet?: string | null; feedTitle?: string },
  b: StoryEvidenceInput & { outlet?: string | null; feedTitle?: string }
): boolean {
  const outletA = a.outlet ?? a.feedTitle
  const outletB = b.outlet ?? b.feedTitle
  if (!outletA || outletA !== outletB) return false
  const textA = `${a.title} ${(a.summary ?? a.dek ?? '').slice(0, 160)}`
  const textB = `${b.title} ${(b.summary ?? b.dek ?? '').slice(0, 160)}`
  const entities = (text: string) =>
    new Set(
      text
        .replace(/[^A-Za-z0-9\s'-]/g, ' ')
        .split(/\s+/)
        .filter((w) => /^[A-Z][a-z]{4,}$/.test(w))
        .map((w) => stem(w.toLowerCase()))
        .filter((w) => !GENERIC.has(w) && !STOP.has(w))
    )
  const ea = entities(textA)
  const eb = entities(textB)
  const sharedSubject = [...ea].filter((t) => eb.has(t))
  if (!sharedSubject.length) return false
  const ca = contentTokens(textA)
  const cb = contentTokens(textB)
  const shared = [...ca].filter((t) => cb.has(t))
  return shared.length >= 3
}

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

/** Same story across outlets: shared event evidence (see
 *  sameStoryEvidence), different feeds. Representative is the
 *  fullest text from the heaviest source. */
export function clusterItems(
  items: StoryItem[],
  _threshold = 0.6
): Array<{
  item: StoryItem
  alsoCovered: Story['alsoCovered']
  mustRead: boolean
  memberIds: string[]
  members: StoryItem[]
  topic?: string | null
  disagreement?: string | null
}> {
  const clusters: StoryItem[][] = []
  for (const item of items) {
    const home = clusters.find((c) => {
      const others = c.filter((other) => other.feedId !== item.feedId)
      if (!others.length) return false
      const matches = others.filter((other) =>
        sameStoryEvidence(other, item)
      ).length
      // Majority, not any: one bridge story must not chain two
      // unrelated stories into one cluster.
      return matches > others.length / 2
    })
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
      alsoCovered: alsoCoveredFor(item, rest),
    }
  })
}

/** "Also covered by" entries: other outlets' versions. The same
 *  outlet's duplicate of the same headline (section feeds carry
 *  it twice) is not other coverage. */
export function alsoCoveredFor(
  rep: StoryItem,
  rest: StoryItem[]
): Story['alsoCovered'] {
  const repOutlet = rep.outlet ?? rep.feedTitle
  const repTitle = cleanHeadline(rep.title).toLowerCase()
  return rest
    .filter(
      (r) =>
        !(
          (r.outlet ?? r.feedTitle) === repOutlet &&
          cleanHeadline(r.title).toLowerCase() === repTitle
        )
    )
    .map((r) => ({
      title: r.title,
      url: r.url,
      outlet: r.outlet ?? r.feedTitle,
      dek: dekFrom(r.summary, r.markdown, 200),
    }))
}

// --- sections ----------------------------------------------------------
// Fixed taxonomy (SECTIONS above). Section is by topic only,
// after dedupe/grouping: feeds have no folder and no feed prior.
// Local is Madison/Wisconsin topic, whatever the outlet; a local
// outlet's national story goes to its topic section. AI assigns
// at build time; this deterministic path is the fallback.

const SECTION_KEYWORDS: Record<string, string[]> = {
  Technology: ['software', 'chip', 'chips', 'semiconductor', 'artificial intelligence', 'openai', 'anthropic', 'nvidia', 'computer', 'internet', 'algorithm', 'data center', 'smartphone', 'computing', 'cybersecurity', 'robot', 'robots', 'climate', 'species', 'physics', 'vaccine', 'telescope', 'genome', 'spacecraft', 'rocket'],
  Business: ['market', 'markets', 'stocks', 'stock', 'earnings', 'merger', 'bank', 'inflation', 'interest rates', 'home sales', 'bitcoin', 'private equity', 'revenue', 'investors', 'tariff', 'tariffs', 'economy', 'economic', 'growth', 'forecasts', 'growth forecast', 'growth forecasts', 'inflation forecast', 'inflation forecasts', 'insurance', 'savings accounts', 'job market', 'unemployment'],
  Politics: ['election', 'senate', 'congress', 'president', 'trump', 'governor', 'legislature', 'campaign', 'vote', 'voters', 'policy', 'court', 'judge', 'supreme court', 'democrat', 'democrats', 'republican', 'republicans', 'federal agent', 'federal', 'charges', 'charged', 'prosecutors', 'grand jury', 'immigration', 'immigrant', 'immigrants', 'visa', 'sue', 'sues', 'lawsuit', 'administration', 'medicaid', 'childcare subsidies', 'epstein', 'police', 'mayor', 'alders', 'second amendment', 'fourth amendment'],
  World: ['war', 'iran', 'gaza', 'israel', 'ukraine', 'russia', 'minister', 'border', 'treaty', 'summit', 'ceasefire', 'refugees', 'diplomat', 'prime minister', 'united nations', 'u.n.'],
  Local: ['madison', 'wisconsin', 'dane county', 'packers'],
  'Arts and Culture': ['film', 'book', 'music', 'novel', 'theatre', 'theater', 'museum', 'album', 'poet', 'poetry', 'singer', 'actor', 'actress', 'artist', 'obituary', 'dies at', 'falsetto', 'jazz', 'movie', 'box office', 'beer', 'architecture', 'volleyball', 'ncaa', 'heisman', 'athlete', 'athletes', 'league', 'coach', 'tournament', 'championship', 'touchdown', 'playoffs'],
  Essays: ['essay', 'meditation', 'notes on', 'in praise', 'history of', 'literature', 'philosophy'],
  // Weird is never keyword-assigned; it is filled by weirdness
  // score in layoutEdition. Empty list keeps the record complete.
  Weird: [],
}

/** Keyword hits per section, word-boundary matched. Substring
 *  matching filed politics as Technology ('ai' inside
 *  'against', 'app' inside 'applies'). */
export function sectionKeywordScores(item: {
  title: string
  summary?: string
}): Record<string, number> {
  // Title hits count double: headline is the subject, summary
  // mentions context (growth forecasts citing chip exports is
  // Business, not Technology).
  const title = item.title.toLowerCase()
  const summary = (item.summary ?? '').slice(0, 400).toLowerCase()
  const out: Record<string, number> = {}
  for (const section of SECTIONS) {
    out[section] = SECTION_KEYWORDS[section].reduce((sum, w) => {
      const re = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
      return sum + (re.test(title) ? 2 : 0) + (re.test(summary) ? 1 : 0)
    }, 0)
  }
  return out
}

/** Legacy section names mapped to sections. Old
 *  section names migrate here too (Science, Culture, Sports). */
const SECTION_ALIASES: Record<string, string> = {
  tech: 'Technology', technology: 'Technology', computing: 'Technology',
  science: 'Technology', sci: 'Technology',
  business: 'Business', biz: 'Business', economy: 'Business', finance: 'Business', markets: 'Business',
  pol: 'Politics', politics: 'Politics', gov: 'Politics', government: 'Politics',
  world: 'World', international: 'World', foreign: 'World',
  local: 'Local', city: 'Local', regional: 'Local',
  culture: 'Arts and Culture', arts: 'Arts and Culture', 'arts and culture': 'Arts and Culture',
  books: 'Arts and Culture', film: 'Arts and Culture', music: 'Arts and Culture',
  sports: 'Arts and Culture', sport: 'Arts and Culture',
  essays: 'Essays', essay: 'Essays', longform: 'Essays', 'long form': 'Essays',
  weird: 'Weird',
}

/** Migrate a stored/legacy section name to the fixed taxonomy:
 *  Science -> Technology, Culture/Sports -> Arts and Culture.
 *  Case-insensitive; unknown names return null. */
export function migrateSection(name: unknown): string | null {
  if (typeof name !== 'string') return null
  const key = name.trim().toLowerCase()
  if (!key) return null
  const exact = SECTIONS.find((sec) => sec.toLowerCase() === key)
  if (exact) return exact
  return SECTION_ALIASES[key] ?? null
}

/** A stored sectionOrder, migrated and completed: legacy names
 *  map forward, duplicates drop, missing sections append in
 *  canonical order, and Weird is always last whatever was saved. */
export function normalizeSectionOrder(
  order: readonly string[] | null | undefined
): string[] {
  const out: string[] = []
  for (const name of order ?? []) {
    const migrated = migrateSection(name)
    if (migrated && migrated !== 'Weird' && !out.includes(migrated)) {
      out.push(migrated)
    }
  }
  for (const section of SECTIONS) {
    if (section !== 'Weird' && !out.includes(section)) out.push(section)
  }
  out.push('Weird')
  return out
}

export function isSection(v: unknown): v is string {
  return typeof v === 'string' && (SECTIONS as readonly string[]).includes(v)
}

// Packers (2026-12-23): Local, and only when super important.
// A Packers story is one whose headline (or AI topic) is about
// the team — a summary mention alone does not make a story a
// Packers story, so an important Wisconsin story that mentions
// them in passing is neither refiled nor gated. Word boundary
// keeps meatpackers out. The AI prompt calibrates importance
// for Packers (routine <= 25, super-important 80+); the layout
// gate below enforces the threshold whatever score arrived.
export const PACKERS_IMPORTANCE_THRESHOLD = 80

export function isPackersStory(
  item: { title: string },
  topic?: string | null
): boolean {
  return /\bpackers\b/i.test(item.title) || /\bpackers\b/i.test(topic ?? '')
}

/** Deterministic section by topic only. Local is Madison/
 *  Wisconsin subject matter regardless of outlet. An intake
 *  sectionHint is the sender's explicit prior. No signal at
 *  all lands in World, the general-news section. */
export function assignSection(
  item: StoryItem,
  _learned: Record<string, string> = {}
): string {
  if (isPackersStory(item)) return 'Local'
  const hint = migrateSection(item.sectionHint)
  if (hint && hint !== 'Weird') return hint
  const haystack = ` ${item.title} ${item.summary} `.toLowerCase()
  if (/\b(madison|wisconsin|dane county)\b/.test(haystack)) return 'Local'
  const scores = sectionKeywordScores(item)
  let best: string | null = null
  let bestHits = 0
  for (const section of SECTIONS) {
    if (section === 'Local') continue
    if (scores[section] > bestHits) {
      best = section
      bestHits = scores[section]
    }
  }
  if (best) return best
  // No topic signal: long piece is reflective/longform
  // (Essays), not World. World is non-US news, not the dump
  // for opaque headlines keywords cannot read.
  return (item.wordCount ?? 0) >= 1500 ? 'Essays' : 'World'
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
// 20, not 50: a 50-story chunk's reply (~80 tokens/story with
// rationale) took 78s and hit the token cap, so every chunk timed
// out at 45s and retried. 20 keeps a chunk well inside the cap.
export const AI_CHUNK_SIZE = 20
export const AI_CANDIDATE_CAP = 360
export const AI_CANDIDATES_PER_SECTION = 45

export interface AiGroup {
  ids: string[]
  topic: string | null
  /** How the grouped outlets frame the story differently, one
   *  line; null when they frame it the same way. */
  disagreement: string | null
}

export interface AiAssessment {
  id: string
  section: string | null
  longTermImportance: number | null
  /** 0-100 heated/vitriolic language, alongside long-term. */
  vitriol: number | null
  /** 0-100 strangeness, distinct from importance (Weird). */
  weirdness: number | null
  /** 0-100 how much is new vs the prior coverage supplied. */
  novelty: number | null
  /** 0-100 interestingness (style/culture rank axis). */
  interestingness: number | null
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
    groups.push({ ids, topic: cleanLabel(r.topic, 80), disagreement: cleanLabel(r.disagreement, 200) })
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
      section: migrateSection(r.section),
      longTermImportance: clampAiScore(r.longTermImportance),
      vitriol: clampAiScore(r.vitriol),
      weirdness: clampAiScore(r.weirdness),
      novelty: clampAiScore(r.novelty),
      interestingness: clampAiScore(r.interestingness),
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
  const mostInteresting = [...assessments].sort(
    (a, b) => (b.interestingness ?? -1) - (a.interestingness ?? -1)
  )[0]
  const weirdest = [...assessments].sort(
    (a, b) => (b.weirdness ?? -1) - (a.weirdness ?? -1)
  )[0]
  return {
    id: representativeId,
    section: rep?.section ?? strongest.section,
    longTermImportance:
      rep?.longTermImportance ?? strongest.longTermImportance,
    vitriol: rep?.vitriol ?? mostHeated.vitriol,
    weirdness: rep?.weirdness ?? weirdest.weirdness,
    novelty: rep?.novelty ?? strongest.novelty,
    interestingness: rep?.interestingness ?? mostInteresting.interestingness,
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
  disagreement?: string | null
}

/** Merge deterministic clusters the AI grouped as the same event.
 *  The model's groups are not trusted: parts are pruned to the
 *  largest component linked by same-story evidence (see
 *  sameStoryEvidence); unlinked parts stay separate stories and
 *  the disagreement line dies with a pruned group. Representative
 *  is the fullest text from the heaviest source; the rest become
 *  "also covered by". Must-read inherits from any member. */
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
    // Clique, not transitive closure: a bridge story must not
    // chain unrelated stories into one group.
    // Representative titles only: those are what the model saw,
    // and a folded member must not bridge unrelated stories.
    const linked = (a: Cluster, b: Cluster) =>
      sameStoryEvidence(a.item, b.item) ||
      companionEvidence(a.item, b.item)
    const byWeight = [...parts].sort(
      (a, b) =>
        b.members.reduce((sum, m) => sum + m.wordCount * m.sourceWeight, 0) -
        a.members.reduce((sum, m) => sum + m.wordCount * m.sourceWeight, 0)
    )
    const clique: Cluster[] = []
    for (const part of byWeight) {
      if (clique.every((kept) => linked(kept, part))) clique.push(part)
    }
    const components = [clique]
    const kept = components[0]
    if (!kept || kept.length < 2) continue
    for (const part of kept) grouped.add(part.item.id)
    const members = kept.flatMap((c) => c.members)
    // Representative is the anchor cluster's representative — the
    // headline the evidence gate checked. Picking the fullest
    // folded member instead can surface a story the gate never
    // compared against the others.
    const rep = kept[0].item
    const rest = members.filter((m) => m.id !== rep.id)
    const outlets = new Set(members.map((m) => m.outlet ?? m.feedTitle))
    merged.push({
      item: { ...rep, mustRead: members.some((m) => m.mustRead) },
      mustRead: members.some((m) => m.mustRead),
      memberIds: [...new Set(members.flatMap((m) => m.memberIds ?? [m.id]))],
      members,
      topic: group.topic,
      // A disagreement line only for a surviving multi-outlet
      // group; a pruned or single-outlet group has no framing
      // difference to name.
      disagreement: outlets.size >= 2 ? group.disagreement : null,
      alsoCovered: alsoCoveredFor(rep, rest),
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
  /\b(championship|super bowl|title|record|retire|retirement|hall of fame|dynasty|olympic)\b/i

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
  if (story.section === 'Essays') score += 8
  // Sports lives in Arts and Culture now; the ephemeral-result
  // penalty keys off the text, not a Sports section.
  if (story.section === 'Arts and Culture') {
    const text = `${item.title} ${item.summary}`
    if (EPHEMERAL_SPORTS.test(text) && !LASTING_SPORTS.test(text)) score -= 30
    else if (LASTING_SPORTS.test(text)) score += 15
    else score -= 10
  }
  // Packers fallback (no AI score): routine team news caps well
  // under the layout gate; a lasting milestone (championship,
  // Super Bowl, record, retirement) clears it, so the gate does
  // not depend on AI being up.
  if (isPackersStory(item)) {
    const text = `${item.title} ${item.summary}`
    score = LASTING_SPORTS.test(text)
      ? Math.max(score, PACKERS_IMPORTANCE_THRESHOLD + 2)
      : Math.min(score, 25)
  }
  return Math.round(Math.max(0, Math.min(100, score)))
}

// --- interestingness (style/culture) -----------------------------------
// Style/culture pieces are not weighed by long-term importance:
// a delightful essay or a sharp review matters because it is
// interesting, not because it will matter in a year. AI scores
// interestingness 0-100; this fallback estimates it from depth,
// a real dek, and strangeness when AI is unavailable.

export function isCultureSection(section: string | null | undefined): boolean {
  return section === 'Arts and Culture' || section === 'Essays'
}

export function fallbackInterestingness(story: {
  item: StoryItem
  clusterSize: number
  section: string
}): number {
  const { item } = story
  let score = 40
  score += Math.min(25, Math.max(0, Math.log10(item.wordCount + 10) - 2) * 18)
  score += Math.min(12, (story.clusterSize - 1) * 4)
  if (item.summary && item.summary.length >= 80) score += 8
  if (/\?/.test(item.title)) score += 4
  score += fallbackWeirdness(item) * 0.15
  if (item.summaryOnly) score -= 8
  if (item.sourceWeight >= 2) score += 5
  if (item.sourceWeight <= 0.5) score -= 5
  return Math.round(Math.max(0, Math.min(100, score)))
}

// --- translation (display only) -----------------------------------------
// Only stories that will be displayed are translated, and only
// title + dek; reading stays in the original. Selection and
// reply validation are pure; the model call is in edition.ai.

export interface TranslationInput {
  id: string
  title: string
  dek: string
  language: string | null
}

/** Displayed stories whose feed asks for translation and that
 *  have no cached translation yet. Also-in-feeds is not
 *  displayed, so it is never translated (cost bound). */
export function selectForTranslation(
  displayed: Story[],
  cachedIds: Set<string> = new Set()
): TranslationInput[] {
  return displayed
    .filter((s) => s.item.translate && !s.translatedTitle && !cachedIds.has(s.id))
    .map((s) => ({
      id: s.id,
      title: s.item.title,
      dek: dekFrom(s.item.summary, s.item.markdown, 280),
      language: s.item.language ?? null,
    }))
}

export interface StoryTranslation {
  title: string
  dek: string
}

/** Validate a translation reply: only ids given, non-empty
 *  title, dek capped. Anything else is dropped, never shown. */
export function validateTranslations(
  raw: unknown,
  validIds: Set<string>
): Map<string, StoryTranslation> {
  const out = new Map<string, StoryTranslation>()
  if (!raw || typeof raw !== 'object') return out
  const list = (raw as Record<string, unknown>).translations
  if (!Array.isArray(list)) return out
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const r = entry as Record<string, unknown>
    if (typeof r.id !== 'string' || !validIds.has(r.id) || out.has(r.id)) continue
    const title = cleanLabel(r.title, 300)
    if (!title) continue
    out.set(r.id, { title, dek: cleanLabel(r.dek, 400) ?? '' })
  }
  return out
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
// Irony/mockery counts: ridiculing, snarky, loaded-but-polite
// words are vitriol even without insult or profanity.
const MOCKING_WORDS =
  /\b(ridiculous|absurd|squabbl\w*|nonsense|laughable|clown\w*|silly|dumb|bananas|bonkers|unhinged|deranged|meltdown|tantrum|whin\w*|snark\w*|mock\w*|sneer\w*|eyeroll|eye-roll|facepalm|cringe\w*|pathetic|pitiful|embarrass\w*|shambles|fiasco|debacle|grift\w*|crony\w*|stooge\w*|lackey\w*|bootlick\w*)\b/gi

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
  const mocking = text.match(MOCKING_WORDS)?.length ?? 0
  score += Math.min(33, mocking * 11)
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

/** AI vitriol with a deterministic floor: gpt-4o-mini still
 *  under-scores irony/mockery even with anchored examples
 *  (ridiculous + squabbles scored 15), so loaded/mockery words
 *  in the text the reader sees set a minimum. */
export function calibratedVitriol(
  ai: number | null | undefined,
  item: { title: string; summary: string }
): number {
  return Math.max(ai ?? 0, Math.min(60, fallbackVitriol(item)))
}

const LOCAL_SIGNAL =
  /\b(madison|wisconsin|dane county|milwaukee|green bay)\b|\bwis\./i

/** Topic section with a Local guard: Local is Madison/Wisconsin
 *  subject matter only. An AI Local with no local signal (the
 *  outlet decided) falls back to topic keywords; a local signal
 *  the AI filed elsewhere becomes Local, except Arts and
 *  Culture, where sports/culture stays. Packers stories are
 *  the exception to that exception: always Local. */
export function sectionForStory(
  aiSection: string | null | undefined,
  item: StoryItem
): string {
  // Packers are Local, never Arts and Culture sports.
  if (isPackersStory(item)) return 'Local'
  const ai = migrateSection(aiSection)
  const signal = LOCAL_SIGNAL.test(
    `${item.title} ${(item.summary ?? '').slice(0, 200)}`
  )
  if (signal && ai !== 'Arts and Culture') return 'Local'
  if (ai && ai !== 'Local' && ai !== 'Weird') {
    // Guard: legal/immigration/politics is not Technology, and a
    // section with no topic signal at all loses to a strong
    // contrary signal. AI still decides ordinary cases.
    const scores = sectionKeywordScores(item)
    if (ai === 'Technology' && scores.Technology === 0) {
      if (scores.Politics >= 1 || scores.World >= 1)
        return scores.World > scores.Politics ? 'World' : 'Politics'
    }
    const best = SECTIONS.filter(
      (sec) => sec !== 'Local' && sec !== 'Weird' && sec !== ai
    ).sort((a, b) => scores[b] - scores[a])[0]
    if (best && scores[ai] === 0 && scores[best] >= 2) return best
    // Headline subject beats summary context.
    if (best && scores[best] >= 3 && scores[best] >= scores[ai] + 2)
      return best
    return ai
  }
  return assignSection(item)
}

// --- feedback affinity ---------------------------------------------------
// Thumbs up/down (and the older save/email/highlight signals;
// dismiss is neutral) become affinity per feed, author, section, and AI topic.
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
  /** +1 liked/saved, -1 disliked; fractional allowed. */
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

/** Small bonus for slow-publishing feeds, inversely related
 *  to items/day, capped at 0.6 points (primary axis is 7):
 *  ~0.1/day -> 0.55, 1/day -> 0.3, 5/day -> 0.1, wire
 *  volume -> ~0. Unknown rate gets nothing. */
export function feedFrequencyBonus(itemsPerDay: number | null | undefined): number {
  if (itemsPerDay == null || !isFinite(itemsPerDay) || itemsPerDay < 0) return 0
  return Math.min(0.6, 0.6 / (1 + itemsPerDay))
}

export function scoreStory(
  story: Omit<Story, 'score' | 'breakdown' | 'reasons'>,
  opts: {
    now: Date
    weights?: RankWeights
    affinity?: Affinity
    /** Active followed topics (auto-expired ones filtered by the
     *  caller / activeFollowedTopics). Match = capped jump. */
    followedTopics?: FollowedTopic[]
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
  // Style/culture is not weighed by long-term importance: the
  // primary axis there is interestingness, same 7-point scale.
  const culture = isCultureSection(story.section)
  const interestingness =
    story.interestingness ??
    fallbackInterestingness({
      item,
      clusterSize: story.clusterSize,
      section: story.section,
    })
  const primary = ((culture ? interestingness : longTermImportance) / 100) * 7
  if (story.longTermRationale) reasons.push(story.longTermRationale)
  reasons.push(
    culture
      ? `interestingness ${interestingness}/100`
      : `long-term importance ${longTermImportance}/100`
  )

  const vitriol = story.vitriol ?? fallbackVitriol(item)
  if (vitriol >= 30) reasons.push(`heated tone (vitriol ${vitriol}/100)`)

  const source = Math.log2(item.sourceWeight + 1) // 0.58 / 1 / 1.58
  if (item.sourceWeight >= 2) reasons.push('heavy source')
  if (item.sourceWeight <= 0.5) reasons.push('background source')

  const slowFeed = feedFrequencyBonus(item.feedItemsPerDay)
  if (slowFeed >= 0.25 && item.feedItemsPerDay != null) {
    reasons.push(
      `slow feed (~${item.feedItemsPerDay < 1 ? item.feedItemsPerDay.toFixed(1) : Math.round(item.feedItemsPerDay)}/day)`
    )
  }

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

  // Developing story: an update with little new in it sinks; a
  // genuinely new development is not penalized. Novelty never
  // boosts above zero — newness is already in freshness/cluster.
  const novelty = story.novelty
  if (story.updateOfDate) {
    reasons.push(
      novelty != null && novelty < 40
        ? `update, little new (novelty ${novelty}/100)`
        : 'update to earlier coverage'
    )
  }
  const noveltyPenalty =
    story.updateOfDate && novelty != null
      ? -Math.max(0, (60 - novelty) / 60) * 1.5
      : 0

  // Followed topic: a capped jump (max +1.2 points, labeled in
  // reasons), enough to surface within a section, never enough
  // to manufacture a lead out of a minor story.
  const followed = matchFollowedTopic(story, opts.followedTopics ?? [])
  const followBoost = followed ? FOLLOW_BOOST : 0
  if (followed) reasons.push(`following: ${followed.topic}`)

  const weirdness = story.weirdness ?? fallbackWeirdness(item)
  if (weirdness >= WEIRD_THRESHOLD) {
    reasons.push(`weird (${weirdness}/100)`)
  }

  const ageHours = item.publishedAt
    ? Math.max(0, (opts.now.getTime() - item.publishedAt.getTime()) / 3_600_000)
    : 24
  const freshness = Math.max(0, 1 - ageHours / 48)

  const breakdown = {
    ...(culture
      ? { interesting: primary * w.longTerm }
      : { longTerm: primary * w.longTerm }),
    source: source * w.source,
    cluster: cluster * w.cluster,
    depth: depth * w.depth,
    affinity: affinity * w.affinity,
    freshness: freshness * 0.5 * w.freshness,
    vitriol: vitriol ? -(vitriol / 100) * 2.5 * w.vitriol : 0,
    novelty: noveltyPenalty,
    follow: followBoost,
    slowFeed,
  }
  const score = Object.values(breakdown).reduce((a, b) => a + b, 0)
  return { ...story, longTermImportance, interestingness, vitriol, weirdness, followedTopic: followed?.topic ?? story.followedTopic ?? null, score, breakdown, reasons }
}

// --- layout --------------------------------------------------------------

export interface EditionLayout {
  /** Unhandled must-read stories (plus one-time correction
   *  resurfaces), oldest first. Outside the per-section cap. */
  stillToRead: Story[]
  /** Quiet day: few stories made the paper. The paper says so
   *  plainly and alsoInFeeds remains fully checkable. */
  thinDay: boolean
  frontLead: Story | null
  frontSecondary: Story[]
  frontBriefs: Story[]
  sections: Array<{ section: string; lead: Story | null; stories: Story[] }>
  alsoInFeeds: Story[]
  total: number
}

/** Frozen layout: top N per section (default 12, a cap not a quota — thin sections run short), front page drawn
 *  from those section winners with diversity caps, then sections in
 *  fixed newspaper order (opts.sectionOrder); everything past a
 *  section's cap is demoted to also-in-feeds. Every story in the
 *  edition appears exactly once in the layout (front page stories
 *  are not repeated in their section). */
export function layoutEdition(
  stories: Story[],
  opts: {
    perSectionCap?: number
    /** Max stories per feed across the edition (default 4). */
    perFeedCap?: number
    sectionOrder?: string[]
    yesterdayLeadSection?: string | null
    /** Weird section size (default 6, settings-tunable). */
    weirdCap?: number
    /** Minimum weirdness for the Weird section. */
    weirdThreshold?: number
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
  // Packers gate: only super-important Packers stories print
  // (long-term importance at the threshold, calibrated in the
  // AI prompt). The rest demote to also-in-feeds — checkable,
  // never front page, section, or Weird. Must-read is exempt:
  // the guarantee outranks the gate.
  const packersGated = stories.filter(
    (s) =>
      !stillIds.has(s.id) &&
      !s.mustRead &&
      isPackersStory(s.item, s.topic) &&
      (s.longTermImportance ?? 0) < PACKERS_IMPORTANCE_THRESHOLD
  )
  const gatedIds = new Set(packersGated.map((s) => s.id))
  const rankedAll = stories
    .filter((s) => !stillIds.has(s.id) && !gatedIds.has(s.id))
    .sort((a, b) => b.score - a.score)
  // Weird: top weirdness across all sources, regardless of the
  // per-section cap, deduped against the front page (a story is
  // in Weird or in the normal paper, never both; the day's top
  // story keeps the lead). Thumbs apply: affinity moves the
  // weirdness ranking. Must-read stories are never diverted here
  // (unhandled ones are in Still to read already).
  const weirdCap = Math.max(0, Math.floor(opts.weirdCap ?? DEFAULT_WEIRD_CAP))
  const weirdThreshold = opts.weirdThreshold ?? WEIRD_THRESHOLD
  const leadId = rankedAll[0]?.id
  const weird = rankedAll
    .filter(
      (s) =>
        s.id !== leadId &&
        !s.mustRead &&
        (s.section === 'Weird' || (s.weirdness ?? 0) >= weirdThreshold)
    )
    .sort(
      (a, b) =>
        (b.weirdness ?? 0) + (b.breakdown.affinity ?? 0) * 10 -
        ((a.weirdness ?? 0) + (a.breakdown.affinity ?? 0) * 10)
    )
    .slice(0, weirdCap)
    .map((s) => ({ ...s, section: 'Weird' }))
  const weirdIds = new Set(weird.map((s) => s.id))
  // Weird-section overflow past the cap goes to also-in-feeds,
  // never vanishes and never appears in a normal section.
  const weirdOverflow = rankedAll.filter(
    (s) => !weirdIds.has(s.id) && s.section === 'Weird'
  )
  const ranked = rankedAll.filter(
    (s) => !weirdIds.has(s.id) && s.section !== 'Weird'
  )
  const perFeedCap = Math.max(
    1,
    Math.floor(opts.perFeedCap ?? DEFAULT_PER_FEED_CAP)
  )
  const perSection = new Map<string, number>()
  const perFeed = new Map<string, number>()
  const inEdition: Story[] = []
  const alsoInFeeds: Story[] = [...packersGated, ...weirdOverflow]
  for (const s of ranked) {
    const kept = perSection.get(s.section) ?? 0
    const feedKept = perFeed.get(s.item.feedId) ?? 0
    if (kept < perSectionCap && feedKept < perFeedCap) {
      inEdition.push(s)
      perSection.set(s.section, kept + 1)
      perFeed.set(s.item.feedId, feedKept + 1)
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
  const order = normalizeSectionOrder(opts.sectionOrder).filter(
    (section) => section !== 'Weird'
  )
  const sections = order
    .map((section) => {
      const rest = inEdition.filter(
        (s) => s.section === section && !used.has(s.id)
      )
      return { section, lead: rest[0] ?? null, stories: rest.slice(1) }
    })
    .filter((s) => s.lead)
  // Weird is always the last section, whatever order was saved.
  if (weird.length) {
    sections.push({
      section: 'Weird',
      lead: weird[0],
      stories: weird.slice(1),
    })
  }

  return {
    stillToRead,
    thinDay: inEdition.length + weird.length < THIN_DAY_STORIES,
    frontLead: lead,
    frontSecondary,
    frontBriefs,
    sections,
    alsoInFeeds,
    total: inEdition.length + weird.length,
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

/** The Still to read block: every unhandled must-read story,
 *  plus correction resurfaces, debt order (oldest first), never
 *  importance order. */
export function selectStillToRead(stories: Story[]): Story[] {
  return stories
    .filter((s) => (s.mustRead || s.correction) && !s.handled)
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

// --- time zone ------------------------------------------------------
// Edition dates are calendar dates in the configured time zone
// (settings.timeZone, an IANA name stored in the DB; the server
// may run in UTC, so server-local getters would roll "today"
// over hours early). No zone is hardcoded for any person: the
// fallback is UTC unless the deployment sets EDITION_TIME_ZONE.

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz.trim()) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() })
    return true
  } catch {
    return false
  }
}

/** Configured zone: settings wins, then a deployment fallback
 *  (env), then UTC. Invalid names never throw. */
export function resolveTimeZone(
  settings?: { timeZone?: unknown } | null,
  fallback?: unknown
): string {
  if (isValidTimeZone(settings?.timeZone)) return settings.timeZone.trim()
  if (isValidTimeZone(fallback)) return (fallback as string).trim()
  return 'UTC'
}

const zonedParts = (
  d: Date,
  timeZone: string,
  opts: Intl.DateTimeFormatOptions
): Record<string, string> => {
  const tz = isValidTimeZone(timeZone) ? timeZone : 'UTC'
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    ...opts,
  }).formatToParts(d)
  return Object.fromEntries(parts.map((p) => [p.type, p.value]))
}

/** Calendar date key YYYY-MM-DD in `timeZone` (default UTC).
 *  Evening in a western zone is still that date even when UTC
 *  has already rolled to the next day. */
export function editionDateKey(d: Date, timeZone = 'UTC'): string {
  const p = zonedParts(d, timeZone, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  return `${p.year}-${p.month}-${p.day}`
}

/** Wall-clock HH:MM in `timeZone`, for the fetch-time check. */
export function editionTimeKey(d: Date, timeZone = 'UTC'): string {
  const p = zonedParts(d, timeZone, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  return `${p.hour}:${p.minute}`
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

// --- publish window (John, 2026-12-21) ----------------------------
// Each standard edition includes only items published since the
// previous standard edition was generated: normally the last
// 24 hours, Monday since Friday morning, and likewise across a
// holiday gap. The Sunday long read is not a standard edition
// and never anchors the window (it has no Edition doc; a manual
// weekend/holiday edition is not an anchor either — only
// publish-day editions count). Must-read is the exception: an
// unhandled must-read story carries until handled, window or not.

export interface EditionWindow {
  /** Exclusive: published after this instant. */
  start: Date
  /** Inclusive: published at or before this instant (generation). */
  end: Date
}

const validDate = (d: unknown): Date | null => {
  const date = d instanceof Date ? d : d ? new Date(d as string) : null
  return date && !Number.isNaN(date.getTime()) ? date : null
}

/** Window for an edition generated at `now`, anchored on the
 *  previous standard edition's generation instant. No previous
 *  edition (first paper): the last 24 hours. */
export function resolveEditionWindow(
  previousGeneratedAt: Date | string | null | undefined,
  now: Date
): EditionWindow {
  const previous = validDate(previousGeneratedAt)
  const start =
    previous && previous.getTime() < now.getTime()
      ? previous
      : new Date(now.getTime() - 86_400_000)
  return { start, end: now }
}

/** The edition that anchors the next window: the most recent
 *  publish-day edition before `dateKey`. Weekend/holiday manual
 *  editions and the Sunday long read never anchor, so Monday
 *  reaches back to Friday morning across the weekend. */
export function previousStandardEdition<
  T extends { date: string },
>(
  editions: T[],
  dateKey: string,
  schedule?: Partial<PublishSchedule> | null
): T | null {
  const resolved = resolvePublishSchedule(schedule ?? undefined)
  return (
    editions
      .filter((e) => e.date < dateKey && isPublishDay(e.date, resolved))
      .sort((a, b) => (a.date < b.date ? 1 : -1))[0] ?? null
  )
}

/** Instant of a wall-clock HH:MM on a date key in a time zone. */
export function zonedInstant(
  dateKey: string,
  timeKey: string,
  timeZone = 'UTC'
): Date {
  const [y, m, d] = dateKey.split('-').map(Number)
  const [hh, mm] = timeKey.split(':').map(Number)
  const guess = Date.UTC(y, m - 1, d, hh || 0, mm || 0)
  // Offset of the zone at the guessed instant, from its parts.
  const p = zonedParts(new Date(guess), timeZone, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const asUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second)
  )
  return new Date(guess - (asUtc - guess))
}

/** When an edition was generated, for anchoring the next window:
 *  its stored window end; legacy editions (built before windows
 *  were stored, possibly regenerated later in the day) anchor on
 *  the scheduled generation time that morning instead. */
export function editionGenerationInstant(
  edition: { date: string; windowEnd?: Date | string | null },
  fetchTime: string,
  timeZone = 'UTC'
): Date {
  return (
    validDate(edition.windowEnd) ??
    zonedInstant(edition.date, fetchTime || '05:30', timeZone)
  )
}

export type WindowVerdict = 'in' | 'too-old' | 'future'

/** Whether a pending item belongs in this edition's window.
 *  Must-read gets no exemption at entry: a must-read item only
 *  enters Still to read if it was published inside an edition
 *  window, so a newly added or newly marked feed's back catalog
 *  never floods in. Once in, it carries until handled (see
 *  mustReadCarryoverEligible). Items with no published date are
 *  judged by when they were fetched; no date at all is let in
 *  rather than silently dropped. Future-dated items wait for
 *  the next edition. */
export function itemWindowVerdict(
  item: {
    publishedAt?: Date | string | null
    fetchedAt?: Date | string | null
    mustRead?: boolean
  },
  window: EditionWindow
): WindowVerdict {
  const at = validDate(item.publishedAt) ?? validDate(item.fetchedAt)
  if (!at) return 'in'
  if (at.getTime() <= window.start.getTime()) return 'too-old'
  if (at.getTime() > window.end.getTime()) return 'future'
  return 'in'
}

/** Whether an earlier edition's unhandled must-read story
 *  carries into this edition. Only a story that actually
 *  entered Still to read in its own edition carries; a story
 *  placed in a section or also-in-feeds (or expired outside
 *  its window) does not resurrect when its feed is later
 *  marked must-read. Entry is gated by itemWindowVerdict, so
 *  carryover can never pull in back catalog. */
export function mustReadCarryoverEligible(item: {
  placement?: string | null
}): boolean {
  return item.placement === 'still-to-read'
}

/** Must-read is derived from the feed flag at build time, never
 *  from a stale per-item flag: cluster placement once stamped
 *  mustRead onto member items from other feeds, and carryover
 *  then trusted it forever. The one item-level exception is an
 *  intake post explicitly flagged must-read by its job. */
export function storyMustRead(
  feedMustRead: boolean | undefined,
  item: { mustRead?: boolean; sourceKind?: string | null }
): boolean {
  return Boolean(
    feedMustRead || (item.sourceKind === 'intake' && item.mustRead)
  )
}

/** Implicit affinity from handling a story. Dismiss is neutral
 *  (John, 2026-12-21): clearing a story says nothing about
 *  taste — thumbs-down is the negative signal. Save/email/
 *  highlight still lift. */
export function implicitAffinityDelta(item: {
  readLaterAt?: unknown
  emailedAt?: unknown
  highlightCount?: number | null
  dismissedAt?: unknown
}): number {
  return (
    (item.readLaterAt ? 1 : 0) +
    (item.emailedAt ? 1 : 0) +
    Math.min(2, item.highlightCount ?? 0)
  )
}

// --- thumbs comments (John, 2026-12-21) ---------------------------
// After a thumb, an optional small comment on why. Stored with
// the feedback; recent comments ride into the AI ranking prompt
// as preference guidance (capped), and settings lists them.

export const FEEDBACK_COMMENT_MAX = 280

/** Trim and cap a thumb comment; empty/non-string = no comment. */
export function cleanFeedbackComment(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim().replace(/\s+/g, ' ')
  if (!text) return null
  return text.slice(0, FEEDBACK_COMMENT_MAX)
}

export interface FeedbackComment {
  value: 1 | -1
  comment: string
  title: string
  feedbackAt: Date
}

/** Most recent thumb comments, newest first, capped for the AI
 *  prompt and the settings list. */
export function recentFeedbackComments(
  items: Array<{
    feedback?: number | null
    feedbackComment?: string | null
    feedbackAt?: Date | string | null
    title?: string | null
  }>,
  cap = 20
): FeedbackComment[] {
  return items
    .flatMap((item) => {
      const comment = cleanFeedbackComment(item.feedbackComment)
      const at = validDate(item.feedbackAt)
      if (!comment || !at || (item.feedback !== 1 && item.feedback !== -1)) {
        return []
      }
      return [
        {
          value: item.feedback as 1 | -1,
          comment,
          title: item.title ?? '',
          feedbackAt: at,
        },
      ]
    })
    .sort((a, b) => b.feedbackAt.getTime() - a.feedbackAt.getTime())
    .slice(0, cap)
}

// --- intake (scheduled-job candidates) -------------------------------
// POST /api/edition/intake: one item or {items:[...]}. Items are
// candidates exactly like feed items — same dedupe (canonical
// URL), grouping, ranking, sections, feedback. The named source
// is a pseudo-feed (type 'intake'); its name is shown as outlet.

export interface IntakeItem {
  title: string
  url: string
  canonicalUrl: string
  source: string
  author: string | null
  publishedAt: Date | null
  summary: string
  fullText: string | null
  mustRead: boolean
  sectionHint: string | null
}

export const INTAKE_MAX_BATCH = 100
export const INTAKE_MAX_FULL_TEXT = 200_000

const cleanText = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null

/** Validate an intake body: a single item, an array, or
 *  {items:[...]}. Invalid items are reported per index, never
 *  silently dropped; valid ones still ingest. */
export function validateIntakePayload(body: unknown): {
  items: IntakeItem[]
  errors: Array<{ index: number; error: string }>
} {
  const rawList: unknown[] = Array.isArray(body)
    ? body
    : body && typeof body === 'object' && Array.isArray((body as { items?: unknown }).items)
      ? ((body as { items: unknown[] }).items)
      : body && typeof body === 'object'
        ? [body]
        : []
  const items: IntakeItem[] = []
  const errors: Array<{ index: number; error: string }> = []
  if (!rawList.length) {
    return { items, errors: [{ index: 0, error: 'Give an item or {items:[...]}' }] }
  }
  if (rawList.length > INTAKE_MAX_BATCH) {
    return {
      items,
      errors: [{ index: 0, error: `Batch is capped at ${INTAKE_MAX_BATCH} items` }],
    }
  }
  rawList.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') {
      errors.push({ index, error: 'Item must be an object' })
      return
    }
    const r = raw as Record<string, unknown>
    const titleRaw = cleanText(r.title, 500)
    const title = titleRaw ? cleanHeadline(titleRaw, cleanText(r.source, 120)) : null
    const url = typeof r.url === 'string' ? r.url.trim() : ''
    const canonical = canonicalUrl(url)
    const source = cleanText(r.source, 120)
    if (!title) return errors.push({ index, error: 'title is required' })
    if (!canonical) return errors.push({ index, error: 'url must be http(s)' })
    if (!source) return errors.push({ index, error: 'source is required' })
    let publishedAt: Date | null = null
    if (r.publishedAt != null) {
      publishedAt = new Date(String(r.publishedAt))
      if (Number.isNaN(publishedAt.getTime())) {
        return errors.push({ index, error: 'publishedAt is not a valid date' })
      }
    }
    if (r.mustRead !== undefined && typeof r.mustRead !== 'boolean') {
      return errors.push({ index, error: 'mustRead must be true or false' })
    }
    const sectionHint =
      r.sectionHint == null ? null : migrateSection(r.sectionHint)
    if (r.sectionHint != null && !sectionHint) {
      return errors.push({ index, error: 'sectionHint is not a known section' })
    }
    items.push({
      title,
      url,
      canonicalUrl: canonical,
      source,
      author: cleanAuthorName(cleanText(r.author, 120)),
      publishedAt,
      summary: cleanText(r.summary, 4000) ?? '',
      fullText:
        typeof r.fullText === 'string' && r.fullText.trim()
          ? r.fullText.slice(0, INTAKE_MAX_FULL_TEXT)
          : null,
      mustRead: r.mustRead === true,
      sectionHint,
    })
  })
  return { items, errors }
}

/** Stable pseudo-feed key for a named intake source. Stored in
 *  the feed's xmlUrl slot (unique) as intake://<slug>; never
 *  fetched. */
export function intakeFeedKey(source: string): string {
  const slug = source
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return `intake://${slug || 'source'}`
}

export const isIntakeFeed = (feed: {
  type?: string | null
  xmlUrl?: string | null
}): boolean =>
  feed.type === 'intake' || Boolean(feed.xmlUrl?.startsWith('intake://'))

// --- stored full text -> Read Later save ------------------------------
// Read / Read Later must use the stored full text (intake-provided
// or feed-extracted) rather than refetching. saveArticle accepts
// supplied text and never dials the URL when text is present
// (extractFromBody in article.controllers); this body builder is
// the contract, unit-tested so a refactor cannot quietly drop it.

export function saveArticleBodyForItem(
  item: {
    canonicalUrl: string
    title: string
    markdown?: string | null
    summary?: string | null
    author?: string | null
    outlet?: string | null
    publishedAt?: Date | string | null
  },
  state: 'unread' | 'none'
): Record<string, unknown> {
  const text = (item.markdown ?? '').trim() || (item.summary ?? '').trim()
  return {
    url: item.canonicalUrl,
    title: item.title,
    // Stored full text, verbatim. Present whenever extraction or
    // intake provided it; summary is the honest fallback.
    ...(text ? { text } : {}),
    ...(item.author ? { author: item.author } : {}),
    ...(item.outlet ? { outlet: item.outlet } : {}),
    publishedAt:
      item.publishedAt instanceof Date
        ? item.publishedAt.toISOString()
        : (item.publishedAt ?? undefined),
    state,
  }
}

// --- weather (Open-Meteo, no key) --------------------------------------
// Fetched at publish, frozen on the edition. Location comes from
// settings (lat/lon, or a place name the user sets); the repo
// default is empty — no hardcoded home. Any failure omits the
// weather and never blocks the paper.

export interface EditionWeather {
  label: string
  condition: string
  highF: number
  lowF: number
  place?: string | null
}

const WMO_CONDITIONS: Record<number, string> = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Fog', 51: 'Drizzle', 53: 'Drizzle', 55: 'Drizzle',
  56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Rain', 63: 'Rain', 65: 'Heavy rain',
  66: 'Freezing rain', 67: 'Freezing rain',
  71: 'Snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow',
  80: 'Showers', 81: 'Showers', 82: 'Heavy showers',
  85: 'Snow showers', 86: 'Snow showers',
  95: 'Thunderstorms', 96: 'Thunderstorms', 99: 'Thunderstorms',
}

export function wmoCondition(code: unknown): string | null {
  return typeof code === 'number' ? (WMO_CONDITIONS[code] ?? null) : null
}

/** "Snow · 28°/17°" — condition, high/low, no clock time. */
export function weatherLabel(w: {
  condition: string
  highF: number
  lowF: number
}): string {
  return `${w.condition} · ${Math.round(w.highF)}°/${Math.round(w.lowF)}°`
}

export function validLatLon(
  lat: unknown,
  lon: unknown
): { lat: number; lon: number } | null {
  const la = Number(lat)
  const lo = Number(lon)
  if (
    lat == null || lon == null || lat === '' || lon === '' ||
    !Number.isFinite(la) || !Number.isFinite(lo) ||
    la < -90 || la > 90 || lo < -180 || lo > 180
  ) {
    return null
  }
  return { lat: la, lon: lo }
}

/** Parse an Open-Meteo daily forecast reply for one date key.
 *  Anything malformed returns null (weather omitted). */
export function parseOpenMeteoDaily(
  raw: unknown,
  dateKey: string,
  place?: string | null
): EditionWeather | null {
  if (!raw || typeof raw !== 'object') return null
  const daily = (raw as { daily?: Record<string, unknown> }).daily
  if (!daily) return null
  const times = daily.time
  const codes = daily.weather_code
  const highs = daily.temperature_2m_max
  const lows = daily.temperature_2m_min
  if (
    !Array.isArray(times) || !Array.isArray(codes) ||
    !Array.isArray(highs) || !Array.isArray(lows)
  ) {
    return null
  }
  const i = times.indexOf(dateKey)
  if (i < 0) return null
  const condition = wmoCondition(codes[i])
  const highF = Number(highs[i])
  const lowF = Number(lows[i])
  if (!condition || !Number.isFinite(highF) || !Number.isFinite(lowF)) {
    return null
  }
  const weather: EditionWeather = {
    condition,
    highF: Math.round(highF),
    lowF: Math.round(lowF),
    label: '',
    ...(place ? { place } : {}),
  }
  weather.label = weatherLabel(weather)
  return weather
}

/** First geocoding result for a place name, or null. */
export function parseGeocode(
  raw: unknown
): { lat: number; lon: number; name: string } | null {
  const results = (raw as { results?: unknown[] } | null)?.results
  if (!Array.isArray(results) || !results.length) return null
  const first = results[0] as Record<string, unknown>
  const coords = validLatLon(first.latitude, first.longitude)
  if (!coords) return null
  return {
    ...coords,
    name: typeof first.name === 'string' ? first.name : '',
  }
}

// --- weirdness fallback --------------------------------------------------
// Strangeness, distinct from importance: odd subjects and
// incongruous details score, however minor the story. AI scores
// replace this whenever they exist.

export const WEIRD_THRESHOLD = 50
export const DEFAULT_WEIRD_CAP = 6
export const THIN_DAY_STORIES = 12

const WEIRD_WORDS =
  /\b(bizarre|odd|strange|weird|unusual|mysterious|mystery|haunted|ghost|ufo|alien|bigfoot|escaped|stuck|trapped|record-breaking|world's largest|world's smallest|giant|tiny|talking|singing|dancing|parrot|octopus|goat|pig|chicken|raccoon|squirrel|banana|pickle|cheese|underpants|toilet|wedding dress|ferret|emu|alpaca|mannequin|statue|glitter|kazoo|accordion|unicycle|hot dog|mascot)\b/gi

export function fallbackWeirdness(item: {
  title: string
  summary: string
}): number {
  const text = `${item.title} ${item.summary}`
  const hits = text.match(WEIRD_WORDS)?.length ?? 0
  let score = Math.min(90, hits * 22)
  if (/\b(man|woman|dog|cat) (bites|chases|steals|swallows|finds)\b/i.test(text)) {
    score += 15
  }
  return Math.round(Math.max(0, Math.min(95, score)))
}

/** Cap the AI pool. A first day can carry 1,000+ items; AI-assessing
 *  all of them is slow and pointless — sections print top 10. Pre-rank
 *  deterministically (fallback importance, coverage, source, a little
 *  weirdness), keep the best per provisional section plus the weirdest
 *  overall, must-read always. The rest publish on fallback scores.
 *  Returned sorted by section then score so same-event stories land
 *  in the same chunk. */
export function selectAiCandidates(
  clusters: Cluster[],
  learned: Record<string, string> = {},
  opts: { cap?: number; perSection?: number } = {}
): Cluster[] {
  const cap = opts.cap ?? AI_CANDIDATE_CAP
  const perSection = opts.perSection ?? AI_CANDIDATES_PER_SECTION
  if (clusters.length <= cap) return clusters
  const scored = clusters.map((cluster) => {
    const section = assignSection(cluster.item, learned)
    const score =
      (isCultureSection(section)
        ? fallbackInterestingness({
            item: cluster.item,
            clusterSize: cluster.members.length,
            section,
          })
        : fallbackLongTermImportance({
            item: cluster.item,
            clusterSize: cluster.members.length,
            section,
          })) +
      Math.min(15, (cluster.members.length - 1) * 5) +
      cluster.item.sourceWeight * 4 +
      fallbackWeirdness(cluster.item) * 0.15
    return { cluster, section, score }
  })
  const keep = new Set<string>()
  for (const s of scored) if (s.cluster.mustRead) keep.add(s.cluster.item.id)
  const bySection = new Map<string, typeof scored>()
  for (const s of scored) {
    const list = bySection.get(s.section) ?? []
    list.push(s)
    bySection.set(s.section, list)
  }
  for (const list of bySection.values()) {
    list.sort((a, b) => b.score - a.score)
    for (const s of list.slice(0, perSection)) keep.add(s.cluster.item.id)
  }
  const weirdest = [...scored].sort(
    (a, b) =>
      fallbackWeirdness(b.cluster.item) - fallbackWeirdness(a.cluster.item)
  )
  for (const s of weirdest.slice(0, 20)) keep.add(s.cluster.item.id)
  let selected = scored.filter((s) => keep.has(s.cluster.item.id))
  if (selected.length > cap) {
    const must = selected.filter((s) => s.cluster.mustRead)
    const rest = selected
      .filter((s) => !s.cluster.mustRead)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, cap - must.length))
    selected = [...must, ...rest]
  }
  const order = new Map<string, number>(SECTIONS.map((s, i) => [s, i]))
  selected.sort(
    (a, b) =>
      (order.get(a.section) ?? 99) - (order.get(b.section) ?? 99) ||
      b.score - a.score
  )
  return selected.map((s) => s.cluster)
}

// --- followed topics ------------------------------------------------------
// Pin a topic for about a week: matching stories get a capped,
// labeled ranking jump, then the pin auto-expires.

export interface FollowedTopic {
  topic: string
  /** ISO date/datetime the pin stops applying. */
  expiresAt: string
}

export const FOLLOW_BOOST = 1.2
export const FOLLOW_DEFAULT_DAYS = 7
export const FOLLOW_MAX_DAYS = 14

export function activeFollowedTopics(
  topics: FollowedTopic[] | null | undefined,
  now: Date
): FollowedTopic[] {
  return (topics ?? []).filter((t) => {
    const expiry = new Date(t.expiresAt).getTime()
    return t.topic?.trim() && Number.isFinite(expiry) && expiry > now.getTime()
  })
}

export function followExpiry(now: Date, days = FOLLOW_DEFAULT_DAYS): string {
  const clamped = Math.max(
    1,
    Math.min(FOLLOW_MAX_DAYS, Math.floor(days) || FOLLOW_DEFAULT_DAYS)
  )
  return new Date(now.getTime() + clamped * 86_400_000).toISOString()
}

export function matchFollowedTopic(
  story: { topic?: string | null; item: { title: string; summary: string } },
  followed: FollowedTopic[]
): FollowedTopic | null {
  if (!followed.length) return null
  const topicTokens = titleTokens(story.topic ?? '')
  const haystack = ` ${story.topic ?? ''} ${story.item.title} ${story.item.summary} `.toLowerCase()
  for (const pin of followed) {
    const pinTokens = [...titleTokens(pin.topic)]
    if (!pinTokens.length) continue
    const inTopic = pinTokens.every((t) => topicTokens.has(t))
    const inText = pinTokens.every((t) => haystack.includes(t))
    if (inTopic || inText) return pin
  }
  return null
}

// --- developing stories ---------------------------------------------------
// Match a fresh story against prior editions' clusters/topics.
// A match labels it Update; novelty (AI when available, title
// distance as fallback) decides whether it sinks.

export interface PriorCoverage {
  topic: string | null
  title: string
  editionDate: string
}

export function matchPriorCoverage(
  story: { topic?: string | null; title: string },
  prior: PriorCoverage[]
): PriorCoverage | null {
  const topic = story.topic?.trim().toLowerCase()
  let best: PriorCoverage | null = null
  let bestScore = 0
  for (const p of prior) {
    let score = titleSimilarity(story.title, p.title)
    if (topic && p.topic?.trim().toLowerCase() === topic) {
      score = Math.max(score, 0.9)
    }
    if (score >= 0.5 && score > bestScore) {
      best = p
      bestScore = score
    }
  }
  return best
}

/** Fallback novelty: a near-identical headline to prior coverage
 *  has little new in it; a divergent one is a real development. */
export function fallbackNovelty(
  title: string,
  priorTitle: string
): number {
  return Math.round((1 - titleSimilarity(title, priorTitle)) * 100)
}

// --- disagreement fallback ------------------------------------------------
// AI names framing differences when it groups; without AI, only
// a grouped cluster whose headlines genuinely diverge earns the
// line, and it quotes the headlines rather than inventing spin.

export function fallbackDisagreement(
  members: Array<{
    title: string
    outlet: string | null
    feedTitle: string
    summary?: string
  }>
): string | null {
  if (members.length < 2) return null
  const [first, ...rest] = members
  // Only a genuinely same-story cluster can frame differently;
  // divergent headlines with no shared evidence are unrelated
  // stories, not a disagreement.
  const divergent = rest.find(
    (m) =>
      sameStoryEvidence(first, m) &&
      titleSimilarity(first.title, m.title) < 0.35
  )
  if (!divergent) return null
  const name = (m: (typeof members)[number]) => m.outlet ?? m.feedTitle
  return `Framed differently — ${name(first)}: “${first.title}” · ${name(divergent)}: “${divergent.title}”`
}

// --- corrections watch ------------------------------------------------------

const CORRECTION_RE =
  /\b(correction|corrected|retraction|retracted|clarification|editor'?s note|we regret the error|an earlier version)\b/i

export function isCorrectionText(title: string, summary = ''): boolean {
  return CORRECTION_RE.test(`${title} ${summary}`)
}

/** A correction item matches a story already read/saved when the
 *  headlines are clearly the same story (correction wording
 *  stripped before comparing). */
export function matchCorrectionTarget(
  correction: { title: string },
  prior: Array<{ id: string; title: string }>
): string | null {
  const stripped = correction.title
    .replace(/^(correction|retraction|clarification)\s*:\s*/i, '')
  let best: string | null = null
  let bestScore = 0
  for (const p of prior) {
    const score = titleSimilarity(stripped, p.title)
    if (score >= 0.5 && score > bestScore) {
      best = p.id
      bestScore = score
    }
  }
  return best
}

// --- Sunday long read --------------------------------------------------------
// Not a Sunday edition: one high-importance essay from the prior
// week, surfaced Sunday as a single labeled pick. The weekday
// publish rule is unchanged; nothing is fetched for it.

export interface SundayCandidate {
  id: string
  section: string | null
  longTermImportance?: number | null
  wordCount: number
  editionDate: string | null
  handled: boolean
  placement?: string | null
}

export const isSunday = (dateKey: string): boolean =>
  parseDateKeyUTC(dateKey).getUTCDay() === 0

export function selectSundayLongRead<T extends SundayCandidate>(
  candidates: T[],
  dateKey: string
): T | null {
  if (!isSunday(dateKey)) return null
  const weekAgo = shiftDateKey(dateKey, -7)
  const eligible = candidates.filter(
    (c) =>
      !c.handled &&
      c.placement !== 'clustered' &&
      c.editionDate != null &&
      c.editionDate >= weekAgo &&
      c.editionDate < dateKey &&
      (migrateSection(c.section) === 'Essays' ||
        (c.wordCount >= 1500 && (c.longTermImportance ?? 0) >= 70))
  )
  eligible.sort(
    (a, b) =>
      (b.longTermImportance ?? 0) - (a.longTermImportance ?? 0) ||
      b.wordCount - a.wordCount
  )
  return eligible[0] ?? null
}

// --- source health -------------------------------------------------------------
// Per feed/intake source, for the Feeds view: last success, how
// much it contributed, and its share of the paper (front +
// sections — the per-section-cap winners) over the window the
// caller supplies (service: last 30 days of placed items).

export interface SourceHealth {
  lastSuccessAt: string | null
  contributed: number
  inPaper: number
  /** 0-1 share of all in-paper stories in the window. */
  paperShare: number
}

export function sourceHealth(
  feeds: Array<{
    id: string
    lastFetchedAt?: Date | string | null
    lastIntakeAt?: Date | string | null
    lastError?: string | null
  }>,
  placedItems: Array<{ feedId: string; placement: string | null }>
): Record<string, SourceHealth> {
  const inPaperTotal = placedItems.filter(
    (i) => i.placement && i.placement !== 'also' && i.placement !== 'clustered'
  ).length
  const out: Record<string, SourceHealth> = {}
  for (const feed of feeds) {
    const mine = placedItems.filter((i) => i.feedId === feed.id)
    const inPaper = mine.filter(
      (i) =>
        i.placement && i.placement !== 'also' && i.placement !== 'clustered'
    ).length
    const success = feed.lastIntakeAt ?? (!feed.lastError ? feed.lastFetchedAt : null)
    out[feed.id] = {
      lastSuccessAt: success
        ? new Date(success).toISOString()
        : null,
      contributed: mine.filter((i) => i.placement !== 'clustered').length,
      inPaper,
      paperShare: inPaperTotal ? inPaper / inPaperTotal : 0,
    }
  }
  return out
}


// --- per-feed scoring ---------------------------------------------------------
// All-time (persisted in item history) score per feed, so a feed
// that never makes the paper or is never saved can be trimmed
// later. Suggest-only: trimCandidates flags, never deletes.
// placed = section/front placement (the top); also = also-in-feeds.
// placementRate = placed / (placed + also); saveRate = saved / placed.

export interface FeedStatItem {
  feedId: string
  editionDate?: string | null
  placement?: string | null
  readAt?: Date | string | null
  readLaterAt?: Date | string | null
  dismissedAt?: Date | string | null
  emailedAt?: Date | string | null
  looseEndsAt?: Date | string | null
  feedback?: number | null
}

export interface FeedStats {
  fetched: number
  placed: number
  alsoInFeeds: number
  clustered: number
  read: number
  saved: number
  dismissed: number
  thumbsUp: number
  thumbsDown: number
  emailed: number
  looseEnds: number
  editionsActive: number
  editionsSincePlaced: number | null
  lastPlacedDate: string | null
  lastSavedDate: string | null
  placementRate: number | null
  saveRate: number | null
  trimCandidate: boolean
  trimReasons: string[]
}

const isPlaced = (placement?: string | null): boolean =>
  !!placement &&
  placement !== 'also' &&
  placement !== 'clustered' &&
  placement !== 'outside-window'

export function feedStats(
  feedIds: string[],
  items: FeedStatItem[],
  editionDates: string[]
): Record<string, FeedStats> {
  const dates = [...new Set(editionDates)].sort()
  const out: Record<string, FeedStats> = {}
  for (const feedId of feedIds) {
    const mine = items.filter((i) => i.feedId === feedId)
    const placedItems = mine.filter((i) => isPlaced(i.placement))
    const also = mine.filter((i) => i.placement === 'also').length
    const savedItems = mine.filter((i) => i.readLaterAt)
    const activeDates = new Set(
      mine.map((i) => i.editionDate).filter(Boolean) as string[]
    )
    const lastPlacedDate =
      placedItems
        .map((i) => i.editionDate)
        .filter(Boolean)
        .sort()
        .at(-1) ?? null
    const lastSavedDate =
      savedItems
        .map((i) => new Date(i.readLaterAt as string).toISOString().slice(0, 10))
        .sort()
        .at(-1) ?? null
    const editionsSincePlaced = lastPlacedDate
      ? dates.filter((d) => d > lastPlacedDate).length
      : activeDates.size || null
    const considered = placedItems.length + also
    const placementRate = considered ? placedItems.length / considered : null
    const saveRate = placedItems.length
      ? savedItems.length / placedItems.length
      : null
    const trimReasons: string[] = []
    if (activeDates.size >= 5 && placedItems.length === 0)
      trimReasons.push(`never placed in ${activeDates.size} editions`)
    else if (
      editionsSincePlaced != null &&
      editionsSincePlaced >= 10 &&
      activeDates.size >= 10
    )
      trimReasons.push(`not placed in last ${editionsSincePlaced} editions`)
    if (activeDates.size >= 5 && placedItems.length >= 5 && savedItems.length === 0)
      trimReasons.push('placed but never saved')
    if (
      considered >= 50 &&
      placementRate != null &&
      placementRate < 0.02 &&
      savedItems.length === 0
    )
      trimReasons.push('placement under 2%, never saved')
    out[feedId] = {
      fetched: mine.length,
      placed: placedItems.length,
      alsoInFeeds: also,
      clustered: mine.filter((i) => i.placement === 'clustered').length,
      read: mine.filter((i) => i.readAt).length,
      saved: savedItems.length,
      dismissed: mine.filter((i) => i.dismissedAt).length,
      thumbsUp: mine.filter((i) => i.feedback === 1).length,
      thumbsDown: mine.filter((i) => i.feedback === -1).length,
      emailed: mine.filter((i) => i.emailedAt).length,
      looseEnds: mine.filter((i) => i.looseEndsAt).length,
      editionsActive: activeDates.size,
      editionsSincePlaced,
      lastPlacedDate,
      lastSavedDate,
      placementRate,
      saveRate,
      trimCandidate: trimReasons.length > 0,
      trimReasons,
    }
  }
  return out
}

// --- why this rank ---------------------------------------------------------------
// The complete, quiet explanation: both scores, affinity, every
// blend part, and the rationale. Shown on demand only.

export interface WhyThisRank {
  score: number | null
  longTermImportance: number | null
  interestingness: number | null
  vitriol: number | null
  weirdness: number | null
  affinity: number | null
  novelty: number | null
  followedTopic: string | null
  updateOfDate: string | null
  rationale: string | null
  reasons: string[]
  breakdown: Record<string, number>
}

export function whyThisRank(story: {
  score?: number | null
  longTermImportance?: number | null
  interestingness?: number | null
  vitriol?: number | null
  weirdness?: number | null
  novelty?: number | null
  followedTopic?: string | null
  updateOfDate?: string | null
  longTermRationale?: string | null
  reasons?: string[] | null
  breakdown?: Record<string, number> | null
}): WhyThisRank {
  const breakdown = story.breakdown ?? {}
  return {
    score: story.score ?? null,
    longTermImportance: story.longTermImportance ?? null,
    interestingness: story.interestingness ?? null,
    vitriol: story.vitriol ?? null,
    weirdness: story.weirdness ?? null,
    affinity: breakdown.affinity ?? null,
    novelty: story.novelty ?? null,
    followedTopic: story.followedTopic ?? null,
    updateOfDate: story.updateOfDate ?? null,
    rationale: story.longTermRationale ?? null,
    reasons: story.reasons ?? [],
    breakdown,
  }
}

// --- CLI --------------------------------------------------------------------------

export function parseEditionCliArgs(argv: string[]): {
  command: 'regenerate'
  date: string | null
} {
  const [command, ...rest] = argv
  if (command !== 'regenerate') {
    throw new Error(
      'Usage: edition regenerate [--date YYYY-MM-DD]  (bypasses the weekday gate; handled/thumbs preserved)'
    )
  }
  let date: string | null = null
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--date') {
      date = rest[i + 1] ?? null
      i++
    } else if (rest[i].startsWith('--date=')) {
      date = rest[i].slice('--date='.length)
    } else {
      throw new Error(`Unknown argument: ${rest[i]}`)
    }
  }
  if (date != null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('--date must be YYYY-MM-DD')
  }
  return { command, date }
}
