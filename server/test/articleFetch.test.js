// Pure tests for articleFetch: no setup.js, no Mongo, no network.
// (tweetFetch.test.js imports setup.js for its API half; this file must
// stay runnable on its own — `npx vitest run test/articleFetch.test.js`.)
import { describe, expect, it, vi } from 'vitest'
import {
  assertPublicUrl,
  cleanByline,
  cleanTickerWidgets,
  extractFromHtml,
  fetchArticle,
  isPrivateIp,
  markdownToPlainText,
  matchArticleByUrl,
  normalizeUrl,
  plainBodyToMarkdown,
} from '../src/utils/articleFetch.js'

const PARAS = [
  'Paragraph 1 opens with the desk itself, the notebooks stacked by size, ' +
    'the pencils worn to stubs, and the small ritual of clearing a surface ' +
    'before any thinking can honestly begin in earnest.',
  'By the second paragraph the argument has moved to capture: writing a ' +
    'thought down within the hour, before it cools, matters more than the ' +
    'tool chosen, the app subscribed to, or the template downloaded.',
  'Review is the third habit and the least glamorous, a weekly pass over ' +
    'recent notes where half are deleted, a quarter are merged, and the ' +
    'rest earn a sentence explaining why they deserved to survive.',
  'Linking comes fourth, though links made too eagerly turn a notebook ' +
    'into a hairball; the useful connection is the one noticed while ' +
    'writing something else, not the one manufactured on a schedule.',
  'The fifth paragraph concedes the obvious objections: systems decay, ' +
    'inboxes fill, and any method that needs daily maintenance will be ' +
    'abandoned by February, so the method has to forgive neglect.',
  'It closes by returning to the desk, now covered again, and to the ' +
    'claim that a notebook is less a warehouse for thoughts than a place ' +
    'where thoughts are allowed to argue with each other in private.',
]
const para = (n) => `<p>${PARAS[n - 1]}</p>`

const articleHtml = `<!doctype html>
<html><head>
<title>The Quiet Craft of Note Taking</title>
<meta property="og:site_name" content="Example Journal">
<meta name="author" content="By Jane Doe">
<meta property="article:published_time" content="2024-03-02T10:00:00Z">
<link rel="canonical" href="https://example.com/notes?utm_source=feed">
</head><body>
<header><nav>NAVJUNK Home Sections Subscribe Sign in</nav></header>
<div class="ad">ADJUNK Buy widgets now, limited offer</div>
<article>
<h1>The Quiet Craft of Note Taking</h1>
${para(1)}${para(2)}${para(3)}
<h2>A subheading worth keeping</h2>
${para(4)}${para(5)}
<p>See <a href="/related">the related piece</a> for more.</p>
<p><img src="/images/desk.png" alt="A tidy desk"></p>
${para(6)}
</article>
<aside>ASIDEJUNK Most read this week</aside>
<footer>FOOTERJUNK Copyright and privacy links</footer>
<script>var tracker = 'SCRIPTJUNK';</script>
</body></html>`

describe('cleanByline', () => {
  it('title-cases all-caps bylines, Mc included', () => {
    expect(cleanByline('JASON FURMAN')).toBe('Jason Furman')
    expect(cleanByline('CALDER MCHUGH')).toBe('Calder McHugh')
    expect(cleanByline("JOHN O'BRIEN")).toBe("John O'Brien")
  })

  it('keeps saved capitalization and short acronyms', () => {
    expect(cleanByline('Calder McHugh')).toBe('Calder McHugh')
    expect(cleanByline('DHH')).toBe('DHH')
    expect(cleanByline('By Jane Doe')).toBe('Jane Doe')
    expect(cleanByline(null)).toBeNull()
  })
})

describe('extractFromHtml', () => {
  it('extracts clean markdown: heading, link, image; no nav/script/ads', () => {
    const out = extractFromHtml(articleHtml, 'https://example.com/notes')
    expect(out.status).toBe('ok')
    expect(out.title).toBe('The Quiet Craft of Note Taking')
    expect(out.byline).toBe('Jane Doe')
    expect(out.siteName).toBe('Example Journal')
    expect(out.publishedYear).toBe(2024)
    expect(out.canonicalUrl).toBe('https://example.com/notes')
    expect(out.markdown).toContain('## A subheading worth keeping')
    expect(out.markdown).toContain('[the related piece](https://example.com/related)')
    expect(out.markdown).toContain('![A tidy desk](https://example.com/images/desk.png)')
    expect(out.markdown).toContain('Paragraph 1 opens with the desk')
    for (const junk of ['NAVJUNK', 'ADJUNK', 'ASIDEJUNK', 'FOOTERJUNK', 'SCRIPTJUNK']) {
      expect(out.markdown).not.toContain(junk)
    }
    expect(out.wordCount).toBeGreaterThan(200)
    expect(out.error).toBeNull()
  })

  it('strips newsletter boilerplate and unwraps linked figures', () => {
    const html = articleHtml.replace(
      '<p><img src="/images/desk.png" alt="A tidy desk"></p>',
      `<figure><a href="https://open.substack.com/pub/x/p/notes"><img src="/images/desk.png" alt="A tidy desk"></a></figure>
<p class="button-wrapper"><a class="button primary" href="https://x.substack.com/subscribe">Subscribe</a></p>
<p><a href="https://x.substack.com/action/share">Share</a></p>
<p>Keep <a href="https://example.com">Subscribe</a> when it is part of a sentence.</p>
<img src="https://x.substack.com/open?token=abc" width="1" height="1">`
    )
    const out = extractFromHtml(html, 'https://example.com/notes')
    expect(out.status).toBe('ok')
    expect(out.markdown).toContain('![A tidy desk](https://example.com/images/desk.png)')
    expect(out.markdown).not.toContain('open.substack.com')
    expect(out.markdown).not.toContain('[Subscribe](https://x.substack.com/subscribe)')
    expect(out.markdown).not.toContain('[Share]')
    expect(out.markdown).not.toContain('token=abc')
    expect(out.markdown).toContain('[Subscribe](https://example.com/)')
  })

  it('falls back to JSON-LD articleBody when the body is a stub', () => {
    const body = Array.from({ length: 6 }, (_, i) =>
      `Jsonld paragraph ${i + 1} holds the real text of this piece, ` +
      `shipped in structured data because the visible page is rendered ` +
      `by scripts and shows only a loading spinner to a plain fetch.`
    ).join('\n\n')
    const html = `<!doctype html><html><head><title>Stub Page</title>
<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'NewsArticle',
      headline: 'The Structured Story',
      author: { '@type': 'Person', name: 'John Roe' },
      datePublished: '2023-11-05',
      publisher: { '@type': 'Organization', name: 'Structured Times' },
      articleBody: body,
    })}</script></head>
<body><div id="app">Loading…</div></body></html>`
    const out = extractFromHtml(html, 'https://example.com/stub')
    expect(out.status).toBe('ok')
    expect(out.title).toBe('The Structured Story')
    expect(out.byline).toBe('John Roe')
    expect(out.siteName).toBe('Structured Times')
    expect(out.publishedYear).toBe(2023)
    expect(out.markdown).toContain('Jsonld paragraph 1')
    expect(out.markdown).toContain('Jsonld paragraph 6')
    expect(out.wordCount).toBeGreaterThan(100)
  })

  it('falls back to og:description + title as a partial extraction', () => {
    const html = `<!doctype html><html><head>
<title>Paywalled Piece</title>
<meta property="og:title" content="Paywalled Piece">
<meta property="og:description" content="A summary of the piece that sits behind the paywall.">
</head><body><div>Subscribe to continue reading.</div></body></html>`
    const out = extractFromHtml(html, 'https://example.com/paywalled')
    expect(out.status).toBe('partial')
    expect(out.title).toBe('Paywalled Piece')
    expect(out.markdown).toContain('summary of the piece')
  })
})

describe('footnote extraction', () => {
  const page = (inner) => `<!doctype html>
<html><head><title>Footnoted Piece</title></head><body>
<article>
<h1>Footnoted Piece</h1>
${para(1)}${para(2)}
${inner}
${para(3)}${para(4)}${para(5)}${para(6)}
</article>
</body></html>`

  it('converts Substack footnotes to markdown footnotes', () => {
    const html = page(`
<p>A claim that needs a source.<a class="footnote-anchor" id="footnote-anchor-1-999" href="https://example.com/p/post#footnote-1-999">1</a> And another.<a class="footnote-anchor" id="footnote-anchor-2-999" href="#footnote-2-999">2</a></p>
<div class="footnote" id="footnote-1-999"><a class="footnote-number" href="#footnote-anchor-1-999">1</a><div class="footnote-content"><p>The first note, with a <a href="/source">source link</a>.</p></div></div>
<div class="footnote" id="footnote-2-999"><a class="footnote-number" href="#footnote-anchor-2-999">2</a><div class="footnote-content"><p>The second note.</p></div></div>`)
    const out = extractFromHtml(html, 'https://example.com/p/post')
    expect(out.markdown).toContain('needs a source.[^1]')
    expect(out.markdown).toContain('And another.[^2]')
    expect(out.markdown).toContain(
      '[^1]: The first note, with a [source link](https://example.com/source).'
    )
    expect(out.markdown).toContain('[^2]: The second note.')
    expect(out.markdown).not.toContain('#footnote')
  })

  it('converts WordPress endnotes', () => {
    const html = page(`
<p>A claim.<sup><a id="_ednref1" href="#_edn1">[1]</a></sup></p>
<div id="_edn1"><p><a href="#_ednref1">[1]</a> The endnote text.</p></div>`)
    const out = extractFromHtml(html, 'https://example.com/post')
    expect(out.markdown).toContain('A claim.[^1]')
    expect(out.markdown).toContain('[^1]: The endnote text.')
    expect(out.markdown).not.toContain('_edn')
  })

  it('converts Instapaper ipfootnote anchors paired by id', () => {
    const html = page(`
<p>A claim.<a href="#ipfootnote0">1</a> More text follows here.</p>
<ol><li id="ipfootnote0"><a href="#ipfootnote5">1.</a>The instapaper note.</li></ol>`)
    const out = extractFromHtml(html, 'https://example.com/post')
    expect(out.markdown).toContain('A claim.[^1]')
    expect(out.markdown).toContain('[^1]: The instapaper note.')
    expect(out.markdown).not.toContain('ipfootnote')
  })

  it('converts generic sup references paired with a definition id', () => {
    const html = page(`
<p>A claim.<sup class="reference"><a href="#cite_note-1">[1]</a></sup></p>
<ol class="references"><li id="cite_note-1"><a href="#cite_ref-1">^</a> The cited source.</li></ol>`)
    const out = extractFromHtml(html, 'https://example.com/post')
    expect(out.markdown).toContain('A claim.[^1]')
    expect(out.markdown).toContain('[^1]: The cited source.')
  })

  it('keeps an unpaired reference as a bare footnote ref, no dead link', () => {
    const html = page(`
<p>A claim whose note was cut.<a class="footnote-anchor" href="#footnote-1-999">1</a></p>`)
    const out = extractFromHtml(html, 'https://example.com/p/post')
    expect(out.markdown).toContain('note was cut.[^1]')
    expect(out.markdown).not.toContain('#footnote')
    expect(out.markdown).not.toContain('[^1]:')
  })

  it('keeps an unreferenced definition in place, backlink unwrapped', () => {
    const html = page(`
<div class="footnote" id="footnote-1-999"><a class="footnote-number" href="https://example.com/p/post#footnote-anchor-1-999">1</a><div class="footnote-content"><p>An orphan note that must not be lost.</p></div></div>`)
    const out = extractFromHtml(html, 'https://example.com/p/post')
    expect(out.markdown).toContain('An orphan note that must not be lost.')
    expect(out.markdown).not.toContain('#footnote-anchor')
  })

  it('does not convert ordinary in-page links', () => {
    const html = page(`
<p>See <a href="#methods">the methods section</a> below.</p>
<h2 id="methods">Methods</h2>
<p>How it was done, in enough detail to fill the section out.</p>`)
    const out = extractFromHtml(html, 'https://example.com/post')
    expect(out.markdown).toContain('[the methods section](#methods)')
    expect(out.markdown).not.toContain('[^')
  })
})

describe('SSRF guard', () => {
  const publicResolver = async () => ['93.184.216.34']

  it.each([
    'http://localhost/admin',
    'http://localhost:3000/api',
    'http://127.0.0.1/',
    'http://10.0.0.5/',
    'http://192.168.1.1/router',
    'http://172.16.0.9/',
    'http://100.64.1.2/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://[fe80::1]/',
    'http://printer.local/',
    'file:///etc/passwd',
    'ftp://example.com/file',
    'gopher://example.com/',
    'https://user:pass@example.com/',
    'not a url',
  ])('rejects %s', async (url) => {
    await expect(assertPublicUrl(url, publicResolver)).rejects.toThrow()
  })

  it('rejects a public name that resolves to a private address', async () => {
    await expect(
      assertPublicUrl('https://sneaky.example.com/', async () => ['10.1.2.3'])
    ).rejects.toThrow(/non-public/)
    await expect(
      assertPublicUrl('https://mixed.example.com/', async () => [
        '93.184.216.34',
        '127.0.0.1',
      ])
    ).rejects.toThrow(/non-public/)
  })

  it('allows a public host via the injected resolver', async () => {
    const url = await assertPublicUrl('https://example.com/post', publicResolver)
    expect(url.hostname).toBe('example.com')
    await expect(
      assertPublicUrl('https://93.184.216.34/post', publicResolver)
    ).resolves.toBeInstanceOf(URL)
  })

  it('isPrivateIp covers the ranges that matter', () => {
    for (const ip of [
      '127.0.0.1', '10.255.255.1', '192.168.0.1', '172.31.0.1',
      '100.64.0.1', '100.127.255.255', '169.254.169.254', '0.0.0.0',
      '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', 'garbage',
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true)
    }
    for (const ip of ['93.184.216.34', '8.8.8.8', '100.128.0.1', '172.32.0.1', '2606:4700::1']) {
      expect(isPrivateIp(ip), ip).toBe(false)
    }
  })

  it('fetchArticle re-validates redirects and never dials a private hop', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      })
    )
    const out = await fetchArticle('https://example.com/redirect', {
      resolver: publicResolver,
      fetchImpl,
    })
    expect(out.status).toBe('failed')
    expect(out.error).toMatch(/not public/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('fetchArticle extracts a public page through injected fetch', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(articleHtml, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    )
    const out = await fetchArticle('https://example.com/notes', {
      resolver: publicResolver,
      fetchImpl,
    })
    expect(out.status).toBe('ok')
    expect(out.title).toBe('The Quiet Craft of Note Taking')
  })
})

describe('normalizeUrl', () => {
  it('strips tracking params, fragment, www, and default ports', () => {
    expect(
      normalizeUrl('https://www.Example.com:443/post/?utm_source=x&utm_medium=y&b=2&a=1#frag')
    ).toBe('https://example.com/post?a=1&b=2')
    expect(normalizeUrl('http://example.com:80/a?fbclid=zzz')).toBe('https://example.com/a')
    expect(normalizeUrl('https://example.com/')).toBe('https://example.com/')
  })

  it('strips mod and similar referral tags, keeps identifying params', () => {
    expect(
      normalizeUrl('https://www.wsj.com/articles/story?mod=article_inline&utm_source=x')
    ).toBe('https://wsj.com/articles/story')
    expect(normalizeUrl('http://example.com/paper?abstract_id=123&mod=hp')).toBe(
      'https://example.com/paper?abstract_id=123'
    )
    expect(normalizeUrl('https://example.com/paper?abstract_id=456')).not.toBe(
      normalizeUrl('https://example.com/paper?abstract_id=123')
    )
  })

  it('rejects non-http and garbage', () => {
    expect(normalizeUrl('file:///etc/passwd')).toBeNull()
    expect(normalizeUrl('example.com/no-scheme')).toBeNull()
    expect(normalizeUrl('')).toBeNull()
    expect(normalizeUrl(null)).toBeNull()
  })
})

describe('matchArticleByUrl', () => {
  const existing = {
    url: 'http://www.example.com/story/?mod=article_inline',
    canonicalUrl: null,
    fetchStatus: 'partial',
    highlights: [{ text: 'kept' }],
    state: 'archived',
  }

  it('tracking params, www, scheme, and trailing slash resolve to one article', () => {
    for (const target of [
      'https://example.com/story',
      'https://www.example.com/story/?utm_source=feed',
      'http://example.com/story?mod=hp',
    ]) {
      expect(matchArticleByUrl([existing], [target])).toBe(existing)
    }
    // The match is the stored record itself, so an in-place upgrade
    // preserves its highlights and state.
    const matched = matchArticleByUrl([existing], ['https://example.com/story'])
    expect(matched.highlights).toEqual([{ text: 'kept' }])
    expect(matched.state).toBe('archived')
  })

  it('matches by canonical URL', () => {
    const byCanonical = { url: 'https://example.com/amp/story', canonicalUrl: 'https://example.com/story?mod=x' }
    expect(matchArticleByUrl([byCanonical], ['https://example.com/story'])).toBe(byCanonical)
  })

  it('a different identifying query param stays separate', () => {
    const paper = { url: 'https://example.com/paper?abstract_id=123', canonicalUrl: null }
    expect(
      matchArticleByUrl([paper], ['https://example.com/paper?abstract_id=456&mod=hp'])
    ).toBeNull()
    expect(
      matchArticleByUrl([paper], ['https://example.com/paper?abstract_id=123&utm_source=x'])
    ).toBe(paper)
  })
})

describe('cleanTickerWidgets', () => {
  const wsj = 'https://wsj.com/market-data/stock/ts?mod=article_chiclet'
  const barrons = 'https://www.barrons.com/market-data/stocks/nio?mod=article_chiclet'

  it('keeps the company name, drops ticker, percent, and triangle phrase', () => {
    expect(
      cleanTickerWidgets(
        `[Tenaris](${wsj}) [TS 0.28%increase; up pointing triangle](${wsj}), whose roots trace back 117 years.`
      )
    ).toBe('Tenaris, whose roots trace back 117 years.')
    expect(
      cleanTickerWidgets(
        `behind [Alphabet’s](https://www.wsj.com/market-data/quotes/GOOGL) ` +
          `[GOOGL \\-1.40%decrease; red down pointing triangle](https://www.wsj.com/market-data/quotes/GOOGL) Google`
      )
    ).toBe('behind Alphabet’s Google')
  })

  it("handles Barron's empty/ticker/percent run glued to the next word", () => {
    expect(
      cleanTickerWidgets(`[NIO](${barrons})[](${barrons}) [NIO](${barrons}) [ \\-3.31% ](${barrons})reported sales`)
    ).toBe('NIO reported sales')
    expect(
      cleanTickerWidgets(
        `[Dow Jones Industrial Average](https://www.barrons.com/market-data/indexes/djia?mod=article_chiclet)` +
          `[](https://www.barrons.com/market-data/indexes/djia?mod=article_chiclet) ` +
          `[DJIA](https://www.barrons.com/market-data/indexes/djia?mod=article_chiclet) ` +
          `[ \\-1.09% ](https://www.barrons.com/market-data/indexes/djia?mod=article_chiclet)rose sixfold`
      )
    ).toBe('Dow Jones Industrial Average rose sixfold')
  })

  it("joins Barron's chiclet parts split by paragraph breaks", () => {
    const xpev = 'https://www.barrons.com/market-data/stocks/xpev?mod=article_chiclet'
    expect(
      cleanTickerWidgets(
        `[XPeng](${xpev})[](${xpev})\n\n[XPEV](${xpev})\n\n[\n\n\\-1.53%\n\n](${xpev})reported October sales`
      )
    ).toBe('XPeng reported October sales')
    // Adjoining mentions are not one run.
    expect(cleanTickerWidgets(`[Nvidia](${wsj}) fell.\n\n[Microsoft](${wsj}) rose.`)).toBe(
      'Nvidia fell.\n\nMicrosoft rose.'
    )
  })

  it('keeps a lone ticker-name mention and bold names, unlinked', () => {
    expect(cleanTickerWidgets(`data from real-estate giant [CBRE](${wsj}) show.`)).toBe(
      'data from real-estate giant CBRE show.'
    )
    expect(cleanTickerWidgets(`- [**Intel**](${wsj})\n- [**Nvidia**](${wsj})`)).toBe(
      '- **Intel**\n- **Nvidia**'
    )
  })

  it('leaves ordinary links and prose percents alone', () => {
    const md =
      'Shares climbed 47% this year; see [the filing](https://example.com/f) ' +
      'and [market data](https://example.com/market-data/overview) for more.'
    expect(cleanTickerWidgets(md)).toBe(md)
  })

  it('drops the unlinked screen-reader phrase', () => {
    expect(
      cleanTickerWidgets('Tenaris TS 0.28%increase; up pointing triangle, whose roots trace back.')
    ).toBe('Tenaris, whose roots trace back.')
  })

  it('extracts WSJ chiclet HTML without the widget', () => {
    const html = articleHtml.replace(
      '<p>See <a href="/related">the related piece</a> for more.</p>',
      `<p><a href="${wsj}">Tenaris</a> <a href="${wsj}">TS 0.28%increase; up pointing triangle</a>, whose roots trace back.</p>`
    )
    const out = extractFromHtml(html, 'https://www.wsj.com/articles/example')
    expect(out.markdown).toContain('Tenaris, whose roots trace back.')
    expect(out.markdown).not.toContain('pointing triangle')
    expect(out.markdown).not.toContain('article_chiclet')
  })
})

describe('markdownToPlainText', () => {
  it('keeps link text, drops images, splits paragraphs', () => {
    const md = [
      '# Heading One',
      '',
      'First **bold** paragraph with a [link](https://example.com) and ![alt](https://example.com/i.png) inline.',
      '',
      '> A quoted line.',
      '',
      '- item one',
      '- item two',
      '',
      '```',
      'code stays',
      '```',
    ].join('\n')
    const { text, paragraphs } = markdownToPlainText(md)
    expect(paragraphs[0]).toBe('Heading One')
    expect(paragraphs[1]).toBe('First bold paragraph with a link and inline.')
    expect(paragraphs[2]).toBe('A quoted line.')
    expect(paragraphs[3]).toBe('item one item two')
    expect(paragraphs[4]).toBe('code stays')
    expect(text).toBe(paragraphs.join('\n\n'))
    expect(text).not.toContain('https://')
  })

  it('does not speak footnote refs or definition markers', () => {
    const md = [
      'A claim.[^1] A legacy claim.[2](#ipfootnote1) A substack claim.[3](https://example.com/p/x#footnote-3-999)',
      '',
      '[^1]: The note text is read at the end.',
      '',
      '[\\[2\\]](https://example.com/post/#_ednref2) The endnote text.',
    ].join('\n')
    const { text, paragraphs } = markdownToPlainText(md)
    expect(paragraphs[0]).toBe('A claim. A legacy claim. A substack claim.')
    expect(text).toContain('The note text is read at the end.')
    expect(text).toContain('The endnote text.')
    expect(text).not.toContain('[^')
    expect(text).not.toContain('ipfootnote')
  })
})

describe('plainBodyToMarkdown blockquotes', () => {
  it('preserves blockquote and link structure from feed HTML', () => {
    const md = plainBodyToMarkdown(
      '<p>Intro.</p><blockquote><p>Quoted <a href="/x">words</a>.</p></blockquote><p>Reply.</p>',
      'https://example.com/post'
    )
    expect(md).toContain('> Quoted [words](https://example.com/x).')
  })
})
