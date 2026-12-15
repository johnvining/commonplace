// Outlet name for a work/article: known publications by hostname,
// else the registrable domain. Site name from page metadata wins when
// it is a real name, not a bare hostname.
const KNOWN: Record<string, string> = {
  'wsj.com': 'WSJ',
  'nytimes.com': 'NYT',
  'washingtonpost.com': 'Washington Post',
  'theatlantic.com': 'The Atlantic',
  'newyorker.com': 'New Yorker',
  'reason.com': 'Reason',
  'stratechery.com': 'Stratechery',
  'slatestarcodex.com': 'Slate Star Codex',
  'astralcodexten.com': 'Astral Codex Ten',
  'mrmoneymustache.com': 'Mr. Money Mustache',
  'noahpinion.blog': 'Noahpinion',
  'en.wikipedia.org': 'Wikipedia',
  'wikipedia.org': 'Wikipedia',
  'aeon.co': 'Aeon',
  'cjr.org': 'Columbia Journalism Review',
  'bloomberg.com': 'Bloomberg',
  'ft.com': 'Financial Times',
  'economist.com': 'The Economist',
  'barrons.com': "Barron's",
  'marketwatch.com': 'MarketWatch',
  'vox.com': 'Vox',
  'slate.com': 'Slate',
  'theguardian.com': 'The Guardian',
  'bbc.com': 'BBC',
  'bbc.co.uk': 'BBC',
  'npr.org': 'NPR',
  'wired.com': 'Wired',
  'theverge.com': 'The Verge',
  'arstechnica.com': 'Ars Technica',
  'lesswrong.com': 'LessWrong',
  'paulgraham.com': 'Paul Graham',
  'marginalrevolution.com': 'Marginal Revolution',
  'econlib.org': 'EconLib',
  'substack.com': 'Substack',
}
export function outletForUrl(raw: string | null | undefined, siteName?: string | null): string | null {
  if (siteName && !/^[\w-]+(\.[\w-]+)+$/.test(siteName.trim())) return siteName.trim()
  if (!raw) return siteName?.trim() || null
  let host: string
  try { host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '') } catch { return null }
  if (host.endsWith('.invalid')) return null
  if (KNOWN[host]) return KNOWN[host]
  const parts = host.split('.')
  if (parts.length > 2 && KNOWN[parts.slice(-2).join('.')]) return KNOWN[parts.slice(-2).join('.')]
  if (parts.length > 2 && parts[parts.length - 2] === 'substack') return `${parts[0]} (Substack)`
  // Multi-part public suffixes and hosted blogs keep three labels:
  // bbc.co.uk, foo.blogspot.com.
  const multi = ['co.uk', 'org.uk', 'ac.uk', 'com.au', 'co.nz', 'blogspot.com', 'wordpress.com', 'github.io', 'medium.com']
  if (parts.length > 2 && multi.includes(parts.slice(-2).join('.'))) return parts.slice(-3).join('.')
  const base = parts.length > 2 ? parts.slice(-2).join('.') : host
  return base
}
