// Pure tests for edition: no setup.js, no Mongo, no network.
// Run alone: npx vitest run test/edition.test.js
import { describe, expect, it } from 'vitest'
import {
  ageLabel,
  applyAiGroups,
  assignSection,
  buildOpml,
  canonicalUrl,
  clusterItems,
  computeAffinityFromEvents,
  decayFactor,
  dedupeItems,
  dekFrom,
  editionDateKey,
  editionProgress,
  fallbackLongTermImportance,
  federalHolidayOn,
  federalHolidays,
  fallbackVitriol,
  feedbackTargets,
  isHandled,
  isPublishDay,
  layoutEdition,
  mergeAiAssessments,
  nextPublishDay,
  parseFeedXml,
  parseOpml,
  resolvePublishSchedule,
  scoreStory,
  selectStillToRead,
  titleSimilarity,
  validateAiAssessments,
  validateAiGroups,
  SECTIONS,
} from '../src/resources/edition/edition.pure.js'
import { storyMailto } from '../../site/editionMailto.js'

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
  it('parses folders', () => {
    const feeds = parseOpml(opml)
    expect(feeds).toHaveLength(2)
    expect(feeds[0].folder).toBe('Technology')
    expect(feeds[1].folder).toBeNull()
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
  })
  it('title similarity is symmetric-ish and bounded', () => {
    expect(titleSimilarity('harbor ferries winter', 'winter harbor')).toBeGreaterThan(0.5)
    expect(titleSimilarity('harbor ferries', 'orchard apples')).toBe(0)
  })
})

describe('assignSection', () => {
  it('feed folder prior wins, aliases included', () => {
    expect(assignSection(item({ folder: 'science' }))).toBe('Science')
    expect(assignSection(item({ folder: 'pol' }))).toBe('Politics')
    expect(assignSection(item({ folder: 'tech' }))).toBe('Technology')
  })
  it('learned lean next', () => {
    expect(
      assignSection(item({ feedId: 'f9' }), { 'feed:f9': 'Sports' })
    ).toBe('Sports')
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
  it('keeps top 10 per section by default, demotes remainder, no story twice', () => {
    // 25 World + 25 Science: 10 kept from each, 30 also-in-feeds.
    const stories = Array.from({ length: 50 }, (_, i) =>
      story('s' + i, i % 2 ? 'World' : 'Science', 50 - i)
    )
    const layout = layoutEdition(stories, {
      sectionOrder: ['World', 'Science'],
    })
    expect(layout.total).toBe(20)
    expect(layout.alsoInFeeds).toHaveLength(30)
    const placed = [
      layout.frontLead,
      ...layout.frontSecondary,
      ...layout.frontBriefs,
      ...layout.sections.flatMap((s) => [s.lead, ...s.stories]),
    ].filter(Boolean)
    expect(new Set(placed.map((s) => s.id)).size).toBe(placed.length)
    expect(placed.length).toBe(20)
    // Front page comes from the section winners only.
    const alsoIds = new Set(layout.alsoInFeeds.map((s) => s.id))
    expect(placed.some((s) => alsoIds.has(s.id))).toBe(false)
    // Kept stories are each section's top scorers.
    expect(layout.alsoInFeeds.every((s) => s.score < 31)).toBe(true)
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
      [story('a', 'World', 10), story('b', 'Science', 9)],
      { sectionOrder: ['World', 'Science'], yesterdayLeadSection: 'World' }
    )
    expect(layout.frontLead.id).toBe('b')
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
  it('editionDateKey is local YYYY-MM-DD', () => {
    expect(editionDateKey(new Date(2026, 11, 21))).toBe('2026-12-21')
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
    expect(layout.total).toBe(10) // top 10 World; debt does not eat a slot
    expect(layout.alsoInFeeds).toHaveLength(40)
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
      { ids: ['a', 'b'], topic: 'harbor strike' },
      { ids: ['e', 'f'], topic: null },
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
    expect(out.get('a').section).toBe('Sports')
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
      item({ id: 'b', feedId: 'f2', wordCount: 900, mustRead: true, title: 'Ferry workers walk out', canonicalUrl: 'https://other.example/ferry' }),
      item({ id: 'c', feedId: 'f3', title: 'Orchard harvest report', canonicalUrl: 'https://third.example/orchard' }),
    ])
    const merged = applyAiGroups(clusters, [{ ids: ['a', 'b'], topic: 'harbor strike' }])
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
      section: 'Sports',
    })
    const title = fallbackLongTermImportance({
      item: item({ title: 'Championship record falls in final', wordCount: 400 }),
      clusterSize: 1,
      section: 'Sports',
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
    expect(order.indexOf('Politics')).toBeLessThan(order.indexOf('Sports'))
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
