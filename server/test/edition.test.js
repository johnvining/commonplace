// Pure tests for edition: no setup.js, no Mongo, no network.
// Run alone: npx vitest run test/edition.test.js
import { describe, expect, it } from 'vitest'
import {
  ageLabel,
  applyAiGroups,
  assignSection,
  buildOpml,
  canonicalUrl,
  cleanAuthorName,
  cleanFeedbackComment,
  cleanDek,
  cleanHeadline,
  companionEvidence,
  clusterItems,
  computeAffinityFromEvents,
  decayFactor,
  dedupeItems,
  dekFrom,
  editionDateKey,
  editionGenerationInstant,
  editionTimeKey,
  resolveTimeZone,
  editionProgress,
  fallbackLongTermImportance,
  federalHolidayOn,
  federalHolidays,
  fallbackVitriol,
  feedFrequencyBonus,
  calibratedVitriol,
  sectionForStory,
  feedbackTargets,
  isHandled,
  isPublishDay,
  itemWindowVerdict,
  isPackersStory,
  layoutEdition,
  PACKERS_IMPORTANCE_THRESHOLD,
  mustReadCarryoverEligible,
  storyMustRead,
  implicitAffinityDelta,
  mergeAiAssessments,
  nextPublishDay,
  parseFeedXml,
  parseOpml,
  previousStandardEdition,
  recentFeedbackComments,
  resolveEditionWindow,
  zonedInstant,
  resolvePublishSchedule,
  sameStoryEvidence,
  scoreStory,
  feedFrequencyBonus,
  selectAiCandidates,
  selectStillToRead,
  titleSimilarity,
  validateAiAssessments,
  validateAiGroups,
  activeFollowedTopics,
  fallbackDisagreement,
  fallbackNovelty,
  fallbackWeirdness,
  followExpiry,
  intakeFeedKey,
  isCorrectionText,
  isIntakeFeed,
  isSunday,
  matchCorrectionTarget,
  matchPriorCoverage,
  migrateSection,
  normalizeSectionOrder,
  parseEditionCliArgs,
  parseGeocode,
  parseOpenMeteoDaily,
  saveArticleBodyForItem,
  selectSundayLongRead,
  feedStats,
  sourceHealth,
  validateIntakePayload,
  validLatLon,
  weatherLabel,
  whyThisRank,
  SECTIONS,
  DEFAULT_PER_SECTION_CAP,
  DEFAULT_WEIRD_CAP,
} from '../src/resources/edition/edition.pure.js'
import { storyMailto } from '../../site/editionMailto.js'
import {
  normalizePublicationName,
  outletForUrl,
} from '../src/utils/outlet.js'

const item = (over = {}) => ({
  id: over.id ?? Math.random().toString(36).slice(2),
  feedId: 'feed1',
  feedTitle: 'Example',
  folder: null,
  sourceWeight: 1,
  title: 'A story about harbors and winter ferries',
  url: 'https://example.com/story',
  canonicalUrl: 'https://example.com/story',
  author: null,
  outlet: 'example.com',
  publishedAt: new Date('2026-12-21T04:00:00Z'),
  summary: '',
  markdown: 'word '.repeat(300),
  wordCount: 300,
  summaryOnly: false,
  ...over,
})

describe('canonicalUrl', () => {
  it('strips tracking, www, fragment, trailing slash', () => {
    expect(
      canonicalUrl('https://www.Example.com/a/?utm_source=x&b=1#top')
    ).toBe('https://example.com/a?b=1')
  })
  it('strips mod and normalizes scheme, keeps identifying params', () => {
    expect(canonicalUrl('http://www.example.com/a?mod=hp&abstract_id=7')).toBe(
      'https://example.com/a?abstract_id=7'
    )
  })
  it('rejects non-http', () => {
    expect(canonicalUrl('ftp://example.com/x')).toBeNull()
    expect(canonicalUrl('not a url')).toBeNull()
  })
})

describe('parseFeedXml', () => {
  it('parses RSS items', () => {
    const feed = parseFeedXml(`<?xml version="1.0"?>
      <rss version="2.0"><channel><title>Example News</title>
      <item><title>Harbor &amp; ferries</title>
      <link>https://example.com/harbor?utm_medium=rss</link>
      <guid>abc</guid><dc:creator>Jane Doe</dc:creator>
      <pubDate>Mon, 21 Dec 2026 04:00:00 GMT</pubDate>
      <description>Short summary</description></item>
      </channel></rss>`)
    expect(feed.title).toBe('Example News')
    expect(feed.items).toHaveLength(1)
    expect(feed.items[0].title).toBe('Harbor & ferries')
    expect(feed.items[0].url).toBe('https://example.com/harbor')
    expect(feed.items[0].author).toBe('Jane Doe')
    expect(feed.items[0].publishedAt.toISOString()).toBe(
      '2026-12-21T04:00:00.000Z'
    )
  })
  it('parses Atom entries with alternate link', () => {
    const feed = parseFeedXml(`<feed xmlns="http://www.w3.org/2005/Atom">
      <title>Atom Example</title>
      <entry><title>Entry one</title>
      <link rel="self" href="https://example.com/feed"/>
      <link rel="alternate" href="https://example.com/entry"/>
      <id>urn:1</id><published>2026-12-21T03:00:00Z</published>
      <author><name>John Roe</name></author>
      <summary>Sum</summary></entry></feed>`)
    expect(feed.items).toHaveLength(1)
    expect(feed.items[0].url).toBe('https://example.com/entry')
    expect(feed.items[0].author).toBe('John Roe')
  })
  it('skips items without title or link', () => {
    const feed = parseFeedXml(
      `<rss><channel><item><title>No link</title></item></channel></rss>`
    )
    expect(feed.items).toHaveLength(0)
  })
})

describe('OPML', () => {
  const opml = `<?xml version="1.0"?><opml version="2.0"><body>
    <outline text="Technology" title="Technology">
      <outline text="Example Tech" type="rss" xmlUrl="https://example.com/tech.xml" htmlUrl="https://example.com"/>
    </outline>
    <outline text="Loose" type="rss" xmlUrl="https://example.org/feed"/>
  </body></opml>`
  it('ignores OPML nesting: feeds have no folder', () => {
    const feeds = parseOpml(opml)
    expect(feeds).toHaveLength(2)
    expect(feeds[0].folder).toBeUndefined()
  })
  it('round-trips', () => {
    const feeds = parseOpml(opml)
    expect(parseOpml(buildOpml(feeds))).toEqual(feeds)
  })
})

describe('dedupe + cluster', () => {
  it('dedupes same canonical url, keeps fullest', () => {
    const out = dedupeItems([
      item({ id: 'a', wordCount: 100 }),
      item({ id: 'b', wordCount: 900 }),
    ])
    expect(out).toHaveLength(1)
    expect(out[0].id).toBe('b')
  })
  it('dedupes near-identical title from same feed', () => {
    const out = dedupeItems([
      item({ id: 'a', canonicalUrl: 'https://example.com/1' }),
      item({ id: 'b', canonicalUrl: 'https://example.com/2' }),
    ])
    expect(out).toHaveLength(1)
  })
  it('clusters same story across outlets', () => {
    const clusters = clusterItems([
      item({ id: 'a', feedId: 'f1', wordCount: 200 }),
      item({
        id: 'b',
        feedId: 'f2',
        title: 'Winter ferries and harbors story',
        canonicalUrl: 'https://other.example/ferries',
        wordCount: 800,
      }),
      item({
        id: 'c',
        feedId: 'f3',
        title: 'Completely different topic about orchards',
        canonicalUrl: 'https://third.example/orchards',
      }),
    ])
    expect(clusters).toHaveLength(2)
    const big = clusters.find((c) => c.alsoCovered.length === 1)
    expect(big.item.id).toBe('b')
    // Coverage panel data: other outlet headline + dek ride along.
    expect(big.alsoCovered[0].title).toBeTruthy()
    expect(typeof big.alsoCovered[0].dek).toBe('string')
  })
  it('title similarity is symmetric-ish and bounded', () => {
    expect(titleSimilarity('harbor ferries winter', 'winter harbor')).toBeGreaterThan(0.5)
    expect(titleSimilarity('harbor ferries', 'orchard apples')).toBe(0)
  })
})

describe('assignSection', () => {
  it('topic only: no feed prior, no learned lean', () => {
    expect(
      assignSection(
        item({ title: 'Senate passes the election bill', summary: 'congress vote' }),
        { 'feed:f1': 'Technology' }
      )
    ).toBe('Politics')
  })
  it('Local is Madison/Wisconsin topic, whatever the outlet', () => {
    expect(
      assignSection(item({ title: 'Madison council backs the housing plan', summary: '' }))
    ).toBe('Local')
    expect(
      assignSection(item({ title: 'Wisconsin measles cases climb', summary: '' }))
    ).toBe('Local')
    expect(
      sectionForStory('Local', item({ title: 'Singer dies at 91', summary: 'falsetto hits' }))
    ).not.toBe('Local')
    expect(
      sectionForStory('Technology', item({ title: 'Senator opposes Fort data center', summary: 'MONROE COUNTY, Wis. -- opposition' }))
    ).toBe('Local')
    // A local outlet's national story is its topic section.
    expect(
      assignSection(
        item({ feedTitle: 'Local Paper', title: 'Senate passes the election bill', summary: 'congress' })
      )
    ).toBe('Politics')
  })
  it('keywords after that, fixed taxonomy only', () => {
    expect(
      assignSection(
        item({ title: 'New chip speeds up every computer', summary: 'software data' })
      )
    ).toBe('Technology')
    expect(
      assignSection(item({ title: 'Senate passes election bill', summary: 'voters' }))
    ).toBe('Politics')
    expect(SECTIONS).toContain(assignSection(item({ title: 'zzz qqq' })))
  })
})

describe('Packers: Local, only when super important', () => {
  const story = (id, title, over = {}) => ({
    id,
    item: item({ id, feedId: id, title }),
    alsoCovered: [],
    clusterSize: 1,
    section: 'Local',
    mustRead: false,
    handled: false,
    memberIds: [id],
    score: 10,
    breakdown: {},
    reasons: [],
    ...over,
  })
  it('files Packers in Local, whatever AI or keywords say', () => {
    const recap = item({ title: 'Packers beat the Bears 28-7', summary: 'touchdown league coach' })
    expect(assignSection(recap)).toBe('Local')
    expect(sectionForStory('Arts and Culture', recap)).toBe('Local')
    expect(isPackersStory(item({ title: 'Meatpackers are missing out' }))).toBe(false)
    // A summary mention alone is not a Packers story.
    expect(isPackersStory(item({ title: 'Wisconsin budget passes', summary: 'Packers fans watched' }))).toBe(false)
  })
  it('routine Packers demote to also-in-feeds; super-important print in Local', () => {
    const routine = story('routine', 'Packers prepare for Bears game', {
      score: 99,
      longTermImportance: 55,
      weirdness: 90,
    })
    const big = story('big', 'Packers win the Super Bowl', {
      score: 5,
      longTermImportance: PACKERS_IMPORTANCE_THRESHOLD,
    })
    const other = story('other', 'Madison council backs housing', {
      score: 6,
      longTermImportance: 60,
    })
    const layout = layoutEdition([routine, big, other], {})
    expect(layout.alsoInFeeds.map((x) => x.id)).toEqual(['routine'])
    const placed = [
      layout.frontLead,
      ...layout.frontSecondary,
      ...layout.frontBriefs,
      ...layout.sections.flatMap((sec) => [sec.lead, ...sec.stories]),
    ].filter(Boolean)
    expect(placed.map((x) => x.id).sort()).toEqual(['big', 'other'])
    expect(placed.find((x) => x.id === 'big').section).toBe('Local')
  })
  it('must-read Packers are exempt from the gate', () => {
    const layout = layoutEdition(
      [story('must', 'Packers notebook', { mustRead: true, longTermImportance: 10 })],
      {}
    )
    expect(layout.stillToRead.map((x) => x.id)).toEqual(['must'])
    expect(layout.alsoInFeeds).toHaveLength(0)
  })
  it('fallback importance caps routine Packers and clears milestones', () => {
    const routine = fallbackLongTermImportance({
      item: item({ title: 'Packers beat the Bears', summary: 'recap', wordCount: 4000, sourceWeight: 2 }),
      clusterSize: 4,
      section: 'Local',
    })
    expect(routine).toBeLessThanOrEqual(25)
    const big = fallbackLongTermImportance({
      item: item({ title: 'Packers win the Super Bowl', summary: '', wordCount: 300 }),
      clusterSize: 1,
      section: 'Local',
    })
    expect(big).toBeGreaterThanOrEqual(PACKERS_IMPORTANCE_THRESHOLD)
  })
})

describe('scoreStory', () => {
  const base = (over = {}) => ({
    id: 's1',
    item: item(),
    alsoCovered: [],
    clusterSize: 1,
    section: 'World',
    mustRead: false,
    handled: false,
    memberIds: ['s1'],
    ...over,
  })
  const now = new Date('2026-12-21T06:00:00Z')
  it('cluster size and source weight raise score, with reasons', () => {
    const plain = scoreStory(base(), { now })
    const big = scoreStory(
      base({
        item: item({ sourceWeight: 2 }),
        clusterSize: 4,
        alsoCovered: [{}, {}, {}],
      }),
      { now }
    )
    expect(big.score).toBeGreaterThan(plain.score)
    expect(big.reasons.join(' ')).toContain('heavy source')
    expect(big.reasons.join(' ')).toContain('4 outlets')
    expect(Object.keys(big.breakdown)).toEqual([
      'longTerm',
      'source',
      'cluster',
      'depth',
      'affinity',
      'freshness',
      'vitriol',
      'novelty',
      'follow',
      'slowFeed',
    ])
  })
  it('affinity moves score both ways', () => {
    const up = scoreStory(base(), { now, affinity: { 'feed:feed1': 1 } })
    const down = scoreStory(base(), { now, affinity: { 'feed:feed1': -1 } })
    expect(up.score).toBeGreaterThan(down.score)
  })
})

describe('layoutEdition', () => {
  const story = (id, section, score, feedId = id, over = {}) => ({
    id,
    item: item({ id, feedId }),
    alsoCovered: [],
    clusterSize: 1,
    section,
    mustRead: false,
    handled: false,
    memberIds: [id],
    score,
    breakdown: {},
    reasons: [],
    ...over,
  })
  it('keeps top 12 per section by default, demotes remainder, no story twice', () => {
    // 25 World + 25 Technology: 12 kept from each, 26 also-in-feeds.
    const stories = Array.from({ length: 50 }, (_, i) =>
      story('s' + i, i % 2 ? 'World' : 'Technology', 50 - i)
    )
    const layout = layoutEdition(stories, {
      sectionOrder: ['World', 'Technology'],
    })
    expect(layout.total).toBe(24)
    expect(layout.alsoInFeeds).toHaveLength(26)
    const placed = [
      layout.frontLead,
      ...layout.frontSecondary,
      ...layout.frontBriefs,
      ...layout.sections.flatMap((s) => [s.lead, ...s.stories]),
    ].filter(Boolean)
    expect(new Set(placed.map((s) => s.id)).size).toBe(placed.length)
    expect(placed.length).toBe(24)
    // Front page comes from the section winners only.
    const alsoIds = new Set(layout.alsoInFeeds.map((s) => s.id))
    expect(placed.some((s) => alsoIds.has(s.id))).toBe(false)
    // Kept stories are each section's top scorers.
    expect(layout.alsoInFeeds.every((s) => s.score < 27)).toBe(true)
  })
  it('per-section cap is tunable; a thin section keeps everything', () => {
    const stories = [
      ...Array.from({ length: 5 }, (_, i) => story('w' + i, 'World', 20 - i)),
      story('t0', 'Technology', 1),
    ]
    const layout = layoutEdition(stories, {
      perSectionCap: 2,
      sectionOrder: ['World', 'Technology'],
    })
    expect(layout.total).toBe(3) // 2 World + the lone Technology story
    expect(layout.alsoInFeeds.map((s) => s.id)).toEqual(['w2', 'w3', 'w4'])
  })
  it('diversity cap keeps one section off the whole front page', () => {
    const stories = [
      ...Array.from({ length: 8 }, (_, i) => story('w' + i, 'World', 20 - i)),
      story('t0', 'Technology', 5),
      story('t1', 'Technology', 4),
    ]
    const layout = layoutEdition(stories, {
      sectionOrder: ['World', 'Technology'],
    })
    const front = [layout.frontLead, ...layout.frontSecondary]
    expect(front.filter((s) => s.section === 'World').length).toBeLessThanOrEqual(2)
    expect(front.some((s) => s.section === 'Technology')).toBe(true)
  })
  it('rotates lead section when runner-up is close', () => {
    const layout = layoutEdition(
      [story('a', 'World', 10), story('b', 'Technology', 9)],
      { sectionOrder: ['World', 'Technology'], yesterdayLeadSection: 'World' }
    )
    expect(layout.frontLead.id).toBe('b')
  })
  it('per-feed cap stops one feed filling the edition', () => {
    // 10 top stories all from one feed across sections, then
    // lower stories from other feeds: only 4 of the one feed
    // are kept by default, the rest demote to also-in-feeds.
    const stories = [
      ...Array.from({ length: 10 }, (_, i) =>
        story('f' + i, i % 2 ? 'World' : 'Technology', 30 - i, 'wire')
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        story('o' + i, i % 2 ? 'World' : 'Technology', 10 - i)
      ),
    ]
    const layout = layoutEdition(stories, {
      sectionOrder: ['World', 'Technology'],
    })
    const placed = [
      layout.frontLead,
      ...layout.frontSecondary,
      ...layout.frontBriefs,
      ...layout.sections.flatMap((s) => [s.lead, ...s.stories]),
    ].filter(Boolean)
    expect(placed.filter((s) => s.item.feedId === 'wire')).toHaveLength(4)
    expect(
      layout.alsoInFeeds.filter((s) => s.item.feedId === 'wire')
    ).toHaveLength(6)
    // Tunable: a higher cap keeps more of the feed.
    const wide = layoutEdition(stories, {
      perFeedCap: 10,
      sectionOrder: ['World', 'Technology'],
    })
    expect(wide.total).toBeGreaterThan(layout.total - 1)
  })
  it('empty day is a valid layout', () => {
    const layout = layoutEdition([], {})
    expect(layout.frontLead).toBeNull()
    expect(layout.total).toBe(0)
  })
})

describe('misc pure', () => {
  it('dek truncates at a sentence', () => {
    const dek = dekFrom('One sentence here. ' + 'More words follow. '.repeat(30), '')
    expect(dek.length).toBeLessThanOrEqual(280)
  })
  it('editionDateKey is YYYY-MM-DD in the given zone', () => {
    const evening = new Date('2026-12-22T01:18:00Z')
    // UTC has rolled to Dec 22; New York is still Dec 21 evening.
    expect(editionDateKey(evening)).toBe('2026-12-22')
    expect(editionDateKey(evening, 'America/New_York')).toBe(
      '2026-12-21'
    )
    expect(editionTimeKey(evening, 'America/New_York')).toBe('20:18')
    // Morning boundary the other way: Tokyo is a day ahead.
    expect(
      editionDateKey(new Date('2026-12-21T16:00:00Z'), 'Asia/Tokyo')
    ).toBe('2026-12-22')
    // Invalid zone falls back to UTC, never throws.
    expect(editionDateKey(evening, 'Not/AZone')).toBe('2026-12-22')
  })
  it('resolveTimeZone: settings, then fallback, then UTC', () => {
    expect(resolveTimeZone({ timeZone: 'Europe/London' })).toBe(
      'Europe/London'
    )
    expect(resolveTimeZone({}, 'America/New_York')).toBe(
      'America/New_York'
    )
    expect(resolveTimeZone({ timeZone: 'junk' }, 'also/junk')).toBe(
      'UTC'
    )
    expect(resolveTimeZone(null)).toBe('UTC')
  })
  it('mailto carries headline, byline, url, capped body', () => {
    const href = storyMailto({
      title: 'Harbor ferries & winter',
      url: 'https://example.com/story',
      author: 'A. Reporter',
      outlet: 'Example Outlet',
      publishedAt: '2026-12-21T04:00:00Z',
      dek: 'The dek.',
      markdown: 'word '.repeat(2000),
    })
    expect(href.startsWith('mailto:?subject=')).toBe(true)
    const body = decodeURIComponent(href.split('&body=')[1])
    expect(body).toContain('A. Reporter · Example Outlet')
    expect(body).toContain('https://example.com/story')
    expect(body).toContain('The dek.')
    expect(body).toContain('…')
    expect(body.length).toBeLessThanOrEqual(1750)
  })
})

describe('must-read carryover', () => {
  const story = (id, over = {}) => ({
    id,
    item: item({ id, feedId: id, firstEditionDate: '2026-12-21' }),
    alsoCovered: [],
    clusterSize: 1,
    section: 'World',
    mustRead: true,
    handled: false,
    memberIds: [id],
    score: 1,
    breakdown: {},
    reasons: [],
    ...over,
  })

  it('handled is read, dismissed, or read-later only', () => {
    expect(isHandled({ readAt: new Date() })).toBe(true)
    expect(isHandled({ dismissedAt: new Date() })).toBe(true)
    expect(isHandled({ readLaterAt: new Date() })).toBe(true)
    // Highlighting and email-opened do not clear the debt.
    expect(isHandled({ highlightCount: 3, emailedAt: new Date() })).toBe(false)
    expect(isHandled({})).toBe(false)
  })

  it('still-to-read is unhandled must-read only, oldest first', () => {
    const out = selectStillToRead([
      story('new', { item: item({ id: 'new', firstEditionDate: '2026-12-21' }) }),
      story('old', { item: item({ id: 'old', firstEditionDate: '2026-12-18' }) }),
      story('done', { handled: true }),
      story('eph', { mustRead: false }),
    ])
    expect(out.map((s) => s.id)).toEqual(['old', 'new'])
  })

  it('must-read sits outside the per-section cap and is never demoted', () => {
    const ephemeral = Array.from({ length: 50 }, (_, i) =>
      story('e' + i, { mustRead: false, score: 50 - i })
    )
    const layout = layoutEdition(
      [...ephemeral, story('debt', { score: -99 })],
      { sectionOrder: ['World'] }
    )
    expect(layout.stillToRead.map((s) => s.id)).toEqual(['debt'])
    expect(layout.total).toBe(12) // top 12 World; debt does not eat a slot
    expect(layout.alsoInFeeds).toHaveLength(38)
    expect(layout.alsoInFeeds.some((s) => s.id === 'debt')).toBe(false)
  })

  it('handled must-read rejoins the ranked paper', () => {
    const layout = layoutEdition([story('done', { handled: true, score: 5 })], {
      sectionOrder: ['World'],
    })
    expect(layout.stillToRead).toHaveLength(0)
    expect(layout.frontLead.id).toBe('done')
  })

  it('cluster inherits must-read from any member feed', () => {
    const clusters = clusterItems([
      item({ id: 'a', feedId: 'f1', wordCount: 900 }),
      item({
        id: 'b',
        feedId: 'f2',
        mustRead: true,
        title: 'Winter ferries and harbors story',
        canonicalUrl: 'https://other.example/ferries',
        wordCount: 100,
      }),
    ])
    expect(clusters).toHaveLength(1)
    expect(clusters[0].mustRead).toBe(true)
    expect(clusters[0].item.id).toBe('a') // fullest text still readable
    expect(clusters[0].memberIds.sort()).toEqual(['a', 'b'])
  })

  it('dedupe inherits must-read and keeps member ids', () => {
    const out = dedupeItems([
      item({ id: 'a', wordCount: 900 }),
      item({ id: 'b', wordCount: 10, mustRead: true }),
    ])
    expect(out).toHaveLength(1)
    expect(out[0].mustRead).toBe(true)
    expect(out[0].memberIds.sort()).toEqual(['a', 'b'])
  })

  it('age labels', () => {
    expect(ageLabel('2026-12-21', '2026-12-21')).toBe('today')
    expect(ageLabel('2026-12-20', '2026-12-21')).toBe('from yesterday')
    expect(ageLabel('2026-12-15', '2026-12-21')).toBe('from Tuesday')
    expect(ageLabel('2026-12-01', '2026-12-21')).toBe('20 days old')
  })

  it('progress names both counts', () => {
    expect(editionProgress(12, 38, 4)).toBe(
      'Looked at 12 of 38 · 4 still to read.'
    )
    expect(editionProgress(38, 38, 2)).toBe(
      "That's today's edition · 2 still to read."
    )
    expect(editionProgress(38, 38, 0)).toBe("That's today's edition.")
  })
})

describe('AI grouping validation (mocked replies, no live calls)', () => {
  const valid = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'])
  it('drops hallucinated ids, singletons, and overlaps', () => {
    const groups = validateAiGroups(
      [
        { ids: ['a', 'b', 'nope', 'also-fake'], topic: 'harbor strike' },
        { ids: ['b', 'c'], topic: 'overlap loses' },
        { ids: ['d'], topic: 'singleton' },
        { ids: 'not-an-array' },
        null,
        { ids: ['e', 'f'] },
      ],
      valid
    )
    expect(groups).toEqual([
      { ids: ['a', 'b'], topic: 'harbor strike', disagreement: null },
      { ids: ['e', 'f'], topic: null, disagreement: null },
    ])
  })
  it('caps group size', () => {
    const groups = validateAiGroups(
      [{ ids: [...valid], topic: 'everything' }],
      valid
    )
    expect(groups[0].ids).toHaveLength(8)
  })
  it('non-array reply is no groups (fallback path)', () => {
    expect(validateAiGroups(null, valid)).toEqual([])
    expect(validateAiGroups('groups!', valid)).toEqual([])
  })
  it('assessments clamp score, check section, drop unknown ids', () => {
    const out = validateAiAssessments(
      [
        { id: 'a', section: 'Sports', longTermImportance: 140, vitriol: 250, rationale: 'final', topic: 'cup final' },
        { id: 'b', section: 'Gossip', longTermImportance: -5, vitriol: 'furious' },
        { id: 'ghost', section: 'World', longTermImportance: 90 },
        { id: 'a', section: 'World', longTermImportance: 10 },
      ],
      valid
    )
    expect(out.size).toBe(2)
    expect(out.get('a').longTermImportance).toBe(100)
    expect(out.get('a').section).toBe('Arts and Culture')
    expect(out.get('b').section).toBeNull()
    expect(out.get('b').longTermImportance).toBe(0)
    // Vitriol clamps like long-term; a non-number is absent (null),
    // so the deterministic fallback fills it in at scoring.
    expect(out.get('a').vitriol).toBe(100)
    expect(out.get('b').vitriol).toBeNull()
  })
  it('applyAiGroups merges clusters, fullest readable, must-read inherits', () => {
    const clusters = clusterItems([
      item({ id: 'a', feedId: 'f1', wordCount: 200, title: 'Harbor strike talks resume' }),
      item({ id: 'b', feedId: 'f1', wordCount: 900, mustRead: true, title: 'Harbor ferry strike talks resume Monday', canonicalUrl: 'https://other.example/ferry' }),
      item({ id: 'c', feedId: 'f3', title: 'Orchard harvest report', canonicalUrl: 'https://third.example/orchard' }),
    ])
    const merged = applyAiGroups(clusters, [{ ids: ['a', 'b'], topic: 'harbor strike', disagreement: null }])
    expect(merged).toHaveLength(2)
    const big = merged.find((c) => c.topic === 'harbor strike')
    expect(big.item.id).toBe('b')
    expect(big.mustRead).toBe(true)
    expect(big.memberIds.sort()).toEqual(['a', 'b'])
    expect(big.alsoCovered).toHaveLength(1)
    // No groups = deterministic clusters untouched (AI fallback).
    expect(applyAiGroups(clusters, [])).toBe(clusters)
  })
})

describe('long-term importance ranking', () => {
  const now = new Date('2026-12-21T06:00:00Z')
  const base = (over = {}) => ({
    id: 's1',
    item: item(),
    alsoCovered: [],
    clusterSize: 1,
    section: 'World',
    mustRead: false,
    handled: false,
    memberIds: ['s1'],
    ...over,
  })
  it('long-term score is the primary axis', () => {
    const lasting = scoreStory(
      base({ longTermImportance: 90, longTermRationale: 'new law' }),
      { now }
    )
    const churn = scoreStory(
      base({
        item: item({ sourceWeight: 2, wordCount: 2000 }),
        clusterSize: 3,
        alsoCovered: [{}, {}],
        longTermImportance: 10,
      }),
      { now }
    )
    expect(lasting.score).toBeGreaterThan(churn.score)
    expect(lasting.reasons.join(' ')).toContain('long-term importance 90/100')
    expect(lasting.reasons.join(' ')).toContain('new law')
  })
  it('fallback: sports result is ephemeral, championship is not', () => {
    const result = fallbackLongTermImportance({
      item: item({ title: 'Home team beat visitors 3-1, recap', wordCount: 400 }),
      clusterSize: 1,
      section: 'Arts and Culture',
    })
    const title = fallbackLongTermImportance({
      item: item({ title: 'Championship record falls in final', wordCount: 400 }),
      clusterSize: 1,
      section: 'Arts and Culture',
    })
    expect(result).toBeLessThan(25)
    expect(title).toBeGreaterThan(result + 30)
  })
  it('fallback fills in when AI gave no score', () => {
    const scored = scoreStory(base(), { now })
    expect(scored.longTermImportance).toBeGreaterThanOrEqual(0)
    expect(scored.breakdown.longTerm).toBeGreaterThan(0)
  })
  it('sections lay out in fixed newspaper order, empty omitted', () => {
    const story = (id, section, score) => ({
      ...base({ id, section }),
      item: item({ id, feedId: id }),
      memberIds: [id],
      score,
      breakdown: {},
      reasons: [],
    })
    const stories = []
    let score = 100
    for (const section of SECTIONS) {
      for (let i = 0; i < 3; i++) {
        stories.push(story(section + i, section, score--))
      }
    }
    const layout = layoutEdition(stories, {})
    const order = layout.sections.map((s) => s.section)
    // Sections present appear in fixed newspaper order.
    expect(order).toEqual(SECTIONS.filter((sec) => order.includes(sec)))
    expect(order.at(-1)).toBe('Weird')
  })
})

describe('feedback affinity', () => {
  const now = new Date('2026-12-21T06:00:00Z')
  it('targets: lead full, cluster members half, section+topic full', () => {
    const targets = feedbackTargets({
      item: item({ id: 'a', feedId: 'f1', author: 'Jane Doe' }),
      members: [
        item({ id: 'a', feedId: 'f1', author: 'Jane Doe' }),
        item({ id: 'b', feedId: 'f2', author: 'John Roe' }),
      ],
      section: 'Technology',
      topic: 'Chip Shortage',
    })
    const byKey = Object.fromEntries(targets.map((t) => [t.key, t.weight]))
    expect(byKey['feed:f1']).toBe(1)
    expect(byKey['feed:f2']).toBe(0.5)
    expect(byKey['author:jane doe']).toBe(1)
    expect(byKey['author:john roe']).toBe(0.5)
    expect(byKey['section:Technology']).toBe(1)
    expect(byKey['topic:chip shortage']).toBe(1)
  })
  it('positive raises, negative sinks, effect decays', () => {
    const targets = [{ key: 'section:Sports', weight: 1 }]
    const fresh = computeAffinityFromEvents(
      [{ targets, value: 2, at: now }],
      now
    )
    const old = computeAffinityFromEvents(
      [{ targets, value: 2, at: new Date(now.getTime() - 180 * 86_400_000) }],
      now
    )
    const down = computeAffinityFromEvents(
      [{ targets, value: -2, at: now }],
      now
    )
    expect(fresh['section:Sports']).toBeGreaterThan(0.4)
    expect(old['section:Sports']).toBeLessThan(fresh['section:Sports'] / 2)
    expect(down['section:Sports']).toBeLessThan(-0.4)
    expect(decayFactor(new Date(now.getTime() - 90 * 86_400_000), now)).toBe(0.5)
  })
  it('negative feedback never hides a must-read story', () => {
    const story = {
      id: 'debt',
      item: item({ id: 'debt', feedId: 'f1', firstEditionDate: '2026-12-20' }),
      alsoCovered: [],
      clusterSize: 1,
      section: 'Sports',
      mustRead: true,
      handled: false,
      memberIds: ['debt'],
      score: -50,
      breakdown: {},
      reasons: [],
    }
    const layout = layoutEdition([story], {})
    expect(layout.stillToRead.map((s) => s.id)).toEqual(['debt'])
    expect(layout.alsoInFeeds).toHaveLength(0)
  })
})

describe('vitriol / tone', () => {
  const now = new Date('2026-12-21T06:00:00Z')
  const base = (over = {}) => ({
    id: 's1',
    item: item(),
    alsoCovered: [],
    clusterSize: 1,
    section: 'World',
    mustRead: false,
    handled: false,
    memberIds: ['s1'],
    longTermImportance: 50,
    ...over,
  })

  it('merge carries vitriol: representative wins, members fill gaps', () => {
    const calm = { id: 'a', section: 'World', longTermImportance: 40, vitriol: 5, rationale: null, topic: null }
    const heated = { id: 'b', section: 'Politics', longTermImportance: 80, vitriol: 90, rationale: 'rant', topic: 'feud' }
    // Representative assessed: its own (calm) tone is what readers see.
    expect(mergeAiAssessments([calm, heated], 'a').vitriol).toBe(5)
    // Representative unassessed for tone: most heated member carries.
    const noTone = { ...calm, vitriol: null }
    const merged = mergeAiAssessments([noTone, heated], 'a')
    expect(merged.vitriol).toBe(90)
    expect(merged.longTermImportance).toBe(40) // rep still wins there
    // No representative assessment at all: strongest/most heated fill.
    const filled = mergeAiAssessments([heated], 'a')
    expect(filled.vitriol).toBe(90)
    expect(filled.section).toBe('Politics')
    expect(mergeAiAssessments([], 'a')).toBeNull()
  })

  it('fallback: calm news low, loaded/shouting headline high, acronyms safe', () => {
    const calm = fallbackVitriol({
      title: 'Council approves harbor ferry schedule',
      summary: 'The vote was 6-3 after a short debate.',
    })
    const heated = fallbackVitriol({
      title: 'CORRUPT idiots SLAM disgraceful, pathetic plan!!',
      summary: 'A shameful, outrageous fraud, critics furiously say!',
    })
    const ironic = fallbackVitriol({
      title: "When Did 'Having It All' Get So Ridiculous?",
      summary: 'The squabbles are absurd, and the whole nonsense is laughable.',
    })
    expect(ironic).toBeGreaterThanOrEqual(25)
    // AI under-scores irony; the floor lifts it into 25-40.
    expect(
      calibratedVitriol(15, {
        title: "When Did 'Having It All' Get So Ridiculous?",
        summary: 'smooth over her marital squabbles',
      })
    ).toBeGreaterThanOrEqual(25)
    expect(ironic).toBeLessThanOrEqual(60)
    const acronym = fallbackVitriol({
      title: 'NASA and NOAA publish harbor data',
      summary: 'Agencies released the annual survey.',
    })
    expect(calm).toBeLessThan(15)
    expect(heated).toBeGreaterThan(55)
    expect(heated).toBeLessThanOrEqual(85) // modest cap, never a full rant
    expect(acronym).toBeLessThan(15)
  })

  it('ranking penalizes vitriol; weight tunes it, 0 ignores tone', () => {
    const calm = scoreStory(base({ vitriol: 0 }), { now })
    const heated = scoreStory(base({ vitriol: 100 }), { now })
    expect(calm.breakdown.vitriol).toBe(0)
    expect(heated.breakdown.vitriol).toBe(-2.5)
    expect(heated.score).toBeCloseTo(calm.score - 2.5, 5)
    expect(heated.reasons.join(' ')).toContain('vitriol 100/100')
    // Both scores are in the why reasons.
    expect(heated.reasons.join(' ')).toContain('long-term importance 50/100')
    const ignored = scoreStory(base({ vitriol: 100 }), {
      now,
      weights: { vitriol: 0 },
    })
    expect(ignored.score).toBeCloseTo(calm.score, 5)
    const doubled = scoreStory(base({ vitriol: 100 }), {
      now,
      weights: { vitriol: 2 },
    })
    expect(doubled.breakdown.vitriol).toBe(-5)
  })

  it('fallback fills vitriol when AI gave none, and it is carried on the story', () => {
    const scored = scoreStory(
      base({
        item: item({
          title: 'Shameful corrupt fraud!!',
          summary: 'Outrageous and disgraceful.',
        }),
      }),
      { now }
    )
    expect(scored.vitriol).toBeGreaterThan(30)
    expect(scored.breakdown.vitriol).toBeLessThan(0)
    const calm = scoreStory(base(), { now })
    expect(calm.vitriol).toBeLessThan(15)
  })

  it('a heated story can be outranked by a calmer equal-importance one', () => {
    const heated = scoreStory(base({ id: 'h', vitriol: 95 }), { now })
    const calm = scoreStory(base({ id: 'c', vitriol: 5 }), { now })
    expect(calm.score).toBeGreaterThan(heated.score)
  })
})

describe('publish days: weekdays, non-holiday', () => {
  it('computes the 2026 federal holidays from the rules', () => {
    expect(federalHolidays(2026).map((h) => h.date)).toEqual([
      '2026-01-01', // New Year's Day (Thu)
      '2026-01-19', // MLK, 3rd Mon Jan
      '2026-02-16', // Washington's Birthday, 3rd Mon Feb
      '2026-05-25', // Memorial Day, last Mon May
      '2026-06-19', // Juneteenth (Fri)
      '2026-07-04', // Independence Day (Sat)
      '2026-09-07', // Labor Day, 1st Mon Sep
      '2026-10-12', // Columbus Day, 2nd Mon Oct
      '2026-11-11', // Veterans Day (Wed)
      '2026-11-26', // Thanksgiving, 4th Thu Nov
      '2026-12-25', // Christmas (Fri)
    ])
  })

  it('weekday rules move with the year', () => {
    const byName = Object.fromEntries(
      federalHolidays(2027).map((h) => [h.name, h.date])
    )
    expect(byName['Martin Luther King Jr. Day']).toBe('2027-01-18')
    expect(byName["Washington's Birthday"]).toBe('2027-02-15')
    expect(byName['Memorial Day']).toBe('2027-05-31')
    expect(byName['Thanksgiving Day']).toBe('2027-11-25')
  })

  it('observed dates: Saturday holiday observed Friday', () => {
    const observed = (year, name) =>
      federalHolidays(year).find((h) => h.name === name).observedDate
    expect(observed(2026, 'Independence Day')).toBe('2026-07-03')
    expect(observed(2021, 'Christmas Day')).toBe('2021-12-24')
    expect(observed(2021, 'Juneteenth National Independence Day')).toBe(
      '2021-06-18'
    )
    // Saturday Jan 1 is observed in the previous year.
    expect(observed(2022, "New Year's Day")).toBe('2021-12-31')
    expect(observed(2023, 'Veterans Day')).toBe('2023-11-10')
  })

  it('observed dates: Sunday holiday observed Monday', () => {
    const observed = (year, name) =>
      federalHolidays(year).find((h) => h.name === name).observedDate
    expect(observed(2021, 'Independence Day')).toBe('2021-07-05')
    expect(observed(2023, "New Year's Day")).toBe('2023-01-02')
    expect(observed(2022, 'Christmas Day')).toBe('2022-12-26')
    // Weekday holidays are observed on the day itself.
    expect(observed(2026, 'Christmas Day')).toBe('2026-12-25')
    expect(observed(2026, 'Thanksgiving Day')).toBe('2026-11-26')
  })

  it('federalHolidayOn matches actual and observed dates', () => {
    expect(federalHolidayOn('2026-12-25')).toBe('Christmas Day')
    expect(federalHolidayOn('2026-07-03')).toBe('Independence Day')
    expect(federalHolidayOn('2026-07-04')).toBe('Independence Day')
    expect(federalHolidayOn('2021-12-31')).toBe("New Year's Day")
    expect(federalHolidayOn('2026-11-26')).toBe('Thanksgiving Day')
    expect(federalHolidayOn('2026-12-21')).toBeNull()
  })

  it('defaults: Mon-Fri publish, weekend and holidays do not', () => {
    expect(isPublishDay('2026-12-21')).toBe(true) // Monday
    expect(isPublishDay('2026-12-24')).toBe(true) // Thursday
    expect(isPublishDay('2026-12-26')).toBe(false) // Saturday
    expect(isPublishDay('2026-12-27')).toBe(false) // Sunday
    expect(isPublishDay('2026-12-25')).toBe(false) // Christmas, Friday
    expect(isPublishDay('2026-07-03')).toBe(false) // observed Jul 4
    expect(isPublishDay('2026-01-19')).toBe(false) // MLK Day
    expect(isPublishDay('2026-11-26')).toBe(false) // Thanksgiving
    expect(isPublishDay('2021-12-31')).toBe(false) // observed Jan 1
  })

  it('settings: skipHolidays off publishes on holidays', () => {
    const schedule = { publishDays: [1, 2, 3, 4, 5], skipHolidays: false }
    expect(isPublishDay('2026-12-25', schedule)).toBe(true)
    expect(isPublishDay('2026-07-03', schedule)).toBe(true)
    expect(isPublishDay('2026-12-26', schedule)).toBe(false) // Sat
  })

  it('settings: publishDays can add weekends, holidays still skip', () => {
    const schedule = { publishDays: [0, 1, 2, 3, 4, 5, 6], skipHolidays: true }
    expect(isPublishDay('2026-12-26', schedule)).toBe(true) // plain Sat
    expect(isPublishDay('2026-07-04', schedule)).toBe(false) // holiday Sat
    expect(isPublishDay('2026-12-25', schedule)).toBe(false)
    expect(
      isPublishDay('2026-07-04', { ...schedule, skipHolidays: false })
    ).toBe(true)
    expect(isPublishDay('2026-12-21', { publishDays: [] })).toBe(false)
  })

  it('resolvePublishSchedule defaults legacy settings', () => {
    expect(resolvePublishSchedule(undefined)).toEqual({
      publishDays: [1, 2, 3, 4, 5],
      skipHolidays: true,
    })
    expect(resolvePublishSchedule({})).toEqual({
      publishDays: [1, 2, 3, 4, 5],
      skipHolidays: true,
    })
    expect(
      resolvePublishSchedule({ publishDays: [5, 1, 1, 9], skipHolidays: false })
    ).toEqual({ publishDays: [1, 5], skipHolidays: false })
    // Explicitly stored empty stays empty (API rejects setting it).
    expect(resolvePublishSchedule({ publishDays: [] }).publishDays).toEqual([])
  })

  it('nextPublishDay skips weekends and holidays', () => {
    // Christmas Friday + weekend -> Monday.
    expect(nextPublishDay('2026-12-24')).toBe('2026-12-28')
    expect(nextPublishDay('2026-12-25')).toBe('2026-12-28')
    expect(nextPublishDay('2026-12-26')).toBe('2026-12-28')
    // Exclusive by default; inclusive returns the day itself.
    expect(nextPublishDay('2026-12-21')).toBe('2026-12-22')
    expect(
      nextPublishDay('2026-12-21', undefined, { inclusive: true })
    ).toBe('2026-12-21')
    expect(
      nextPublishDay('2026-12-25', undefined, { inclusive: true })
    ).toBe('2026-12-28')
    // Year boundary: Jan 1 2027 is a Friday holiday.
    expect(nextPublishDay('2026-12-30')).toBe('2026-12-31')
    expect(nextPublishDay('2026-12-31')).toBe('2027-01-04')
    // Custom days and the empty schedule.
    expect(nextPublishDay('2026-12-25', { publishDays: [6] })).toBe(
      '2026-12-26'
    )
    expect(nextPublishDay('2026-12-21', { publishDays: [] })).toBeNull()
  })
})


describe('publish window (since previous standard edition)', () => {
  const editions = [
    { date: '2026-12-18', windowEnd: new Date('2026-12-18T11:30:00Z') }, // Fri
    { date: '2026-12-19' }, // Sat manual, never anchors
    { date: '2026-12-20' }, // Sun manual / long read, never anchors
  ]
  it('Monday anchors on Friday morning, not the weekend', () => {
    const prev = previousStandardEdition(editions, '2026-12-21')
    expect(prev.date).toBe('2026-12-18')
    const window = resolveEditionWindow(
      editionGenerationInstant(prev, '05:30', 'America/Chicago'),
      new Date('2026-12-21T11:30:00Z') // Mon 05:30 CT
    )
    expect(window.start.toISOString()).toBe('2026-12-18T11:30:00.000Z')
    // Weekend item is in; Friday pre-generation item is too old.
    expect(itemWindowVerdict(
      { publishedAt: new Date('2026-12-19T18:00:00Z') }, window)).toBe('in')
    expect(itemWindowVerdict(
      { publishedAt: new Date('2026-12-18T11:30:00Z') }, window)).toBe('too-old')
    expect(itemWindowVerdict(
      { publishedAt: new Date('2026-12-18T11:30:01Z') }, window)).toBe('in')
  })
  it('holiday gap: Monday after Christmas Friday anchors Thursday', () => {
    const prev = previousStandardEdition(
      [
        { date: '2026-12-24', windowEnd: new Date('2026-12-24T11:30:00Z') },
        { date: '2026-12-25' }, // Christmas manual, never anchors
      ],
      '2026-12-28'
    )
    expect(prev.date).toBe('2026-12-24')
    const window = resolveEditionWindow(
      editionGenerationInstant(prev, '05:30', 'America/Chicago'),
      new Date('2026-12-28T11:30:00Z')
    )
    expect(itemWindowVerdict(
      { publishedAt: new Date('2026-12-25T15:00:00Z') }, window)).toBe('in')
    expect(itemWindowVerdict(
      { publishedAt: new Date('2026-12-24T10:00:00Z') }, window)).toBe('too-old')
  })
  it('normal weekday is the last 24 hours; first edition too', () => {
    const now = new Date('2026-12-22T11:30:00Z')
    const window = resolveEditionWindow(new Date('2026-12-21T11:30:00Z'), now)
    expect(window.start.toISOString()).toBe('2026-12-21T11:30:00.000Z')
    expect(resolveEditionWindow(null, now).start.toISOString())
      .toBe('2026-12-21T11:30:00.000Z')
  })
  it('must-read window-gated at entry, future waits, undated by fetch', () => {
    const window = resolveEditionWindow(
      new Date('2026-12-21T11:30:00Z'), new Date('2026-12-22T11:30:00Z'))
    // Back catalog from a newly added/marked must-read feed
    // never enters: published before the window is too old.
    expect(itemWindowVerdict(
      { publishedAt: new Date('2026-12-01T00:00:00Z'), mustRead: true },
      window)).toBe('too-old')
    expect(itemWindowVerdict(
      { publishedAt: new Date('2026-12-21T11:30:00Z'), mustRead: true },
      window)).toBe('too-old')
    // Published inside the window: enters Still to read.
    expect(itemWindowVerdict(
      { publishedAt: new Date('2026-12-22T09:00:00Z'), mustRead: true },
      window)).toBe('in')
    expect(itemWindowVerdict(
      { publishedAt: new Date('2026-12-23T00:00:00Z'), mustRead: true },
      window)).toBe('future')
    expect(itemWindowVerdict(
      { publishedAt: null, fetchedAt: new Date('2026-12-22T11:00:00Z') },
      window)).toBe('in')
    expect(itemWindowVerdict({}, window)).toBe('in')
  })
  it('carryover only for stories that entered Still to read', () => {
    expect(mustReadCarryoverEligible({ placement: 'still-to-read' }))
      .toBe(true)
    for (const placement of [
      'section:Essays', 'section-lead:Essays', 'also',
      'outside-window', 'clustered', 'front-lead', null, undefined,
    ]) {
      expect(mustReadCarryoverEligible({ placement })).toBe(false)
    }
  })
  it('must-read derives from feed flag, not stale item flag', () => {
    // Stale stamp on an RSS item whose feed is not must-read.
    expect(storyMustRead(false, { mustRead: true, sourceKind: 'rss' }))
      .toBe(false)
    expect(storyMustRead(true, { mustRead: false })).toBe(true)
    expect(storyMustRead(undefined, {})).toBe(false)
    // Intake post explicitly flagged by its job still counts.
    expect(storyMustRead(false, { mustRead: true, sourceKind: 'intake' }))
      .toBe(true)
  })
  it('dismiss is neutral, thumbs-down is the negative signal', () => {
    expect(implicitAffinityDelta({ dismissedAt: new Date() })).toBe(0)
    expect(implicitAffinityDelta({
      dismissedAt: new Date(), readLaterAt: new Date(),
    })).toBe(1)
    expect(implicitAffinityDelta({ highlightCount: 5 })).toBe(2)
    expect(implicitAffinityDelta({})).toBe(0)
  })
  it('legacy edition anchors on scheduled morning generation', () => {
    // No stored windowEnd (regenerated late that day): anchor is
    // 05:30 local, not the evening regenerate.
    const at = editionGenerationInstant(
      { date: '2026-12-21' }, '05:30', 'America/Chicago')
    expect(at.toISOString()).toBe('2026-12-21T11:30:00.000Z')
    expect(zonedInstant('2026-07-01', '05:30', 'America/Chicago')
      .toISOString()).toBe('2026-07-01T10:30:00.000Z') // CDT
  })
})

describe('thumb comments', () => {
  it('cleanFeedbackComment trims, caps, empties to null', () => {
    expect(cleanFeedbackComment('  more  local   history ')).toBe('more local history')
    expect(cleanFeedbackComment('')).toBeNull()
    expect(cleanFeedbackComment('   ')).toBeNull()
    expect(cleanFeedbackComment(undefined)).toBeNull()
    expect(cleanFeedbackComment('x'.repeat(400))).toHaveLength(280)
  })
  it('recentFeedbackComments newest first, capped, thumb required', () => {
    const items = [
      { feedback: 1, feedbackComment: 'old', title: 'A',
        feedbackAt: new Date('2026-12-01T00:00:00Z') },
      { feedback: -1, feedbackComment: 'new', title: 'B',
        feedbackAt: new Date('2026-12-20T00:00:00Z') },
      { feedbackComment: 'no thumb', title: 'C',
        feedbackAt: new Date('2026-12-21T00:00:00Z') },
      { feedback: 1, feedbackComment: '  ', title: 'D',
        feedbackAt: new Date('2026-12-21T00:00:00Z') },
    ]
    expect(recentFeedbackComments(items).map((c) => c.comment))
      .toEqual(['new', 'old'])
    expect(recentFeedbackComments(items, 1)).toHaveLength(1)
  })
})

describe('sections final order + migration (F)', () => {
  it('order is Technology..Essays, Weird last; no Science/Culture/Sports', () => {
    expect(SECTIONS).toEqual([
      'Technology', 'Business', 'Politics', 'World', 'Local',
      'Arts and Culture', 'Essays', 'Weird',
    ])
  })
  it('legacy names migrate', () => {
    expect(migrateSection('Science')).toBe('Technology')
    expect(migrateSection('culture')).toBe('Arts and Culture')
    expect(migrateSection('Sports')).toBe('Arts and Culture')
    expect(migrateSection('nope')).toBeNull()
    expect(normalizeSectionOrder(['Science', 'Sports', 'Weird', 'Politics']))
      .toEqual(['Technology', 'Arts and Culture', 'Politics', 'Business', 'World', 'Local', 'Essays', 'Weird'])
  })
  it('science keywords land in Technology, sports in Arts and Culture', () => {
    expect(assignSection(item({ title: 'Telescope study of a distant species', summary: 'research' }))).toBe('Technology')
    expect(assignSection(item({ title: 'League championship game', summary: 'coach tournament' }))).toBe('Arts and Culture')
  })
})

describe('intake validation (A)', () => {
  const good = {
    title: 'Harbor plan approved',
    url: 'https://example.com/harbor?utm_source=x',
    source: 'Example Wire',
    author: 'Jane Doe',
    summary: 'One line.',
    fullText: 'Full text here.',
    mustRead: true,
    sectionHint: 'Science',
  }
  it('single item, canonicalized, hint migrated', () => {
    const { items, errors } = validateIntakePayload(good)
    expect(errors).toEqual([])
    expect(items).toHaveLength(1)
    expect(items[0].canonicalUrl).toBe('https://example.com/harbor')
    expect(items[0].sectionHint).toBe('Technology')
    expect(items[0].mustRead).toBe(true)
    expect(items[0].fullText).toBe('Full text here.')
  })
  it('batch reports bad items, keeps good ones', () => {
    const { items, errors } = validateIntakePayload({
      items: [good, { title: 'No url', source: 'X' }, { ...good, url: 'https://example.com/other', sectionHint: 'Nope' }],
    })
    expect(items).toHaveLength(1)
    expect(errors).toHaveLength(2)
  })
  it('dedupe: intake copy and feed copy of same URL merge, must-read inherits', () => {
    const feedCopy = item({ id: 'feed1item', feedId: 'rss1', canonicalUrl: 'https://example.com/harbor', url: 'https://example.com/harbor', wordCount: 100 })
    const intakeCopy = item({
      id: 'intake1item', feedId: 'intake1', feedTitle: 'Example Wire',
      canonicalUrl: 'https://example.com/harbor', url: 'https://example.com/harbor',
      wordCount: 900, mustRead: true, sourceKind: 'intake',
    })
    const deduped = dedupeItems([feedCopy, intakeCopy])
    expect(deduped).toHaveLength(1)
    expect(deduped[0].wordCount).toBe(900)
    expect(deduped[0].mustRead).toBe(true)
    expect(deduped[0].memberIds.sort()).toEqual(['feed1item', 'intake1item'])
  })
  it('pseudo-feed key is stable and distinct', () => {
    expect(intakeFeedKey('Example Wire!')).toBe('intake://example-wire')
    expect(isIntakeFeed({ type: 'intake', xmlUrl: 'intake://x' })).toBe(true)
    expect(isIntakeFeed({ type: 'rss', xmlUrl: 'https://example.com/feed' })).toBe(false)
  })
  it('must-read intake story carries in Still to read until handled', () => {
    const story = {
      id: 'i1', item: item({ id: 'i1', sourceKind: 'intake' }), alsoCovered: [],
      clusterSize: 1, section: 'World', mustRead: true, handled: false,
      memberIds: ['i1'], score: 1, breakdown: {}, reasons: [],
    }
    expect(selectStillToRead([story]).map((x) => x.id)).toEqual(['i1'])
    expect(selectStillToRead([{ ...story, handled: true }])).toEqual([])
  })
})

describe('stored full text (B)', () => {
  it('save body carries stored text verbatim, no refetch shape', () => {
    const body = saveArticleBodyForItem(
      {
        canonicalUrl: 'https://example.com/a', title: 'A',
        markdown: 'Stored full text.', summary: 'Short.',
        author: 'Jane Doe', outlet: 'Example Wire',
        publishedAt: new Date('2026-12-20T00:00:00Z'),
      },
      'unread'
    )
    expect(body.text).toBe('Stored full text.')
    expect(body.author).toBe('Jane Doe')
    expect(body.outlet).toBe('Example Wire')
    expect(body.state).toBe('unread')
  })
  it('summary is the fallback when no full text stored', () => {
    const body = saveArticleBodyForItem(
      { canonicalUrl: 'https://example.com/a', title: 'A', markdown: '', summary: 'Only summary.' },
      'none'
    )
    expect(body.text).toBe('Only summary.')
  })
})

describe('weather (C)', () => {
  it('formats Snow · 28°/17° with no time', () => {
    expect(weatherLabel({ condition: 'Snow', highF: 28.4, lowF: 16.6 })).toBe('Snow · 28°/17°')
  })
  it('parses Open-Meteo daily for the date; malformed omits', () => {
    const raw = {
      daily: {
        time: ['2026-12-21', '2026-12-22'],
        weather_code: [71, 0],
        temperature_2m_max: [28, 35],
        temperature_2m_min: [17, 20],
      },
    }
    expect(parseOpenMeteoDaily(raw, '2026-12-21')?.label).toBe('Snow · 28°/17°')
    expect(parseOpenMeteoDaily(raw, '2026-12-25')).toBeNull()
    expect(parseOpenMeteoDaily(null, '2026-12-21')).toBeNull()
    expect(parseOpenMeteoDaily({ daily: { time: [] } }, '2026-12-21')).toBeNull()
  })
  it('lat/lon validation; empty default is no location', () => {
    expect(validLatLon(null, null)).toBeNull()
    expect(validLatLon('', '')).toBeNull()
    expect(validLatLon(999, 0)).toBeNull()
    expect(validLatLon(43, -89)).toEqual({ lat: 43, lon: -89 })
    expect(parseGeocode({ results: [{ latitude: 43, longitude: -89, name: 'Somewhere' }] })?.name).toBe('Somewhere')
    expect(parseGeocode({})).toBeNull()
  })
})

describe('why this rank (D1)', () => {
  it('carries importance, vitriol, affinity, blend, rationale', () => {
    const why = whyThisRank({
      score: 5.5, longTermImportance: 80, vitriol: 10, weirdness: 5,
      longTermRationale: 'new law', reasons: ['covered by 3 outlets'],
      breakdown: { longTerm: 5.6, affinity: 0.4, vitriol: -0.25 },
    })
    expect(why.longTermImportance).toBe(80)
    expect(why.vitriol).toBe(10)
    expect(why.affinity).toBe(0.4)
    expect(why.breakdown.longTerm).toBe(5.6)
    expect(why.rationale).toBe('new law')
  })
})

describe('developing stories (D2)', () => {
  const prior = [{ topic: 'harbor plan', title: 'Harbor plan advances in council vote', editionDate: '2026-12-20' }]
  it('matches by topic and by headline', () => {
    expect(matchPriorCoverage({ topic: 'Harbor Plan', title: 'Something else entirely now' }, prior)?.editionDate).toBe('2026-12-20')
    expect(matchPriorCoverage({ topic: null, title: 'Harbor plan advances after council vote' }, prior)).not.toBeNull()
    expect(matchPriorCoverage({ topic: 'gardens', title: 'Tomatoes ripen early this year' }, prior)).toBeNull()
  })
  it('low novelty update sinks in ranking', () => {
    const now = new Date('2026-12-21T06:00:00Z')
    const base = {
      id: 'u1', item: item(), alsoCovered: [], clusterSize: 1, section: 'Local',
      mustRead: false, handled: false, memberIds: ['u1'], longTermImportance: 50,
    }
    const fresh = scoreStory({ ...base }, { now })
    const stale = scoreStory({ ...base, updateOfDate: '2026-12-20', novelty: 5 }, { now })
    const developed = scoreStory({ ...base, updateOfDate: '2026-12-20', novelty: 95 }, { now })
    expect(stale.score).toBeLessThan(fresh.score)
    expect(developed.score).toBe(fresh.score)
    expect(stale.reasons.join(' ')).toContain('little new')
    expect(fallbackNovelty('Harbor plan advances', 'Harbor plan advances')).toBe(0)
  })
})

describe('source health (D4)', () => {
  it('last success, contributed, share of paper', () => {
    const health = sourceHealth(
      [
        { id: 'a', lastFetchedAt: '2026-12-21T05:00:00Z', lastError: null },
        { id: 'b', lastIntakeAt: '2026-12-20T05:00:00Z' },
        { id: 'c', lastFetchedAt: '2026-12-19T05:00:00Z', lastError: 'HTTP 500' },
      ],
      [
        { feedId: 'a', placement: 'front-lead' },
        { feedId: 'a', placement: 'section:World' },
        { feedId: 'a', placement: 'also' },
        { feedId: 'a', placement: 'clustered' },
        { feedId: 'b', placement: 'section:Essays' },
      ]
    )
    expect(health.a.contributed).toBe(3)
    expect(health.a.inPaper).toBe(2)
    expect(health.a.paperShare).toBeCloseTo(2 / 3)
    expect(health.b.lastSuccessAt).toBe('2026-12-20T05:00:00.000Z')
    expect(health.c.lastSuccessAt).toBeNull()
  })
})

describe('Sunday long read (D5)', () => {
  const cand = (over = {}) => ({
    id: 'e1', section: 'Essays', longTermImportance: 85, wordCount: 2400,
    editionDate: '2026-12-24', handled: false, placement: 'section:Essays', ...over,
  })
  it('2026-12-27 is a Sunday; pick is prior-week essay, highest importance', () => {
    expect(isSunday('2026-12-27')).toBe(true)
    expect(isSunday('2026-12-21')).toBe(false)
    const pick = selectSundayLongRead(
      [cand(), cand({ id: 'e2', longTermImportance: 95 }), cand({ id: 'e3', handled: true, longTermImportance: 99 })],
      '2026-12-27'
    )
    expect(pick.id).toBe('e2')
  })
  it('no pick on weekdays or from outside the prior week', () => {
    expect(selectSundayLongRead([cand()], '2026-12-21')).toBeNull()
    expect(selectSundayLongRead([cand({ editionDate: '2026-12-10' })], '2026-12-27')).toBeNull()
    expect(selectSundayLongRead([cand({ section: 'World', wordCount: 300 })], '2026-12-27')).toBeNull()
  })
})

describe('same-story evidence gate', () => {
  it('rejects unrelated stories sharing a word, topic, or outlet', () => {
    // Statue unveiling grouped with a soccer coach story.
    expect(sameStoryEvidence(
      { title: 'Statue honoring fishing-rights activist unveiled in capitol' },
      { title: 'National team could have done better than its new coach' }
    )).toBe(false)
    // One shared generic word is not a group.
    expect(sameStoryEvidence(
      { title: 'Life in the time of fever' },
      { title: 'Winter? Time to think about gardening' }
    )).toBe(false)
    expect(sameStoryEvidence(
      { title: 'The bitter war over a continent political future' },
      { title: 'Sports gambling is destroying America' }
    )).toBe(false)
    // Short generic headline inside a longer unrelated one.
    expect(sameStoryEvidence(
      { title: 'Watch men' },
      { title: 'He could not watch his men die, so he jumped in his truck' }
    )).toBe(false)
    // Same broad topic, different stories.
    expect(sameStoryEvidence(
      { title: 'The future of weight loss' },
      { title: 'Why women lose more muscle during weight loss after 40' }
    )).toBe(false)
  })
  it('accepts the same event in different words', () => {
    expect(sameStoryEvidence(
      { title: 'Governor-elect Alvarez names Brooks to replace her in Senate' },
      { title: 'Governor-elect Alvarez picks Brooks for Senate successor' }
    )).toBe(true)
    expect(sameStoryEvidence(
      { title: 'Federal agent charged in killing of Alex Pretti' },
      { title: 'State files charges against federal agent in Alex Pretti killing' }
    )).toBe(true)
    expect(sameStoryEvidence(
      { title: 'Singer, group leader with enduring falsetto, dies at 92' },
      { title: 'Group front man with mighty falsetto dies at 92' }
    )).toBe(true)
  })
  it('prunes an AI group to its evidence-linked component', () => {
    const clusters = clusterItems([
      item({ id: 'a', feedId: 'f1', title: 'Statue honoring fishing-rights activist unveiled in capitol', canonicalUrl: 'https://a.example/1' }),
      item({ id: 'b', feedId: 'f2', title: 'National team could have done better than its new coach', canonicalUrl: 'https://b.example/2' }),
      item({ id: 'c', feedId: 'f3', title: 'National team could have done better than its new coach', canonicalUrl: 'https://c.example/3' }),
    ])
    const merged = applyAiGroups(clusters, [
      { ids: ['a', 'b', 'c'], topic: 'mixed', disagreement: 'Mixed focus on appointments versus policy.' },
    ])
    // Coach pair stays grouped; statue stands alone, no disagreement.
    expect(merged).toHaveLength(2)
    const statue = merged.find((x) => x.item.id === 'a')
    expect(statue.alsoCovered).toEqual([])
    expect(statue.disagreement ?? null).toBeNull()
    const coach = merged.find((x) => x.item.id !== 'a')
    expect(coach.memberIds.sort()).toEqual(['b', 'c'])
  })
  it('companion pieces: same outlet, same subject groups; unrelated does not', () => {
    const a = { title: 'The Conscious Pariah', outlet: 'Quarterly', summary: 'Hannah Arendt on exile, friendship, and the homeland of thought.' }
    const b = { title: "The Knife's Edge", outlet: 'Quarterly', summary: 'By 1945 Hannah Arendt believed the movement had lost its way; exile from friendship threatened anew.' }
    expect(companionEvidence(a, b)).toBe(true)
    expect(companionEvidence(a, { ...b, outlet: 'Other' })).toBe(false)
    expect(companionEvidence(a, { title: 'Statue unveiled in capitol', outlet: 'Quarterly', summary: 'A fishing-rights activist honored.' })).toBe(false)
  })
  it('a wholly unlinked AI group merges nothing', () => {
    const clusters = clusterItems([
      item({ id: 'a', feedId: 'f1', title: 'Statue honoring fishing-rights activist unveiled in capitol', canonicalUrl: 'https://a.example/1' }),
      item({ id: 'b', feedId: 'f2', title: 'National team could have done better than its new coach', canonicalUrl: 'https://b.example/2' }),
    ])
    const merged = applyAiGroups(clusters, [
      { ids: ['a', 'b'], topic: 'mixed', disagreement: 'Nonsense line.' },
    ])
    expect(merged).toHaveLength(2)
    expect(merged.every((x) => !x.disagreement)).toBe(true)
  })
})

describe('disagreement, thin day, follow, corrections, weird (E)', () => {
  it('fallback disagreement only when headlines diverge', () => {
    const line = fallbackDisagreement([
      { title: 'Senator Alvarez and Governor Brooks announce harbor ferry rescue package for coastal towns', outlet: 'A', feedTitle: 'A' },
      { title: 'Alvarez Brooks ferry plan draws fire from taxpayers over rising winter cost', outlet: 'B', feedTitle: 'B' },
    ])
    expect(line).toContain('Framed differently')
    expect(fallbackDisagreement([
      { title: 'Harbor plan approved by council', outlet: 'A', feedTitle: 'A' },
      { title: 'Council approves harbor plan', outlet: 'B', feedTitle: 'B' },
    ])).toBeNull()
  })
  it('AI group disagreement validates through', () => {
    const groups = validateAiGroups(
      [{ ids: ['a', 'b'], topic: 'harbor', disagreement: 'A cheers, B counts cost' }],
      new Set(['a', 'b'])
    )
    expect(groups[0].disagreement).toContain('counts cost')
  })
  it('section cap defaults to twelve (3x4), a cap not a quota; Weird six', () => {
    expect(DEFAULT_PER_SECTION_CAP).toBe(12)
    expect(DEFAULT_WEIRD_CAP).toBe(6)
    const story = (id, score) => ({
      id, item: item({ id, feedId: id }), alsoCovered: [], clusterSize: 1,
      section: 'World', mustRead: false, handled: false, memberIds: [id],
      score, breakdown: {}, reasons: [],
    })
    const many = layoutEdition(Array.from({length:15},(_,i)=>story('s'+i,100-i)))
    expect(many.alsoInFeeds).toHaveLength(3)
    const thin = layoutEdition([story('a',3), story('b',2)])
    const placed = [thin.frontLead, ...thin.frontSecondary, ...thin.frontBriefs].filter(Boolean).length
      + thin.sections.reduce((n,sec)=>n+1+sec.stories.length,0)
    expect(placed).toBe(2)
    expect(thin.alsoInFeeds).toHaveLength(0)
  })
  it('thin day flagged; also-in-feeds still holds the remainder', () => {
    const story = (id, score) => ({
      id, item: item({ id, feedId: id }), alsoCovered: [], clusterSize: 1,
      section: 'World', mustRead: false, handled: false, memberIds: [id],
      score, breakdown: {}, reasons: [],
    })
    const layout = layoutEdition([story('a', 3), story('b', 2)], { perSectionCap: 1 })
    expect(layout.thinDay).toBe(true)
    expect(layout.alsoInFeeds.map((x) => x.id)).toEqual(['b'])
  })
  it('followed topic: capped labeled jump, auto-expires', () => {
    const now = new Date('2026-12-21T06:00:00Z')
    const pins = [{ topic: 'harbor plan', expiresAt: followExpiry(now, 7) }]
    expect(activeFollowedTopics(pins, now)).toHaveLength(1)
    expect(activeFollowedTopics(pins, new Date('2026-12-29T06:00:00Z'))).toHaveLength(0)
    const base = {
      id: 'f1', item: item({ title: 'Harbor plan reaches final vote' }),
      alsoCovered: [], clusterSize: 1, section: 'Local', topic: 'harbor plan',
      mustRead: false, handled: false, memberIds: ['f1'], longTermImportance: 50,
    }
    const plain = scoreStory({ ...base }, { now })
    const followed = scoreStory({ ...base }, { now, followedTopics: pins })
    expect(followed.breakdown.follow).toBe(1.2)
    expect(followed.score - plain.score).toBeCloseTo(1.2)
    expect(followed.followedTopic).toBe('harbor plan')
    expect(followed.reasons.join(' ')).toContain('following: harbor plan')
  })
  it('corrections: detected, matched to handled story, resurface once in still', () => {
    expect(isCorrectionText('Correction: harbor vote count')).toBe(true)
    expect(isCorrectionText('Harbor vote count final')).toBe(false)
    expect(matchCorrectionTarget(
      { title: 'Correction: Harbor plan approved by council' },
      [{ id: 'old1', title: 'Harbor plan approved by council' }]
    )).toBe('old1')
    const story = {
      id: 'c1', item: item({ id: 'c1' }), alsoCovered: [], clusterSize: 1,
      section: 'Local', mustRead: false, handled: false, correction: true,
      memberIds: ['c1'], score: 1, breakdown: {}, reasons: [],
    }
    expect(selectStillToRead([story]).map((x) => x.id)).toEqual(['c1'])
    expect(selectStillToRead([{ ...story, handled: true }])).toEqual([])
  })
  it('weird: top by weirdness regardless of section cap, last, deduped vs front', () => {
    const story = (id, section, score, weirdness) => ({
      id, item: item({ id, feedId: id }), alsoCovered: [], clusterSize: 1,
      section, mustRead: false, handled: false, memberIds: [id],
      score, weirdness, breakdown: { affinity: 0 }, reasons: [],
    })
    const stories = [
      story('lead', 'Politics', 100, 90),
      story('w1', 'World', 10, 95),
      story('w2', 'Local', 9, 80),
      story('w3', 'Business', 8, 70),
      story('plain', 'World', 50, 5),
    ]
    const layout = layoutEdition(stories, { weirdCap: 2 })
    const weird = layout.sections.at(-1)
    expect(weird.section).toBe('Weird')
    expect([weird.lead.id, ...weird.stories.map((x) => x.id)]).toEqual(['w1', 'w2'])
    // Lead keeps the front page despite its weirdness; w3 (past
    // cap, normal section) stays in the normal paper.
    expect(layout.frontLead.id).toBe('lead')
    const all = [
      layout.frontLead.id,
      ...layout.frontSecondary.map((x) => x.id),
      ...layout.frontBriefs.map((x) => x.id),
      ...layout.sections.flatMap((sec) => [sec.lead.id, ...sec.stories.map((x) => x.id)]),
      ...layout.alsoInFeeds.map((x) => x.id),
    ]
    expect(new Set(all).size).toBe(all.length)
    expect(all).toContain('w3')
  })
  it('weirdness fallback is distinct from importance', () => {
    expect(fallbackWeirdness({ title: 'Escaped goat in wedding dress stops traffic', summary: 'bizarre' })).toBeGreaterThanOrEqual(50)
    expect(fallbackWeirdness({ title: 'Senate passes budget bill', summary: 'policy' })).toBe(0)
  })
})

describe('CLI regenerate args (G)', () => {
  it('parses regenerate with and without date', () => {
    expect(parseEditionCliArgs(['regenerate'])).toEqual({ command: 'regenerate', date: null })
    expect(parseEditionCliArgs(['regenerate', '--date', '2026-12-21']).date).toBe('2026-12-21')
    expect(parseEditionCliArgs(['regenerate', '--date=2026-12-21']).date).toBe('2026-12-21')
    expect(() => parseEditionCliArgs(['fetch'])).toThrow()
    expect(() => parseEditionCliArgs(['regenerate', '--date', 'Dec 21'])).toThrow()
  })
})


describe('AI candidate cap', () => {
  const cluster = (id, over = {}) => {
    const it0 = item({ id, title: `Story ${id} about harbors`, ...over.item })
    return {
      item: it0,
      alsoCovered: [],
      mustRead: Boolean(over.mustRead),
      memberIds: [id],
      members: [it0],
    }
  }
  it('passes small pools through untouched', () => {
    const cs = [cluster('a'), cluster('b')]
    expect(selectAiCandidates(cs)).toBe(cs)
  })
  it('caps the pool, keeps must-read and per-section best', () => {
    const cs = Array.from({ length: 400 }, (_, i) =>
      cluster(`c${i}`, { item: { wordCount: 100 + i, sourceWeight: i === 399 ? 3 : 1 } })
    )
    cs.push(cluster('must', { mustRead: true, item: { wordCount: 10 } }))
    const out = selectAiCandidates(cs, {}, { cap: 50, perSection: 10 })
    expect(out.length).toBeLessThanOrEqual(50)
    expect(out.some((c) => c.item.id === 'must')).toBe(true)
    // longest (highest fallback score) survives the cap
    expect(out.some((c) => c.item.id === 'c399')).toBe(true)
  })
})

describe('publication names', () => {
  it('proper names for known hosts, channel junk ignored', () => {
    expect(outletForUrl('https://www.wsj.com/tech/x', 'Technology - WSJ.com'))
      .toBe('The Wall Street Journal')
    expect(outletForUrl('https://www.washingtonpost.com/politics/x', 'Politics'))
      .toBe('The Washington Post')
    expect(outletForUrl('https://captimes.com/news/x', 'captimes.com - RSS Results of type article'))
      .toBe('The Cap Times')
    expect(outletForUrl('https://www.wpr.org/news/x', 'WPR'))
      .toBe('Wisconsin Public Radio')
    expect(outletForUrl('https://www.smithsonianmag.com/history/x', 'History | smithsonianmag.com'))
      .toBe('Smithsonian Magazine')
    expect(outletForUrl('https://www.barrons.com/articles/x', 'RSSOpinion'))
      .toBe("Barron's")
  })
  it('normalizes supplied feed/source names', () => {
    expect(normalizePublicationName('WSJ Technology')).toBe('The Wall Street Journal')
    expect(normalizePublicationName('Washington Post Arts')).toBe('The Washington Post')
    expect(normalizePublicationName('WPR')).toBe('Wisconsin Public Radio')
    expect(normalizePublicationName('Cap Times')).toBe('The Cap Times')
    expect(normalizePublicationName('Smithsonian History')).toBe('Smithsonian Magazine')
    expect(normalizePublicationName('Works in Progress RSS Feed')).toBeNull()
    expect(normalizePublicationName('Politics')).toBeNull()
    expect(normalizePublicationName('Isthmus: Madison news & culture since 1976')).toBe('Isthmus')
    expect(normalizePublicationName('Rest of World - Latest')).toBe('Rest of World')
  })
})

describe('headline and byline cleanup', () => {
  it('strips section/opinion/live prefixes and outlet suffixes', () => {
    expect(cleanHeadline('Opinion | The Case for Slowness')).toBe('The Case for Slowness')
    expect(cleanHeadline('Live updates: Storm makes landfall')).toBe('Storm makes landfall')
    expect(cleanHeadline('Markets rally - WSJ')).toBe('Markets rally')
    expect(cleanHeadline('A headline | The Washington Post')).toBe('A headline')
    expect(cleanHeadline('Opinion: A view - Reason', 'Reason')).toBe('A view')
    expect(cleanHeadline('Live: The Musical Returns')).toBe('The Musical Returns')
    expect(cleanHeadline('Frankie Valli, Voice of a Generation, Dies')).toBe(
      'Frankie Valli, Voice of a Generation, Dies'
    )
  })
  it('normalizes bylines and drops placeholders', () => {
    expect(cleanAuthorName('BY HILLEL ITALIE - AP National Writer')).toBe('Hillel Italie')
    expect(cleanAuthorName('Jane Doe, Staff Writer')).toBe('Jane Doe')
    expect(cleanAuthorName('None noted.')).toBeNull()
    expect(cleanAuthorName('Unknown')).toBeNull()
    expect(cleanAuthorName('')).toBeNull()
    expect(cleanAuthorName('bell hooks')).toBe('bell hooks')
    expect(cleanDek('None noted.')).toBe('')
    expect(cleanDek('A real dek.')).toBe('A real dek.')
  })
})

describe('interestingness and translation', () => {
  const now = new Date('2026-12-21T06:00:00Z')
  const base = (over = {}) => ({
    id: 's1',
    item: item(),
    alsoCovered: [],
    clusterSize: 1,
    section: 'World',
    mustRead: false,
    handled: false,
    memberIds: ['s1'],
    ...over,
  })
  it('culture ranks by interestingness, not long-term importance', () => {
    const dullImportant = scoreStory(
      base({ section: 'Essays', longTermImportance: 95, interestingness: 10 }),
      { now }
    )
    const delightfulMinor = scoreStory(
      base({ section: 'Essays', longTermImportance: 10, interestingness: 90 }),
      { now }
    )
    expect(delightfulMinor.score).toBeGreaterThan(dullImportant.score)
    expect(delightfulMinor.breakdown.interesting).toBeGreaterThan(0)
    expect(delightfulMinor.breakdown.longTerm).toBeUndefined()
    expect(delightfulMinor.reasons.join(' ')).toContain('interestingness 90/100')
    // News sections still rank by importance.
    const news = scoreStory(
      base({ section: 'World', longTermImportance: 90, interestingness: 10 }),
      { now }
    )
    expect(news.breakdown.longTerm).toBeGreaterThan(0)
    expect(news.breakdown.interesting).toBeUndefined()
  })
  it('AI assessment carries interestingness, clamped', () => {
    const out = validateAiAssessments(
      [{ id: 'a', section: 'Essays', interestingness: 140 }],
      new Set(['a'])
    )
    expect(out.get('a').interestingness).toBe(100)
  })
  it('only displayed, toggle-on, uncached stories are translated', async () => {
    const { selectForTranslation, validateTranslations } = await import(
      '../src/resources/edition/edition.pure.js'
    )
    const displayed = [
      { id: 'a', item: item({ id: 'a', translate: true, language: 'German' }) },
      { id: 'b', item: item({ id: 'b', translate: false, language: 'French' }) },
      {
        id: 'c',
        item: item({ id: 'c', translate: true, language: 'Greek' }),
        translatedTitle: 'Cached',
      },
    ]
    const picked = selectForTranslation(displayed)
    expect(picked.map((p) => p.id)).toEqual(['a'])
    expect(picked[0].language).toBe('German')
    const valid = validateTranslations(
      {
        translations: [
          { id: 'a', title: 'English headline', dek: 'English dek' },
          { id: 'zzz', title: 'Hallucinated', dek: '' },
          { id: 'a', title: 'Duplicate', dek: '' },
        ],
      },
      new Set(['a'])
    )
    expect(valid.size).toBe(1)
    expect(valid.get('a').title).toBe('English headline')
  })
  it('foreign outlets get proper publication names', () => {
    expect(outletForUrl('https://www.lemonde.fr/culture/x', 'Culture : Le Monde'))
      .toBe('Le Monde')
    expect(outletForUrl('https://www.faz.net/aktuell/x', 'Aktuell - FAZ.NET'))
      .toBe('Frankfurter Allgemeine Zeitung')
    expect(outletForUrl('https://www.kathimerini.gr/culture/x', 'ΡΟΗ'))
      .toBe('Kathimerini')
    expect(outletForUrl('https://feeds.elpais.com/x', 'Cultura en EL PAÍS'))
      .toBe('El País')
    expect(outletForUrl('https://www.repubblica.it/cultura/x', 'Repubblica.it'))
      .toBe('la Repubblica')
    expect(outletForUrl('https://www.eluniversal.com.mx/cultura/x', ''))
      .toBe('El Universal')
  })
})

describe('per-feed scoring', () => {
  const dates = ['2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-07','2026-12-08']
  it('counts, rates, last dates', () => {
    const stats = feedStats(['a','b'], [
      { feedId:'a', editionDate:'2026-12-07', placement:'section:World', readAt:'2026-12-07T12:00:00Z', readLaterAt:'2026-12-07T13:00:00Z', feedback:1, emailedAt:'2026-12-07T14:00:00Z', looseEndsAt:'2026-12-07T15:00:00Z' },
      { feedId:'a', editionDate:'2026-12-08', placement:'also', dismissedAt:'2026-12-08T12:00:00Z', feedback:-1 },
      { feedId:'a', editionDate:'2026-12-08', placement:'clustered' },
      { feedId:'b', editionDate:'2026-12-08', placement:'also' },
    ], dates)
    expect(stats.a.fetched).toBe(3)
    expect(stats.a.placed).toBe(1)
    expect(stats.a.alsoInFeeds).toBe(1)
    expect(stats.a.placementRate).toBe(0.5)
    expect(stats.a.saveRate).toBe(1)
    expect(stats.a.saved).toBe(1)
    expect(stats.a.thumbsUp).toBe(1)
    expect(stats.a.thumbsDown).toBe(1)
    expect(stats.a.looseEnds).toBe(1)
    expect(stats.a.lastPlacedDate).toBe('2026-12-07')
    expect(stats.a.lastSavedDate).toBe('2026-12-07')
    expect(stats.a.editionsSincePlaced).toBe(1)
    expect(stats.a.trimCandidate).toBe(false)
    expect(stats.b.placementRate).toBe(0)
    expect(stats.b.saveRate).toBeNull()
  })
  it('trim candidates suggest only: never placed / never saved', () => {
    const items = dates.map((d) => ({ feedId:'never', editionDate:d, placement:'also' }))
    for (let i=0;i<5;i++) items.push({ feedId:'unsaved', editionDate:dates[i], placement:'section:Essays' })
    const stats = feedStats(['never','unsaved','new'], items, dates)
    expect(stats.never.trimCandidate).toBe(true)
    expect(stats.never.trimReasons.join(' ')).toContain('never placed')
    expect(stats.unsaved.trimCandidate).toBe(true)
    expect(stats.unsaved.trimReasons.join(' ')).toContain('never saved')
    expect(stats.new.fetched).toBe(0)
    expect(stats.new.trimCandidate).toBe(false)
  })
})

describe('section guard: politics is not Technology', () => {
  const itm = (title, summary='') => ({ title, summary })
  it('Minnesota charges federal agent -> Politics, even if AI says Technology', () => {
    expect(sectionForStory('Technology', itm('Minnesota files charges against a federal agent in killing'))).toBe('Politics')
    expect(assignSection(itm('Minnesota files charges against a federal agent in killing'))).toBe('Politics')
  })
  it('substring traps do not file Technology', () => {
    expect(assignSection(itm('Judge admonishes prosecutors over grand jury refusal'))).toBe('Politics')
    expect(sectionForStory('Technology', itm('Supporting trans rights is now a red flag for a U.S. visa'))).toBe('Politics')
    expect(sectionForStory('Technology', itm("Trump's war on Iran has been a fiasco"))).toBe('World')
  })
  it('real tech stays Technology', () => {
    expect(sectionForStory('Technology', itm('OpenAI shuts down experimental model after agents wrote poetry'))).toBe('Technology')
    expect(assignSection(itm('Nvidia chip supply eases as data center demand cools'))).toBe('Technology')
  })
  it('headline subject beats summary context', () => {
    expect(sectionForStory('Technology', itm('South Korea Raises Growth, Inflation Forecasts for 2027', 'strong semiconductor exports and artificial intelligence investment'))).toBe('Business')
    expect(sectionForStory('Technology', itm("Congress moves to curb Trump's power on China chip exports"))).toBe('Politics')
    expect(sectionForStory('World', itm('Best Car Insurance Companies of 2026', 'auto insurance value'))).toBe('Business')
    expect(sectionForStory('World', itm('Frankie Valli, singer with enduring falsetto, dies at 92'))).toBe('Arts and Culture')
  })
  it('no-signal longform is Essays, not World', () => {
    expect(assignSection({ title: 'Tracing Shadows', summary: 'a short dek', wordCount: 2400 })).toBe('Essays')
    expect(assignSection({ title: 'Tracing Shadows', summary: 'a short dek', wordCount: 200 })).toBe('World')
  })
  it('slow feeds get a capped bonus, wires ~none', () => {
    expect(feedFrequencyBonus(0.1)).toBeGreaterThan(0.5)
    expect(feedFrequencyBonus(1)).toBeCloseTo(0.3)
    expect(feedFrequencyBonus(20)).toBeLessThan(0.03)
    expect(feedFrequencyBonus(null)).toBe(0)
    expect(feedFrequencyBonus(0)).toBeLessThanOrEqual(0.6)
  })
  it('strong contrary signal beats empty AI section', () => {
    expect(sectionForStory('Arts and Culture', itm('Trump administration wants to pay parents to stay home', 'childcare subsidies policy'))).toBe('Politics')
  })
})
