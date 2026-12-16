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
}

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'mc_cid',
  'mc_eid', 'igshid', 'ref_src', 'ref_url', '_ga', 'yclid', 'twclid',
  'li_fat_id', 's_cid', 'vero_id', 'oly_anon_id', 'oly_enc_id',
])

// Canonical form for dedupe: lowercase host, no www, no default port, no
// fragment, tracking params gone, remaining params sorted, no trailing
// slash (except root). Returns null for anything that is not an
// http(s) URL.
export function normalizeUrl(raw: string | null | undefined): string | null {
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
    .filter(([k]) => !k.toLowerCase().startsWith('utm_') && !TRACKING_PARAMS.has(k.toLowerCase()))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  url.search = ''
  for (const [k, v] of params) url.searchParams.append(k, v)
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '')
  return url.toString()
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
  existing: { fetchStatus: FetchStatus; wordCount: number },
  extracted: { status: FetchStatus; wordCount: number }
): boolean {
  const rankDiff = STATUS_RANK[extracted.status] - STATUS_RANK[existing.fetchStatus]
  if (rankDiff !== 0) return rankDiff > 0
  if (extracted.status === 'failed') return false
  return extracted.wordCount > existing.wordCount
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

// Absolutize link/image URLs against the page so saved Markdown keeps
// working outside the site, then convert to Markdown.
function htmlToMarkdown(html: string, baseUrl: string): string {
  // linkedom needs a full document; a bare <body> fragment parses empty.
  const { document } = parseHTML(`<html><body>${html}</body></html>`)
  stripNewsletterBoilerplate(document as unknown as Document)
  document.querySelectorAll('a[href]').forEach((el) => {
    const href = el.getAttribute('href')
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) return
    try {
      el.setAttribute('href', new URL(href, baseUrl).toString())
    } catch { /* keep as-is */ }
  })
  document.querySelectorAll('img').forEach((el) => {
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
  return cleanTickerWidgets(
    turndown
      .turndown(document.body.innerHTML)
      // Linked images come out with blank lines inside the link text,
      // which breaks markdown rendering; collapse to one line.
      .replace(/\[\s*!\[([^\]]*)\]\(([^)]+)\)\s*\]\(([^)]+)\)/g, "[![$1]($2)]($3)")
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )
}

function plainBodyToMarkdown(body: string): string {
  if (/<(p|div|br|h[1-6]|ul|ol|blockquote)[\s>]/i.test(body)) {
    return htmlToMarkdown(body, 'about:blank')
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
    markdown = htmlToMarkdown(readability.content, pageUrl)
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
    markdown = htmlToMarkdown(readability.content, pageUrl)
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
