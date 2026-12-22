// Outlet name for a work/article: proper publication name. Known
// publications by hostname win over feed-channel / page-metadata
// names, which are often section labels or mangled ("Technology -
// WSJ.com", "captimes.com - RSS Results of type article"). A clean
// site name is used only for unknown hosts.
const KNOWN: Record<string, string> = {
  'wsj.com': 'The Wall Street Journal',
  'nytimes.com': 'The New York Times',
  'washingtonpost.com': 'The Washington Post',
  'theatlantic.com': 'The Atlantic',
  'newyorker.com': 'The New Yorker',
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
  'wkow.com': 'WKOW',
  'channel3000.com': 'Channel 3000',
  'madison.com': 'Wisconsin State Journal',
  'captimes.com': 'The Cap Times',
  'isthmus.com': 'Isthmus',
  'madison365.com': 'Madison365',
  'wortfm.org': 'WORT',
  'wisconsinexaminer.com': 'Wisconsin Examiner',
  'wisconsinwatch.org': 'Wisconsin Watch',
  'wpr.org': 'Wisconsin Public Radio',
  'aldaily.com': 'Arts & Letters Daily',
  'dailynous.com': 'Daily Nous',
  'publicdomainreview.org': 'Public Domain Review',
  'daily.jstor.org': 'JSTOR Daily',
  'smithsonianmag.com': 'Smithsonian Magazine',
  'laphamsquarterly.org': "Lapham's Quarterly",
  'notevenpast.org': 'Not Even Past',
  'newrepublic.com': 'The New Republic',
  'worksinprogress.co': 'Works in Progress',
  'restofworld.org': 'Rest of World',
  'newatlantis.com': 'The New Atlantis',
  'bostonreview.net': 'Boston Review',
  'lemonde.fr': 'Le Monde',
  'faz.net': 'Frankfurter Allgemeine Zeitung',
  'sueddeutsche.de': 'Süddeutsche Zeitung',
  'kathimerini.gr': 'Kathimerini',
  'ekathimerini.com': 'Kathimerini',
  'eluniversal.com.mx': 'El Universal',
  'reforma.com': 'Reforma',
  'milenio.com': 'Milenio',
  'elpais.com': 'El País',
  'corriere.it': 'Corriere della Sera',
  'repubblica.it': 'la Repubblica',
  'psyche.co': 'Psyche',
  'thepointmag.com': 'The Point',
  'nplusonemag.com': 'n+1',
  'longreads.com': 'Longreads',
  'themarginalian.org': 'The Marginalian',
  'noemamag.com': 'Noema Magazine',
  'asteriskmag.com': 'Asterisk',
  'lithub.com': 'Literary Hub',
  'theparisreview.org': 'The Paris Review',
  'lrb.co.uk': 'London Review of Books',
  'nybooks.com': 'The New York Review of Books',
  'openculture.com': 'Open Culture',
  'quantamagazine.org': 'Quanta Magazine',
  'nautil.us': 'Nautilus',
  'ourworldindata.org': 'Our World in Data',
  'archdaily.com': 'ArchDaily',
  'blockclubchicago.org': 'Block Club Chicago',
  'spiegel.de': 'Der Spiegel International',
  'zeit.de': 'Die Zeit',
  'scotusblog.com': 'SCOTUSblog',
}

// Abbreviated / section-mangled names a person or feed may supply,
// mapped to the proper publication name. Section words after a
// known outlet are dropped: the section is a folder, not the name.
const NAME_ALIASES: Record<string, string> = {
  wsj: 'The Wall Street Journal',
  'wall street journal': 'The Wall Street Journal',
  wapo: 'The Washington Post',
  'washington post': 'The Washington Post',
  nyt: 'The New York Times',
  'new york times': 'The New York Times',
  'new yorker': 'The New Yorker',
  barrons: "Barron's",
  'marketwatch top stories': 'MarketWatch',
  'cap times': 'The Cap Times',
  wpr: 'Wisconsin Public Radio',
  'smithsonian history': 'Smithsonian Magazine',
  'the public domain review': 'Public Domain Review',
  'lapham’s quarterly': "Lapham's Quarterly",
  'new republic': 'The New Republic',
  'new atlantis': 'The New Atlantis',
}
const SECTION_WORDS = new Set([
  'technology', 'business', 'politics', 'world', 'opinion', 'arts',
  'arts & entertainment', 'arts and culture', 'culture', 'sports',
  'local', 'essays', 'science', 'us business', 'world news',
  'top stories', 'latest', 'history',
])

/** Proper publication name for a supplied feed/source name, or the
 *  cleaned name when it is not a known alias. Returns null for
 *  names that are only a section label or feed junk. */
export function normalizePublicationName(
  raw: string | null | undefined
): string | null {
  if (!raw) return null
  let name = raw.trim().replace(/\s+/g, ' ')
  if (!name) return null
  const lower = name.toLowerCase()
  if (NAME_ALIASES[lower]) return NAME_ALIASES[lower]
  // "WSJ Technology", "Washington Post Politics": known outlet plus
  // a section word.
  for (const [alias, proper] of Object.entries(NAME_ALIASES)) {
    if (lower.startsWith(alias + ' ')) {
      const rest = lower.slice(alias.length + 1)
      if (SECTION_WORDS.has(rest)) return proper
    }
  }
  if (SECTION_WORDS.has(lower)) return null
  // Feed-channel junk: bare hostname, anything carrying a domain,
  // or RSS boilerplate.
  if (/^[\w-]+(\.[\w-]+)+$/.test(name)) return null
  if (/\b[\w-]+\.(com|org|net|co|io)\b/i.test(name)) return null
  if (/\brss\b/i.test(name)) return null
  // Trailing feed suffixes and taglines.
  name = name
    .replace(/\s*[-|]\s*(latest|top stories)$/i, '')
    .replace(/\s*:\s+.*$/, (m) =>
      // Keep a colon only when it is part of a short proper name;
      // long tails are taglines ("Isthmus: Madison news ...").
      m.length > 12 ? '' : m
    )
    .trim()
  if (!name || SECTION_WORDS.has(name.toLowerCase())) return null
  return NAME_ALIASES[name.toLowerCase()] ?? name
}

export function outletForUrl(raw: string | null | undefined, siteName?: string | null): string | null {
  let host: string | null = null
  if (raw) {
    try { host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '') } catch { host = null }
  }
  if (host?.endsWith('.invalid')) return null
  if (host) {
    if (KNOWN[host]) return KNOWN[host]
    const parts = host.split('.')
    if (parts.length > 2 && parts[parts.length - 2] === 'substack') {
      const clean = normalizePublicationName(siteName)
      return clean ?? `${parts[0]} (Substack)`
    }
    if (parts.length > 2 && KNOWN[parts.slice(-2).join('.')]) return KNOWN[parts.slice(-2).join('.')]
  }
  const clean = normalizePublicationName(siteName)
  if (clean) return clean
  if (!host) return null
  const parts = host.split('.')
  // Multi-part public suffixes and hosted blogs keep three labels:
  // bbc.co.uk, foo.blogspot.com.
  const multi = ['co.uk', 'org.uk', 'ac.uk', 'com.au', 'co.nz', 'blogspot.com', 'wordpress.com', 'github.io', 'medium.com']
  if (parts.length > 2 && multi.includes(parts.slice(-2).join('.'))) return parts.slice(-3).join('.')
  const base = parts.length > 2 ? parts.slice(-2).join('.') : host
  return base
}
