// Fetch a web page and extract the article from it, Instapaper-style.
//
// Pure module: no DB, no Commonplace models. The article controllers own
// persistence; this file owns URL normalization, SSRF checks, the HTTP
// fetch, and HTML -> Markdown extraction (Readability over linkedom,
// turndown for Markdown), with JSON-LD and meta-tag fallbacks when
// Readability comes up short.
//
// SSRF note: assertPublicUrl resolves DNS and rejects private addresses,
// and fetchArticle re-validates every redirect hop, but the eventual
// fetch() resolves DNS again on its own — a hostname that flips to a
// private address between check and connect (DNS rebinding) is not
// pinned out. Closing that needs a custom agent that dials the checked
// IP; accepted for v1 on a single-user server, noted here so it is a
// decision, not an oversight.
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import TurndownService from 'turndown'

export type FetchStatus = 'ok' | 'partial' | 'failed'

export interface ExtractedArticle {
  title: string | null
  byline: string | null
  siteName: string | null
  excerpt: string | null
  markdown: string
  wordCount: number
  publishedYear: number | null
  canonicalUrl: string | null
  status: FetchStatus
  error: string | null
}

export type DnsResolver = (hostname: string) => Promise<string[]>

export interface FetchArticleOptions {
  resolver?: DnsResolver
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxBytes?: number
  maxRedirects?: number
  // Host-suffix -> Cookie header, for subscriptions the owner holds.
  // Defaults to ARTICLE_FETCH_COOKIES_JSON env (deployment config,
  // never committed). Sent only to matching https hosts.
  cookies?: Record<string, string>
}

export function cookieHeaderFor(
  hostname: string,
  cookies: Record<string, string>
): string | undefined {
  const host = hostname.toLowerCase()
  for (const [suffix, value] of Object.entries(cookies)) {
    const sfx = suffix.toLowerCase().replace(/^\./, '')
    if (host === sfx || host.endsWith('.' + sfx)) return value
  }
  return undefined
}

function envCookies(): Record<string, string> {
  try {
    const raw = process.env.ARTICLE_FETCH_COOKIES_JSON
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'mc_cid',
  'mc_eid', 'igshid', 'ref_src', 'ref_url', '_ga', 'yclid', 'twclid',
  'li_fat_id', 's_cid', 'vero_id', 'oly_anon_id', 'oly_enc_id',
  // Dow Jones / WSJ-style referral tag (mod=article_inline etc.) and
  // other pure referral/analytics tags. Identifying params (id,
  // abstract_id, page, ...) are deliberately not in this list.
  'mod', 'spm', 'scm', '_hsenc', '_hsmi', 'mkt_tok', 'rb_clickid',
  's_kwcid', 'ef_id', 'gclsrc', 'gad_source', 'sr_share', 'cmpid',
  'icid', 'ncid',
])
const TRACKING_PREFIXES = ['utm_', 'pk_', 'matomo_', 'piwik_', 'hsa_']
const isTrackingParam = (key: string) => {
  const k = key.toLowerCase()
  return TRACKING_PARAMS.has(k) || TRACKING_PREFIXES.some((p) => k.startsWith(p))
}

// Canonical form for dedupe: https scheme, lowercase host, no www, no
// default port, no fragment, tracking params gone, remaining params
// sorted, no trailing slash (except root). Returns null for anything
// that is not an http(s) URL.
export function normalizeUrl(raw: string | null | undefined): string | null {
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
    .filter(([k]) => !isTrackingParam(k))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  url.search = ''
  for (const [k, v] of params) url.searchParams.append(k, v)
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '')
  return url.toString()
}

// The stored article (if any) that a save of `targets` (the saved URL
// and/or its extracted canonical URL) refers to: a candidate matches
// when its stored url or canonicalUrl normalizes to any target. This
// is what lets a bookmarklet save upgrade an existing partial/failed
// article instead of duplicating it, including legacy rows stored
// before a tracking param was stripped. Pure; the controller supplies
// candidates narrowed by host+path.
export function matchArticleByUrl<
  T extends { url?: string | null; canonicalUrl?: string | null },
>(candidates: T[], targets: Array<string | null | undefined>): T | null {
  const wanted = new Set(
    targets.map((t) => normalizeUrl(t)).filter((t): t is string => Boolean(t))
  )
  if (!wanted.size) return null
  for (const candidate of candidates) {
    for (const stored of [candidate.url, candidate.canonicalUrl]) {
      const normalized = normalizeUrl(stored)
      if (normalized && wanted.has(normalized)) return candidate
    }
  }
  return null
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null
    const v = Number(p)
    if (v > 255) return null
    n = n * 256 + v
  }
  return n
}

const IPV4_PRIVATE: Array<[string, number]> = [
  ['0.0.0.0', 8], // "this host" / unspecified block
  ['10.0.0.0', 8], // RFC1918
  ['100.64.0.0', 10], // CGNAT shared address space
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, incl. cloud metadata 169.254.169.254
  ['172.16.0.0', 12], // RFC1918
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay (deprecated)
  ['192.168.0.0', 16], // RFC1918
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, incl. 255.255.255.255
]

// True for loopback / private / link-local / CGNAT / metadata /
// otherwise non-public addresses, v4 and v6 (incl. v4-mapped v6).
// Unparseable input counts as private: fail closed.
export function isPrivateIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]
  const kind = isIP(clean)
  if (kind === 4) {
    const n = ipv4ToInt(clean)
    if (n === null) return true
    return IPV4_PRIVATE.some(([base, bits]) => {
      const b = ipv4ToInt(base) as number
      const shift = 32 - bits
      return Math.floor(n / 2 ** shift) === Math.floor(b / 2 ** shift)
    })
  }
  if (kind === 6) {
    if (clean === '::' || clean === '::1') return true
    const mapped = clean.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPrivateIp(mapped[1])
    const first = clean.split(':')[0]
    const head = first === '' ? 0 : parseInt(first, 16)
    if (Number.isNaN(head)) return true
    if ((head & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
    if ((head & 0xfe00) === 0xfc00) return true // fc00::/7 unique-local
    if ((head & 0xff00) === 0xff00) return true // ff00::/8 multicast
    if (clean.startsWith('2001:db8:') || clean === '2001:db8::') return true // documentation
    if (clean.startsWith('64:ff9b:')) return true // NAT64 well-known prefix
    return false
  }
  return true
}

const defaultResolver: DnsResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true })
  return records.map((r) => r.address)
}

export class SsrfError extends Error {
  readonly status = 400
  constructor(message: string) {
    super(message)
    this.name = 'SsrfError'
  }
}

// Throws SsrfError unless `raw` is an http(s) URL whose host is public:
// no credentials, no localhost/*.local/*.internal names, and every DNS
// answer (or the literal IP) outside the private ranges above.
export async function assertPublicUrl(
  raw: string,
  resolver: DnsResolver = defaultResolver
): Promise<URL> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new SsrfError('Invalid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfError('Only http and https URLs can be saved')
  }
  if (url.username || url.password) {
    throw new SsrfError('URLs with credentials cannot be saved')
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new SsrfError('That host is not public')
  }
  const literal = host.replace(/^\[|\]$/g, '')
  if (isIP(literal)) {
    if (isPrivateIp(literal)) throw new SsrfError('That address is not public')
    return url
  }
  let addresses: string[]
  try {
    addresses = await resolver(host)
  } catch {
    throw new SsrfError(`Could not resolve ${host}`)
  }
  if (!addresses.length) throw new SsrfError(`Could not resolve ${host}`)
  if (addresses.some((a) => isPrivateIp(a))) {
    throw new SsrfError('That host resolves to a non-public address')
  }
  return url
}

export function countWords(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean)
  return text.trim() ? words.length : 0
}

// Should a fresh extraction replace the stored one? Status rank first
// (ok > partial > failed), then word count within a rank. A failed or
// partial re-save never clobbers a good body; an equal extraction is
// not better, so re-saving the same page is a no-op for the text.
const STATUS_RANK: Record<FetchStatus, number> = { failed: 0, partial: 1, ok: 2 }

export function isBetterExtraction(
  existing: { fetchStatus: FetchStatus; wordCount: number; markdown?: string | null },
  extracted: { status: FetchStatus; wordCount: number; markdown?: string | null }
): boolean {
  const rankDiff = STATUS_RANK[extracted.status] - STATUS_RANK[existing.fetchStatus]
  if (rankDiff !== 0) return rankDiff > 0
  if (extracted.status === 'failed') return false
  if (extracted.wordCount > existing.wordCount) return true
  // Same text, better structure: a plain-text save (feed/import) that
  // lost blockquotes and links upgrades to a structured extraction
  // of comparable length.
  const structure = (md?: string | null) =>
    (md?.match(/^> /gm)?.length ?? 0) + (md?.match(/\]\(/g)?.length ?? 0)
  return (
    extracted.wordCount >= existing.wordCount * 0.9 &&
    structure(extracted.markdown) > structure(existing.markdown)
  )
}

// Dow Jones (WSJ / Barron's / MarketWatch) inline stock widgets —
// "chiclets" — extract as a run of market-data links after the company
// name: [Tenaris](…/market-data/stock/ts?mod=article_chiclet)
// [TS 0.28%increase; up pointing triangle](same), or Barron's form
// [NIO](…)[](…) [NIO](…) [ \-3.31% ](…)reported. The name is article
// text; the ticker, the day's percent move, and the screen-reader
// triangle phrase are furniture, and stale the moment they are saved.
// Keep the first non-widget text in each run of adjacent ticker links
// (a lone [CBRE](…) is the mention itself), drop the rest, and repair
// the spacing where the widget was glued to the next word. Ordinary
// links, including other market-data pages mentioned in prose, stay.
const TICKER_HREF =
  /article_chiclet|\/market-data\/(?:stocks?|index(?:es)?|quotes|etfs?|futures|mutualfunds?|currenc(?:y|ies)|bonds?)\//i
const TICKER_WIDGET_TEXT =
  /^(?:[+\\-]?-?\d+(?:\.\d+)?%|[A-Z][A-Z0-9.]{0,5}\s+[+\\-]?-?\d+(?:\.\d+)?%(?:\s*(?:increase|decrease);.*)?)$/i

export function cleanTickerWidgets(md: string): string {
  if (!/article_chiclet|market-data|pointing triangle/i.test(md)) return md
  const linkRe = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g
  interface TickerLink { start: number; end: number; text: string }
  const links: TickerLink[] = []
  for (const m of md.matchAll(linkRe)) {
    if (!TICKER_HREF.test(m[2])) continue
    links.push({
      start: m.index,
      end: m.index + m[0].length,
      text: m[1].replace(/\s+/g, ' ').trim(),
    })
  }
  const isWidget = (l: TickerLink) =>
    !l.text || TICKER_WIDGET_TEXT.test(l.text) || /pointing triangle/i.test(l.text)
  const isTickerOnly = (l: TickerLink) => /^[A-Z0-9.]{1,6}$/.test(l.text)
  let out = ''
  let cursor = 0
  for (let i = 0; i < links.length;) {
    // A run is ticker links separated by whitespace only — Barron's
    // extraction puts paragraph breaks between the chiclet's parts.
    // It extends only into widget-shaped links (empty, percent,
    // ticker+percent, or a bare ticker after the name / before a
    // percent), never into the next company name, so two mentions in
    // adjoining paragraphs stay two mentions.
    let j = i
    while (j + 1 < links.length) {
      const gap = md.slice(links[j].end, links[j + 1].start)
      if (!/^\s*$/.test(gap)) break
      const next = links[j + 1]
      const after = links[j + 2]
      const percentFollows =
        after !== undefined &&
        /^\s*$/.test(md.slice(next.end, after.start)) &&
        isWidget(after)
      const runHasName = links.slice(i, j + 1).some((l) => !isWidget(l))
      if (isWidget(next) || (isTickerOnly(next) && (runHasName || percentFollows))) j++
      else break
    }
    const run = links.slice(i, j + 1)
    const kept = run.find(
      (l) => l.text && !TICKER_WIDGET_TEXT.test(l.text) && !/pointing triangle/i.test(l.text)
    )
    out += md.slice(cursor, run[0].start)
    if (kept) out += kept.text
    cursor = run[run.length - 1].end
    // The widget often sits flush against the next word (")reported");
    // dropping it must not glue the name to that word. Likewise a
    // dropped run between spaces leaves one space, not two, and none
    // before punctuation.
    const next = md[cursor] ?? ''
    if (kept && /[A-Za-z0-9]/.test(next)) out += ' '
    if (!kept && out.endsWith(' ') && /[\s,.;:!?)]/.test(next)) out = out.slice(0, -1)
    i = j + 1
  }
  out += md.slice(cursor)
  // Unlinked form (JSON-LD bodies, pasted text): the screen-reader
  // phrase with its ticker and percent, or the phrase alone.
  return out
    .replace(
      /\s*\b[A-Z][A-Z0-9.]{0,5}\s+[+-]?\d+(?:\.\d+)?%(?:increase|decrease);\s*(?:red\s+|green\s+)?(?:up|down)\s+pointing triangle\b/g,
      ''
    )
    .replace(/\s*\d+(?:\.\d+)?%(?:increase|decrease);\s*(?:red\s+|green\s+)?(?:up|down)\s+pointing triangle\b/g, '')
}

// Markdown -> speakable plain text for a future TTS reader: links keep
// their text, images drop out, headings/list items/blockquotes become
// their own paragraphs, code fences keep their code.
export function markdownToPlainText(md: string): { text: string; paragraphs: string[] } {
  // Ticker widgets saved before the cleanup still must not be spoken.
  const withoutCodeFences = cleanTickerWidgets(md).replace(/```[^\n]*\n([\s\S]*?)```/g, '\n\n$1\n\n')
  const paragraphs: string[] = []
  for (const block of withoutCodeFences.split(/\n\s*\n/)) {
    const lines = block
      .split('\n')
      .map((line) =>
        line
          .replace(/^\s{0,3}#{1,6}\s+/, '')
          .replace(/^\s*>\s?/, '')
          .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
          // Footnote definition marker: keep the note text (it is
          // read at the end, where the definitions sit), never the
          // "[^1]:" label.
          .replace(/^\s*\[\^[^\]]+\]:\s?/, '')
          .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/, '')
      )
    const text = lines
      .join(' ')
      // Linked images [![alt](img)](link) drop entirely, link and
      // all — dropping only the image left [](link) bracket noise
      // that TTS read aloud. Empty-alt links are the same leftover.
      .replace(/\[\s*!\[[^\]]*\]\([^)]*\)\s*\]\([^)]*\)/g, '')
      .replace(/\[\s*!\[[^\]]*\]\([^)]*\)\s*\]\[[^\]]*\]/g, '')
      .replace(/\[\]\([^)]*\)/g, '')
      .replace(/\[\]\[[^\]]*\]/g, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // images: drop entirely
      // Footnote references are not spoken: neither the markdown
      // form nor legacy stored anchors ([1](#ipfootnote0), Substack
      // and WordPress endnote links, definition backlinks), whose
      // bare numbers TTS otherwise reads as body text.
      .replace(/\[\^[^\]]+\]/g, '')
      .replace(
        /\[(?:\\.|[^\]])*\]\([^)]*#[^)]*(?:footnote|ipfootnote|_edn|cite_note)[^)]*\)/gi,
        ''
      )
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links: keep text
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
      .replace(/<[^>]+>/g, ' ')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/(\*|_)(.*?)\1/g, '$2')
      .replace(/~~(.*?)~~/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
    if (text) paragraphs.push(text)
  }
  return { text: paragraphs.join('\n\n'), paragraphs }
}

const cleanText = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  const t = v.replace(/\s+/g, ' ').trim()
  return t || null
}

export function cleanByline(raw: string | null | undefined): string | null {
  const t = cleanText(raw)
  if (!t) return null
  let name = t
    .replace(/^by\s+/i, '')
    // Substack-style bylines glue a relative timestamp on: "Jason
    // Furman3 hours ago".
    .replace(/\s*\d+\s*(minutes?|mins?|hours?|days?|weeks?|months?|years?)\s*ago\s*$/i, '')
    .replace(/\s+photo illustration by\s+.*$/i, '')
    .replace(/\s+photograph by\s+.*$/i, '')
    .trim()
  // All-caps bylines ("JASON FURMAN") title-case; keep short acronyms.
  if (name && name === name.toUpperCase() && /[A-Z]{4,}/.test(name)) {
    name = name
      .toLowerCase()
      .replace(/(^|[\s'-])([a-z])/g, (_, p, c) => p + c.toUpperCase())
      // "CALDER MCHUGH" -> Calder McHugh, not Mchugh.
      .replace(/\bMc([a-z])/g, (_, c) => `Mc${c.toUpperCase()}`)
  }
  return name || null
}

function yearOf(raw: unknown): number | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) {
    const m = String(raw).match(/\b(1[5-9]\d\d|20\d\d)\b/)
    return m ? Number(m[1]) : null
  }
  const y = d.getUTCFullYear()
  return y >= 1500 && y <= 2100 ? y : null
}

type JsonLd = Record<string, unknown>

function jsonLdObjects(document: Document): JsonLd[] {
  const out: JsonLd[] = []
  const visit = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(visit)
    if (!v || typeof v !== 'object') return
    const obj = v as JsonLd
    out.push(obj)
    if (obj['@graph']) visit(obj['@graph'])
  }
  document.querySelectorAll('script[type="application/ld+json"]').forEach((el) => {
    try {
      visit(JSON.parse(el.textContent || ''))
    } catch {
      // A broken JSON-LD block is the page's problem, not ours.
    }
  })
  return out
}

function jsonLdArticle(document: Document): JsonLd | null {
  const objs = jsonLdObjects(document)
  const typed = objs.filter((o) => {
    const t = o['@type']
    const types = Array.isArray(t) ? t : [t]
    return types.some(
      (x) => typeof x === 'string' && /article|blogposting|newsarticle|report/i.test(x)
    )
  })
  return (
    typed.find((o) => cleanText(o.articleBody)) ??
    typed[0] ??
    objs.find((o) => cleanText(o.articleBody)) ??
    null
  )
}

function nameOf(v: unknown): string | null {
  if (typeof v === 'string') return cleanText(v)
  if (Array.isArray(v)) {
    const names = v.map(nameOf).filter(Boolean)
    return names.length ? names.join(', ') : null
  }
  if (v && typeof v === 'object') return cleanText((v as JsonLd).name)
  return null
}

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
})
turndown.remove(['script', 'style', 'noscript', 'iframe', 'form', 'nav', 'aside', 'footer'])

// Newsletter boilerplate is page chrome, not article text: button
// paragraphs (Subscribe / Share / Leave a comment), subscribe
// widgets, and tracking pixels. Image-only links (Substack's
// figure form) unwrap to the image itself, so saved Markdown
// carries the picture instead of a link to a picture page.
const BOILERPLATE_LABELS = new Set([
  'subscribe', 'subscribe now', 'share', 'share this post',
  'leave a comment', 'view comments', 'like', 'restack',
  'sign in', 'join now', 'get the app',
])

function stripNewsletterBoilerplate(document: Document) {
  document
    .querySelectorAll(
      '[class*="subscription-widget"], [class*="subscribe-widget"], ' +
        '[class*="paid-subscription-widget"], [class*="share-dialog"]'
    )
    .forEach((el) => el.remove())
  document.querySelectorAll('a[href]').forEach((el) => {
    const img = el.querySelector('img')
    const label = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()
    if (img && !label) {
      el.replaceWith(img)
      return
    }
    if (!BOILERPLATE_LABELS.has(label)) return
    const className = el.getAttribute('class') || ''
    const parentText = (el.parentElement?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
    if (/(^|\s)button(\s|$)/.test(className) || parentText === label) el.remove()
  })
}

// Footnotes. Source pages mark them up a dozen ways — Substack
// (a.footnote-anchor -> div.footnote with a backlink and a
// .footnote-content), WordPress endnotes (_edn1 / _ednref1),
// Instapaper's ipfootnote anchors, Wikipedia-style sup.reference ->
// li#cite_note-…, and the generic sup > a[href^="#"] paired with an
// element whose id matches. Turndown alone keeps them as ordinary
// links: full-size numbers inline, dead #anchors (or, when the href
// arrived absolute, links that leave the reader for the original
// site), and definition text dumped unmarked at the end.
//
// Convert to markdown footnotes instead: [^n] inline, [^n]: text
// definitions collected at the end, numbered in order of first
// reference. A reference whose definition is missing still becomes
// [^n] (the reader renders it as a plain superscript, no dead link);
// a definition nobody references stays where it is with its backlink
// unwrapped, so no text is lost either way.
const FOOTNOTE_BACKLINK_FRAGMENT =
  /footnote-anchor|_ednref|fnref|cite_ref|backref/i
const FOOTNOTE_FRAGMENT =
  /footnote|ipfootnote|_edn\d|cite_note|endnote/i

function fragmentOf(href: string): string | null {
  const at = href.indexOf('#')
  if (at < 0) return null
  const raw = href.slice(at + 1)
  if (!raw) return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

// The block that holds a definition's text. The id usually sits on
// the block itself (div.footnote, li#cite_note-1); when it sits on an
// inner anchor/span, the enclosing block is the definition.
function definitionContainer(target: Element): Element {
  if (/^(LI|DIV|SECTION|ARTICLE|TD|BLOCKQUOTE|P)$/.test(target.tagName)) {
    return target
  }
  return target.closest('li, p, div, section, td, blockquote') ?? target
}

// Readability prunes short definition blocks from some pages, so
// definitions are also collected from the original document before
// it runs. byId: fragment -> definition container HTML for every
// referenced definition; orphans: footnote-class containers nobody
// references. extractFootnotes falls back to these when the
// extracted body lost the definition, so note text is not lost.
export interface FootnoteFallback {
  byId: Map<string, string>
  orphans: Array<{ id: string; html: string }>
}

function isFootnoteRefShape(a: Element, fragment: string): boolean {
  const className = a.getAttribute('class') || ''
  if (/backref|backlink|footnote-number/i.test(className)) return false
  const text = (a.textContent || '').replace(/\s+/g, ' ').trim()
  const numericText = /^[[(]?\d{1,4}[\]).]?$/.test(text) || /^[†‡*]+$/.test(text)
  return (
    !!a.closest('sup') ||
    /footnote|endnote|reference/i.test(className) ||
    FOOTNOTE_FRAGMENT.test(fragment) ||
    /^fn[-_:]?\d+$/i.test(fragment) ||
    numericText
  )
}

export function collectFootnoteFallback(document: Document): FootnoteFallback {
  const byId = new Map<string, string>()
  document.querySelectorAll('a[href]').forEach((a) => {
    const fragment = fragmentOf(a.getAttribute('href') || '')
    if (!fragment || FOOTNOTE_BACKLINK_FRAGMENT.test(fragment)) return
    if (!isFootnoteRefShape(a, fragment)) return
    const target = document.getElementById(fragment)
    if (!target || target.tagName === 'A' || byId.has(fragment)) return
    const container = definitionContainer(target)
    if ((container.textContent || '').length > 6000) return
    if (container.querySelectorAll('p, li, h1, h2, h3').length > 6) return
    byId.set(fragment, container.outerHTML)
  })
  const orphans: FootnoteFallback['orphans'] = []
  document
    .querySelectorAll('div[id], li[id], section[id], p[id]')
    .forEach((el) => {
      const id = el.getAttribute('id') || ''
      const tokens = (el.getAttribute('class') || '').split(/\s+/)
      if (!tokens.some((t) => /^(footnote|footnotes|endnote|endnotes)$/i.test(t))) return
      if (byId.has(id)) return
      if ((el.textContent || '').length > 6000) return
      orphans.push({ id, html: el.outerHTML })
    })
  return { byId, orphans }
}

// Replace footnote references with placeholder tokens (turndown
// passes private-use characters through untouched) and lift the
// definitions out of the document. Returns the definition markdown
// in reference order; the caller swaps tokens for [^n] after
// turndown and appends the definitions.
function extractFootnotes(
  document: Document,
  baseUrl: string,
  fallback?: FootnoteFallback
): string[] {
  const byTarget = new Map<string, number>()
  const definitions = new Map<number, Element | string>()
  let next = 0

  for (const a of [...document.querySelectorAll('a[href]')]) {
    const href = a.getAttribute('href') || ''
    const fragment = fragmentOf(href)
    if (!fragment || FOOTNOTE_BACKLINK_FRAGMENT.test(fragment)) continue
    const className = a.getAttribute('class') || ''
    if (/backref|backlink|footnote-number/i.test(className)) continue
    // A numeric anchor inside a definition block pointing at another
    // footnote fragment is that definition's backlink (Instapaper's
    // form), not a reference.
    let ancestor = a.parentElement
    let insideDefinition = false
    while (ancestor) {
      const ancestorId = ancestor.getAttribute('id') || ''
      if (
        ancestorId &&
        ancestorId !== fragment &&
        (FOOTNOTE_FRAGMENT.test(ancestorId) || fallback?.byId.has(ancestorId))
      ) {
        insideDefinition = true
        break
      }
      ancestor = ancestor.parentElement
    }
    if (insideDefinition) continue
    const text = (a.textContent || '').replace(/\s+/g, ' ').trim()
    const numericText = /^[[(]?\d{1,4}[\]).]?$/.test(text) || /^[†‡*]+$/.test(text)
    const inSup = !!a.closest('sup')
    const footnoteClass = /footnote|endnote|reference/i.test(className)
    const footnoteFragment =
      FOOTNOTE_FRAGMENT.test(fragment) || /^fn[-_:]?\d+$/i.test(fragment)
    const target = document.getElementById(fragment)
    const fallbackHtml = target ? undefined : fallback?.byId.get(fragment)

    if (target || fallbackHtml) {
      // A link back to the reference anchor itself is a backlink,
      // not a reference. Ordinary in-page links (tables of contents)
      // have wordy text, no sup, and no footnote-shaped fragment.
      if (target?.tagName === 'A') continue
      if (!inSup && !footnoteClass && !footnoteFragment && !numericText) continue
    } else {
      // Unpaired: only convert when it is provably a footnote ref —
      // footnote-shaped fragment/class, or a bare number in a sup
      // pointing at a fragment that is not in the extracted body.
      const provable =
        footnoteFragment ||
        footnoteClass ||
        (inSup && href.startsWith('#')) ||
        (numericText && href.startsWith('#'))
      if (!provable) continue
    }

    let n = byTarget.get(fragment)
    if (n === undefined) {
      n = ++next
      byTarget.set(fragment, n)
      if (target) definitions.set(n, definitionContainer(target))
      else if (fallbackHtml) definitions.set(n, fallbackHtml)
    }
    const token = document.createTextNode(`\uE000${n}\uE001`)
    const sup = a.closest('sup')
    // Unwrap the sup too when it holds nothing but the reference, so
    // the token is not left superscripted twice over.
    if (sup && (sup.textContent || '').trim() === text) sup.replaceWith(token)
    else a.replaceWith(token)
  }

  // Unreferenced definitions Readability pruned: append them as
  // definitions so their text survives. Ones still in the body stay
  // in place (backlink unwrapped below).
  for (const orphan of fallback?.orphans ?? []) {
    if (document.getElementById(orphan.id)) continue
    definitions.set(++next, orphan.html)
  }

  const bodyText = (document.body?.textContent || '').replace(/\s+/g, ' ')
  const rendered: string[] = []
  for (const n of [...definitions.keys()].sort((x, y) => x - y)) {
    const stored = definitions.get(n) as Element | string
    const container =
      typeof stored === 'string'
        ? (parseHTML(`<html><body>${stored}</body></html>`).document.body
            .firstElementChild as unknown as Element)
        : stored
    if (!container) continue
    if (typeof stored === 'string') {
      // Readability sometimes keeps the definition text in the body
      // but strips its id. Lift that copy out so appending the
      // definition does not duplicate it; if the text is embedded
      // in a larger block, leave it and skip the append.
      const defText = (container.textContent || '').replace(/\s+/g, ' ').trim()
      const snippet = defText.slice(0, 60)
      if (snippet && bodyText.includes(snippet)) {
        const candidates = [
          ...document.querySelectorAll('p, li, div, section, td, blockquote'),
        ]
          .map((el) => ({
            el,
            text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
          }))
          .filter(
            ({ text }) =>
              text.includes(snippet) &&
              text.length <= defText.length + 10 &&
              !text.includes('\uE000')
          )
          .sort((a, b) => a.text.length - b.text.length)
        if (!candidates.length) continue
        candidates[0].el.remove()
      }
      absolutizeUrls(container, baseUrl)
    }
    // Safety: never lift out a container that is plainly more than
    // the definition (an id on an inner anchor whose nearest block
    // is the whole article), or one holding the reference itself
    // (a sidenote). The reference still converts; the definition
    // text stays in place rather than being swallowed.
    const blockCount = container.querySelectorAll('p, li, h1, h2, h3').length
    if (
      (container.textContent || '').includes(`\uE000${n}\uE001`) ||
      blockCount > 6
    ) {
      continue
    }
    const clone = container.cloneNode(true) as Element
    // Drop backlinks (to the reference anchor) from the note text;
    // keep every other link.
    clone.querySelectorAll('a[href]').forEach((a) => {
      const fragment = fragmentOf(a.getAttribute('href') || '')
      const className = a.getAttribute('class') || ''
      const text = (a.textContent || '').replace(/\s+/g, ' ').trim()
      if (
        (fragment && FOOTNOTE_BACKLINK_FRAGMENT.test(fragment)) ||
        /backref|backlink|footnote-number/i.test(className) ||
        // Instapaper-style backlink: a bare number pointing at a
        // footnote fragment, inside the definition itself.
        (fragment &&
          FOOTNOTE_FRAGMENT.test(fragment) &&
          /^[[(]?\d{1,4}[\]).]?$/.test(text))
      ) {
        a.remove()
      }
    })
    const md = turndown
      .turndown(clone.innerHTML)
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      // A leading bare marker ("1." / "[1]" / "^") left by a
      // definition whose number was plain text, not a backlink.
      .replace(/^(?:\[\d+\]|\d+[.)]|\^)\s+/, '')
    if (md) rendered.push(`[^${n}]: ${md.replace(/\n/g, '\n    ')}`)
    container.remove()
  }

  // Definitions nobody referenced stay in place; unwrap any backlink
  // still pointing out of the article so it cannot leave the reader.
  document.querySelectorAll('a[href]').forEach((a) => {
    const fragment = fragmentOf(a.getAttribute('href') || '')
    if (fragment && FOOTNOTE_BACKLINK_FRAGMENT.test(fragment)) {
      a.replaceWith(document.createTextNode(a.textContent || ''))
    }
  })

  return rendered
}

// Absolutize link/image URLs against the page so saved Markdown
// keeps working outside the site. Tracking pixels drop out.
function absolutizeUrls(root: Document | Element, baseUrl: string) {
  root.querySelectorAll('a[href]').forEach((el) => {
    const href = el.getAttribute('href')
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) return
    try {
      el.setAttribute('href', new URL(href, baseUrl).toString())
    } catch { /* keep as-is */ }
  })
  root.querySelectorAll('img').forEach((el) => {
    const src =
      el.getAttribute('src') ||
      el.getAttribute('data-src') ||
      el.getAttribute('srcset')?.split(',')[0]?.trim().split(/\s+/)[0]
    const width = Number(el.getAttribute('width'))
    const height = Number(el.getAttribute('height'))
    const isPixel =
      /pixel|spacer|tracking|\/open\?|open\.substack/i.test(src || '') ||
      (width > 0 && width <= 2 && height > 0 && height <= 2)
    if (!src || src.startsWith('data:') || isPixel) {
      el.remove()
      return
    }
    try {
      el.setAttribute('src', new URL(src, baseUrl).toString())
    } catch { /* keep as-is */ }
    el.removeAttribute('srcset')
  })
}

function htmlToMarkdown(
  html: string,
  baseUrl: string,
  fallback?: FootnoteFallback
): string {
  // linkedom needs a full document; a bare <body> fragment parses empty.
  const { document } = parseHTML(`<html><body>${html}</body></html>`)
  stripNewsletterBoilerplate(document as unknown as Document)
  absolutizeUrls(document as unknown as Document, baseUrl)
  const footnoteDefinitions = extractFootnotes(
    document as unknown as Document,
    baseUrl,
    fallback
  )
  const body = cleanTickerWidgets(
    turndown
      .turndown(document.body.innerHTML)
      // Linked images come out with blank lines inside the link text,
      // which breaks markdown rendering; collapse to one line.
      .replace(/\[\s*!\[([^\]]*)\]\(([^)]+)\)\s*\]\(([^)]+)\)/g, "[![$1]($2)]($3)")
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )
  const withDefinitions = footnoteDefinitions.length
    ? `${body}\n\n${footnoteDefinitions.join('\n\n')}`
    : body
  // Footnote reference placeholders become markdown footnotes,
  // including any reference nested inside a definition.
  return withDefinitions.replace(/\uE000(\d+)\uE001/g, '[^$1]')
}

export function plainBodyToMarkdown(body: string, baseUrl = 'about:blank'): string {
  if (/<(p|div|br|h[1-6]|ul|ol|blockquote)[\s>]/i.test(body)) {
    return htmlToMarkdown(body, baseUrl)
  }
  return cleanTickerWidgets(
    body
      .split(/\n\s*\n|\r\n\s*\r\n/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n\n')
  )
}

// Extract from already-fetched (or client-supplied) HTML. Never throws:
// worst case is status 'failed' with whatever title/meta could be read.
export function extractFromHtml(html: string, pageUrl: string): ExtractedArticle {
  const failed = (error: string, partial: Partial<ExtractedArticle> = {}): ExtractedArticle => ({
    title: null, byline: null, siteName: null, excerpt: null, markdown: '',
    wordCount: 0, publishedYear: null, canonicalUrl: normalizeUrl(pageUrl),
    status: 'failed', error, ...partial,
  })
  let document: Document
  try {
    document = parseHTML(html).document as unknown as Document
  } catch (e) {
    return failed(`Could not parse HTML: ${(e as Error).message}`)
  }

  const meta = (selector: string) =>
    cleanText(document.querySelector(selector)?.getAttribute('content'))
  const ld = jsonLdArticle(document)

  // Read meta/JSON-LD before Readability mutates the document.
  const metaTitle =
    meta('meta[property="og:title"]') ??
    meta('meta[name="twitter:title"]') ??
    cleanText(ld?.headline) ??
    cleanText(document.querySelector('title')?.textContent)
  const metaExcerpt =
    meta('meta[property="og:description"]') ??
    meta('meta[name="description"]') ??
    meta('meta[name="twitter:description"]') ??
    cleanText(ld?.description)
  const metaByline = cleanByline(
    meta('meta[name="author"]') ??
      meta('meta[property="article:author"]') ??
      nameOf(ld?.author)
  )
  const siteName =
    meta('meta[property="og:site_name"]') ?? nameOf(ld?.publisher)
  const publishedYear = yearOf(
    meta('meta[property="article:published_time"]') ??
      meta('meta[name="date"]') ??
      (ld?.datePublished as string | undefined)
  )
  const canonicalHref = document
    .querySelector('link[rel="canonical"]')
    ?.getAttribute('href')
  let canonicalUrl = normalizeUrl(pageUrl)
  if (canonicalHref) {
    try {
      canonicalUrl = normalizeUrl(new URL(canonicalHref, pageUrl).toString()) ?? canonicalUrl
    } catch { /* keep page URL */ }
  }

  // Collect footnote definitions before Readability mutates (and
  // possibly prunes) the document.
  const footnoteFallback = collectFootnoteFallback(document)

  let readability: ReturnType<Readability['parse']> = null
  try {
    readability = new Readability(document).parse()
  } catch {
    readability = null
  }

  const title = cleanText(readability?.title) ?? metaTitle
  const byline = cleanByline(readability?.byline) ?? metaByline
  const excerpt = cleanText(readability?.excerpt) ?? metaExcerpt
  const year = publishedYear ?? yearOf(readability?.publishedTime ?? undefined)

  const readabilityText = cleanText(readability?.textContent) ?? ''
  let markdown = ''
  let status: FetchStatus = 'failed'
  let error: string | null = null

  if (readability?.content && readabilityText.length >= 200) {
    markdown = htmlToMarkdown(readability.content, pageUrl, footnoteFallback)
    status = 'ok'
  }

  // JSON-LD articleBody wins when Readability found little or nothing —
  // paywalled/JS-heavy pages often ship the full text there.
  const ldBody = typeof ld?.articleBody === 'string' ? ld.articleBody.trim() : ''
  if (ldBody.length > Math.max(200, readabilityText.length)) {
    const ldMarkdown = plainBodyToMarkdown(ldBody)
    if (countWords(ldMarkdown) > countWords(markdown)) {
      markdown = ldMarkdown
      status = 'ok'
    }
  }

  if (
    !markdown &&
    readability?.content &&
    readabilityText &&
    readabilityText.length >= (excerpt?.length ?? 0)
  ) {
    markdown = htmlToMarkdown(readability.content, pageUrl, footnoteFallback)
    status = 'partial'
  }
  if (!markdown && excerpt) {
    markdown = cleanTickerWidgets(excerpt)
    status = 'partial'
    error = 'Only the page summary could be extracted'
  }
  if (!markdown) {
    return failed('No readable article text found', {
      title, byline, siteName, excerpt, publishedYear: year, canonicalUrl,
    })
  }

  return {
    title,
    byline,
    siteName: cleanText(readability?.siteName) ?? siteName,
    excerpt,
    markdown,
    wordCount: countWords(markdownToPlainText(markdown).text),
    publishedYear: year,
    canonicalUrl,
    status,
    error,
  }
}

async function readBodyCapped(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get('content-length'))
  if (declared && declared > maxBytes) {
    throw new Error(`Page is larger than ${Math.round(maxBytes / 1024 / 1024)}MB`)
  }
  if (!res.body) {
    const buf = await res.arrayBuffer()
    if (buf.byteLength > maxBytes) throw new Error('Page too large')
    return new TextDecoder().decode(buf)
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new Error(`Page is larger than ${Math.round(maxBytes / 1024 / 1024)}MB`)
    }
    chunks.push(value)
  }
  const buf = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    buf.set(c, offset)
    offset += c.byteLength
  }
  return new TextDecoder().decode(buf)
}

// Fetch + extract. Never throws: network/HTTP/SSRF problems come back as
// status 'failed' with `error` set, so callers can still save a shell.
// (Controllers that must reject private URLs outright call
// assertPublicUrl first and let its 400 propagate.)
export async function fetchArticle(
  rawUrl: string,
  options: FetchArticleOptions = {}
): Promise<ExtractedArticle> {
  const {
    resolver = defaultResolver,
    fetchImpl = fetch,
    timeoutMs = 15_000,
    maxBytes = 5 * 1024 * 1024,
    maxRedirects = 5,
    cookies = envCookies(),
  } = options
  const failed = (error: string): ExtractedArticle => ({
    title: null, byline: null, siteName: null, excerpt: null, markdown: '',
    wordCount: 0, publishedYear: null, canonicalUrl: normalizeUrl(rawUrl),
    status: 'failed', error,
  })

  let current = rawUrl
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const url = await assertPublicUrl(current, resolver)
      const res = await fetchImpl(url.toString(), {
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'user-agent': BROWSER_UA,
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5',
          'accept-language': 'en-US,en;q=0.9',
          ...(url.protocol === 'https:' &&
          cookieHeaderFor(url.hostname, cookies)
            ? { cookie: cookieHeaderFor(url.hostname, cookies) as string }
            : {}),
        },
      })
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location) return failed(`HTTP ${res.status} with no Location`)
        if (hop === maxRedirects) return failed('Too many redirects')
        current = new URL(location, url).toString()
        continue // re-validated at the top of the loop
      }
      if (!res.ok) return failed(`HTTP ${res.status}`)
      const contentType = (res.headers.get('content-type') || '').toLowerCase()
      const body = await readBodyCapped(res, maxBytes)
      if (contentType.includes('text/plain')) {
        const markdown = plainBodyToMarkdown(body)
        if (!markdown) return failed('Empty page')
        return {
          title: null, byline: null, siteName: url.hostname, excerpt: null,
          markdown, wordCount: countWords(markdown),
          publishedYear: null, canonicalUrl: normalizeUrl(url.toString()),
          status: 'ok', error: null,
        }
      }
      if (
        contentType &&
        !contentType.includes('text/html') &&
        !contentType.includes('application/xhtml+xml')
      ) {
        return failed(`Unsupported content type: ${contentType.split(';')[0]}`)
      }
      return extractFromHtml(body, url.toString())
    }
    return failed('Too many redirects')
  } catch (e) {
    const err = e as Error
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return failed(`Timed out after ${Math.round(timeoutMs / 1000)}s`)
    }
    return failed(err.message || 'Fetch failed')
  }
}
