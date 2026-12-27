import { Types } from 'mongoose'
import {
  Edition,
  EditionFeed,
  EditionItem,
  EditionSettings,
  type EditionFeedDoc,
  type EditionItemDoc,
} from './edition.model.js'
import {
  activeFollowedTopics,
  applyAiGroups,
  assignSection,
  calibratedVitriol,
  sectionForStory,
  canonicalUrl,
  clusterItems,
  computeAffinityFromEvents,
  dedupeItems,
  editionDateKey,
  editionGenerationInstant,
  editionTimeKey,
  fallbackDisagreement,
  fallbackNovelty,
  feedbackTargets,
  intakeFeedKey,
  isCorrectionText,
  isHandled,
  isIntakeFeed,
  isPublishDay,
  isSunday,
  itemWindowVerdict,
  layoutEdition,
  matchCorrectionTarget,
  matchPriorCoverage,
  mergeAiAssessments,
  migrateSection,
  mustReadCarryoverEligible,
  storyMustRead,
  implicitAffinityDelta,
  normalizeSectionOrder,
  parseFeedXml,
  parseGeocode,
  parseOpenMeteoDaily,
  previousStandardEdition,
  recentFeedbackComments,
  resolveEditionWindow,
  resolvePublishSchedule,
  resolveTimeZone,
  saveArticleBodyForItem,
  scoreStory,
  selectAiCandidates,
  selectForTranslation,
  selectSundayLongRead,
  validLatLon,
  DEFAULT_PER_FEED_CAP,
  DEFAULT_PER_SECTION_CAP,
  DEFAULT_SECTION_ORDER,
  DEFAULT_WEIRD_CAP,
  WEIRD_THRESHOLD,
  type EditionWeather,
  type IntakeItem,
  type PriorCoverage,
  type Affinity,
  type AffinityEvent,
  type AiAssessment,
  type EditionWindow,
  type Story,
  type StoryItem,
} from './edition.pure.js'
import { analyzeClusters, translateStories } from './edition.ai.js'
import {
  assertPublicUrl,
  countWords,
  fetchArticle,
  markdownToPlainText,
  plainBodyToMarkdown,
} from '../../utils/articleFetch.js'
import {
  normalizePublicationName,
  outletForUrl,
} from '../../utils/outlet.js'
import Article from '../article/article.model.js'
import Work from '../work/work.model.js'
import Pile from '../pile/pile.model.js'
import Note from '../note/note.model.js'
import {
  httpError,
  saveArticle,
  READ_LATER_PILE,
} from '../article/article.controllers.js'
import { deleteEntity } from '../../utils/deleteEntity.js'
import { deriveHighlightTexts } from '../../utils/articleDerived.js'

// Fetch -> frozen edition. One scheduled run per publish day
// (settings.publishDays, default Mon-Fri, skipping US federal
// holidays when settings.skipHolidays; at settings.fetchTime,
// default 05:30 local) plus a manual fetch from settings, which
// works any day. A feed that fails is recorded on the edition
// and never blocks the paper.

/** The zone edition dates are reckoned in: settings.timeZone
 *  (DB), else EDITION_TIME_ZONE (deployment env), else UTC. */
export function editionTimeZone(settings?: {
  timeZone?: unknown
} | null): string {
  return resolveTimeZone(settings, process.env.EDITION_TIME_ZONE)
}

export async function getSettings() {
  const existing = await EditionSettings.findOne({ key: 'edition' })
  if (existing) return existing
  return EditionSettings.create({
    key: 'edition',
    fetchTime: '05:30',
    timeZone: editionTimeZone(),
    publishDays: [1, 2, 3, 4, 5],
    skipHolidays: true,
    perSectionCap: DEFAULT_PER_SECTION_CAP,
    vitriolWeight: 1,
    sectionOrder: DEFAULT_SECTION_ORDER,
    weights: {},
    learnedSections: {},
    // Weather location intentionally empty: set in settings/DB,
    // never hardcoded. Weird defaults; no followed topics.
    weirdCap: DEFAULT_WEIRD_CAP,
    weirdThreshold: WEIRD_THRESHOLD,
    followedTopics: [],
  })
}

const FEED_UA = 'edition/1.0 (personal RSS reader; once per publish day)'

async function fetchFeedXml(
  feed: EditionFeedDoc
): Promise<{ xml: string | null; etag?: string; lastModified?: string }> {
  await assertPublicUrl(feed.xmlUrl)
  const headers: Record<string, string> = {
    'user-agent': FEED_UA,
    accept:
      'application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.5',
  }
  if (feed.etag) headers['if-none-match'] = feed.etag
  if (feed.lastModified) headers['if-modified-since'] = feed.lastModified
  const res = await fetch(feed.xmlUrl, {
    headers,
    signal: AbortSignal.timeout(20_000),
    redirect: 'follow',
  })
  if (res.status === 304) return { xml: null }
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const xml = await res.text()
  if (xml.length > 5 * 1024 * 1024) throw new Error('Feed too large')
  return {
    xml,
    etag: res.headers.get('etag') ?? undefined,
    lastModified: res.headers.get('last-modified') ?? undefined,
  }
}

/** Extract full text for a new item, reusing Read Later extraction.
 *  Failure or a thin extraction keeps the feed summary and marks
 *  the story summary-only rather than pretending. */
async function extractItem(item: {
  url: string
  summary: string
  content: string
}): Promise<{ markdown: string; wordCount: number; summaryOnly: boolean }> {
  // Feed full text is HTML (content:encoded): convert, preserving
  // blockquotes/links, instead of storing it as plain markdown.
  const feedText = plainBodyToMarkdown(item.content || item.summary, item.url)
  const feedWords = countWords(markdownToPlainText(feedText).text)
  // A feed that already carries the full text needs no fetch.
  if (feedWords >= 250) {
    return { markdown: feedText, wordCount: feedWords, summaryOnly: false }
  }
  const extracted = await fetchArticle(item.url)
  if (extracted.status !== 'failed' && extracted.wordCount > feedWords) {
    return {
      markdown: extracted.markdown,
      wordCount: extracted.wordCount,
      summaryOnly: extracted.status === 'partial' && extracted.wordCount < 250,
    }
  }
  return {
    markdown: feedText,
    wordCount: feedWords,
    summaryOnly: feedWords < 250,
  }
}

async function ingestFeed(feed: EditionFeedDoc): Promise<number> {
  const { xml, etag, lastModified } = await fetchFeedXml(feed)
  await EditionFeed.updateOne(
    { _id: feed._id },
    {
      lastFetchedAt: new Date(),
      lastError: undefined,
      ...(etag ? { etag } : {}),
      ...(lastModified ? { lastModified } : {}),
    }
  )
  if (!xml) return 0
  const parsed = parseFeedXml(xml)
  if (parsed.title && feed.title === feed.xmlUrl) {
    await EditionFeed.updateOne({ _id: feed._id }, { title: parsed.title })
  }
  let added = 0
  for (const entry of parsed.items) {
    const canonical = canonicalUrl(entry.url)
    if (!canonical) continue
    const known = await EditionItem.findOne({ canonicalUrl: canonical })
      .select('title markdown readAt dismissedAt readLaterAt editionDate')
      .lean()
    if (known) {
      // Corrections watch: the same URL now carrying a correction
      // of a story already read/saved resurfaces once at the next
      // build (pendingCorrection), with the corrected text stored.
      if (
        isCorrectionText(entry.title, entry.summary) &&
        isHandled(known) &&
        known.title !== entry.title
      ) {
        const { markdown, wordCount, summaryOnly } = await extractItem(entry)
        await EditionItem.updateOne(
          { _id: known._id },
          {
            title: entry.title,
            summary: entry.summary,
            markdown,
            wordCount,
            summaryOnly,
            pendingCorrection: true,
          }
        )
      }
      continue
    }
    const { markdown, wordCount, summaryOnly } = await extractItem(entry)
    try {
      await EditionItem.create({
        feed: feed._id,
        guid: entry.guid,
        title: entry.title,
        url: entry.url,
        canonicalUrl: canonical,
        author: entry.author ?? undefined,
        outlet:
          outletForUrl(entry.url, parsed.title) ??
          normalizePublicationName(feed.title) ??
          feed.title,
        publishedAt: entry.publishedAt ?? undefined,
        summary: entry.summary,
        markdown,
        wordCount,
        summaryOnly,
        sourceKind: 'rss',
        // A fresh correction item matching a handled story is
        // flagged at build (matchCorrectionTarget).
        correction: isCorrectionText(entry.title, entry.summary),
      })
      added++
    } catch (e) {
      // Unique canonicalUrl race with a parallel feed: already have it.
      if ((e as { code?: number }).code !== 11000) throw e
    }
  }
  return added
}

/** Affinity events from past actions, for computeAffinityFromEvents
 *  (90-day half-life decay, squashed -1..1 per feed/author/section/
 *  topic). Explicit thumbs feedback is the strongest signal (±2);
 *  save/email/highlight lift (+1 each, highlights capped).
 *  Dismiss is neutral — thumbs-down is the negative signal. Feedback targets were snapshotted at placement, so
 *  cluster members count half. Applies from the next edition —
 *  today's frozen layout never reorders. */
export async function affinityEvents(): Promise<AffinityEvent[]> {
  const past = await EditionItem.find({
    editionDate: { $exists: true },
    $or: [
      { feedback: { $exists: true } },
      { readLaterAt: { $exists: true } },
      { emailedAt: { $exists: true } },
      { highlightCount: { $gt: 0 } },
    ],
  })
    .select(
      'feed author section topic feedback feedbackAt feedbackTargets readLaterAt emailedAt highlightCount updatedAt'
    )
    .lean()
  const events: AffinityEvent[] = []
  for (const item of past) {
    const targets = item.feedbackTargets?.length
      ? item.feedbackTargets
      : feedbackTargets({
          item: {
            id: String(item._id),
            feedId: String(item.feed),
            author: item.author ?? null,
          } as StoryItem,
          section: item.section ?? 'World',
          topic: item.topic ?? null,
        })
    if (item.feedback) {
      events.push({
        targets,
        value: 2 * item.feedback,
        at: item.feedbackAt ?? item.updatedAt ?? new Date(),
      })
    }
    const delta = implicitAffinityDelta(item)
    if (delta) {
      events.push({
        targets,
        value: delta,
        at:
          item.readLaterAt ??
          item.emailedAt ??
          item.updatedAt ??
          new Date(),
      })
    }
  }
  return events
}

async function computeAffinity(now: Date): Promise<Affinity> {
  return computeAffinityFromEvents(await affinityEvents(), now)
}

function toStoryItem(
  item: EditionItemDoc,
  feed: EditionFeedDoc,
  feedItemsPerDay?: number | null
): StoryItem {
  return {
    id: String(item._id),
    feedId: String(feed._id),
    feedTitle: feed.title,
    sourceWeight: feed.sourceWeight,
    mustRead: storyMustRead(feed.mustRead, item),
    firstEditionDate: item.editionDate ?? null,
    title: item.title,
    url: item.url,
    canonicalUrl: item.canonicalUrl,
    author: item.author ?? null,
    outlet: item.outlet ?? null,
    publishedAt: item.publishedAt ?? null,
    summary: item.summary,
    markdown: item.markdown,
    wordCount: item.wordCount,
    summaryOnly: item.summaryOnly,
    sourceKind: isIntakeFeed(feed) ? 'intake' : 'rss',
    sectionHint: item.sectionHint ?? null,
    translate: Boolean(feed.translate),
    language: feed.language ?? item.language ?? null,
    feedItemsPerDay: feedItemsPerDay ?? null,
  }
}

// --- intake ---------------------------------------------------------
// Candidates from scheduled jobs, exactly like feed items. The
// named source is a pseudo-feed (type 'intake', weight/must-read
// editable in Feeds); its name shows as the outlet. Re-posts are
// idempotent by canonical URL: a fuller text or mustRead upgrade
// lands on the existing item, placement never moves. Items
// posted after an edition is frozen have no editionDate, so they
// wait for the next published edition on their own.

export async function ingestIntake(items: IntakeItem[]) {
  const results: Array<{
    id: string
    canonicalUrl: string
    source: string
    existed: boolean
    pending: boolean
    editionDate: string | null
  }> = []
  for (const entry of items) {
    const key = intakeFeedKey(entry.source)
    let feed = await EditionFeed.findOne({ xmlUrl: key })
    if (!feed) {
      feed = await EditionFeed.create({
        title: normalizePublicationName(entry.source) ?? entry.source,
        type: 'intake',
        xmlUrl: key,
        mustRead: false,
        enabled: true,
      })
    }
    await EditionFeed.updateOne(
      { _id: feed._id },
      { lastIntakeAt: new Date(), lastError: undefined }
    )
    const known = await EditionItem.findOne({
      canonicalUrl: entry.canonicalUrl,
    })
    if (known) {
      const updates: Record<string, unknown> = {}
      // Fuller supplied text wins; stored full text is never
      // downgraded by a thinner re-post.
      if (entry.fullText) {
        const fullText = plainBodyToMarkdown(entry.fullText, entry.url)
        const words = countWords(markdownToPlainText(fullText).text)
        if (words > (known.wordCount ?? 0)) {
          updates.markdown = fullText
          updates.wordCount = words
          updates.summaryOnly = false
        }
      }
      if (entry.mustRead && !known.mustRead) updates.mustRead = true
      if (entry.sectionHint && !known.sectionHint) {
        updates.sectionHint = entry.sectionHint
      }
      if (
        isCorrectionText(entry.title, entry.summary) &&
        isHandled(known) &&
        known.title !== entry.title
      ) {
        updates.title = entry.title
        updates.pendingCorrection = true
      }
      if (Object.keys(updates).length) {
        await EditionItem.updateOne({ _id: known._id }, updates)
      }
      results.push({
        id: String(known._id),
        canonicalUrl: entry.canonicalUrl,
        source: entry.source,
        existed: true,
        pending: !known.editionDate,
        editionDate: known.editionDate ?? null,
      })
      continue
    }
    // Full text stored whenever provided; without it, extract
    // like a feed item (failure keeps the summary, marked so).
    let markdown = entry.fullText ? plainBodyToMarkdown(entry.fullText, entry.url) : ''
    let wordCount = markdown
      ? countWords(markdownToPlainText(markdown).text)
      : 0
    let summaryOnly = false
    if (!markdown) {
      const extracted = await extractItem({
        url: entry.url,
        summary: entry.summary,
        content: entry.summary,
      })
      markdown = extracted.markdown
      wordCount = extracted.wordCount
      summaryOnly = extracted.summaryOnly
    }
    try {
      const created = await EditionItem.create({
        feed: feed._id,
        guid: entry.canonicalUrl,
        title: entry.title,
        url: entry.url,
        canonicalUrl: entry.canonicalUrl,
        author: entry.author ?? undefined,
        // The named intake source is shown as the outlet, in its
        // proper publication form.
        outlet: normalizePublicationName(entry.source) ?? entry.source,
        publishedAt: entry.publishedAt ?? undefined,
        summary: entry.summary,
        markdown,
        wordCount,
        summaryOnly,
        mustRead: Boolean(entry.mustRead || feed.mustRead),
        sectionHint: entry.sectionHint ?? undefined,
        sourceKind: 'intake',
        correction: isCorrectionText(entry.title, entry.summary),
      })
      results.push({
        id: String(created._id),
        canonicalUrl: entry.canonicalUrl,
        source: entry.source,
        existed: false,
        pending: true,
        editionDate: null,
      })
    } catch (e) {
      if ((e as { code?: number }).code !== 11000) throw e
      const raced = await EditionItem.findOne({
        canonicalUrl: entry.canonicalUrl,
      }).lean()
      if (raced) {
        results.push({
          id: String(raced._id),
          canonicalUrl: entry.canonicalUrl,
          source: entry.source,
          existed: true,
          pending: !raced.editionDate,
          editionDate: raced.editionDate ?? null,
        })
      }
    }
  }
  return results
}

// --- weather ----------------------------------------------------------
// Open-Meteo, no key, server-side at publish; frozen on the
// edition. Location from settings only (lat/lon, else a place
// name geocoded). No location or any failure: null, paper
// publishes without weather.

export async function fetchWeather(
  settings: {
    weatherLat?: number | null
    weatherLon?: number | null
    weatherPlace?: string | null
  },
  dateKey: string,
  fetcher: typeof fetch = fetch
): Promise<EditionWeather | null> {
  try {
    let coords = validLatLon(settings.weatherLat, settings.weatherLon)
    let place = settings.weatherPlace?.trim() || null
    if (!coords && place) {
      const geo = await fetcher(
        'https://geocoding-api.open-meteo.com/v1/search?count=1&name=' +
          encodeURIComponent(place),
        { signal: AbortSignal.timeout(10_000) }
      )
      if (!geo.ok) return null
      const found = parseGeocode(await geo.json())
      if (!found) return null
      coords = found
      place = found.name || place
    }
    if (!coords) return null
    const url =
      'https://api.open-meteo.com/v1/forecast' +
      `?latitude=${coords.lat}&longitude=${coords.lon}` +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min' +
      `&temperature_unit=fahrenheit&timezone=auto&start_date=${dateKey}&end_date=${dateKey}`
    const res = await fetcher(url, {
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    return parseOpenMeteoDaily(await res.json(), dateKey, place)
  } catch {
    return null
  }
}

/** Build (or return) the frozen edition for a date from the
 *  unplaced items published in its window: since the previous
 *  standard edition was generated (normally 24 hours; Monday
 *  since Friday morning; likewise across holidays). Placements
 *  are written once; an existing edition is never re-laid-out. */
export async function buildEdition(
  dateKey: string,
  opts: { window?: EditionWindow } = {}
) {
  const existing = await Edition.findOne({ date: dateKey }).lean()
  if (existing) return existing

  const settings = await getSettings()
  const sectionOrder = normalizeSectionOrder(settings.sectionOrder)
  const now = new Date()
  // Window anchor: previous publish-day edition's generation.
  // The Sunday long read has no edition doc and a manual
  // weekend/holiday edition does not anchor, so Monday reaches
  // back to Friday. Regenerate passes the original window.
  let window = opts.window
  if (!window) {
    const earlier = await Edition.find({ date: { $lt: dateKey } })
      .select('date windowEnd')
      .lean()
    const previous = previousStandardEdition(
      earlier,
      dateKey,
      resolvePublishSchedule(settings)
    )
    window = resolveEditionWindow(
      previous
        ? editionGenerationInstant(
            previous,
            settings.fetchTime,
            editionTimeZone(settings)
          )
        : null,
      now
    )
  }
  const pending = await EditionItem.find({
    editionDate: { $exists: false },
  }).lean()
  // Feed publication frequency from history: items published
  // in the last 30 days, per day. Slow feeds get a small
  // ranking bonus so magazines/essays are not buried by wires.
  const freqRows = await EditionItem.aggregate([
    {
      $group: {
        _id: '$feed',
        // Known feed with nothing in 30 days is the slowest
        // kind: rate 0, full bonus. Unknown feed: no entry.
        n: {
          $sum: {
            $cond: [
              {
                $and: [
                  {
                    $gte: [
                      '$publishedAt',
                      new Date(now.getTime() - 30 * 24 * 3_600_000),
                    ],
                  },
                  { $lte: ['$publishedAt', now] },
                ],
              },
              1,
              0,
            ],
          },
        },
      },
    },
  ])
  const feedItemsPerDay = new Map<string, number>(
    freqRows.map((r: { _id: unknown; n: number }) => [
      String(r._id),
      r.n / 30,
    ])
  )
  const feeds = await EditionFeed.find({}).lean()
  const feedById = new Map(feeds.map((f) => [String(f._id), f]))

  // Disabled sources wait: their pending items are not placed
  // until re-enabled (intake included). Items older than the
  // window expire (placement 'outside-window', never placed),
  // must-read included: must-read only enters Still to read
  // when published inside an edition window, so a newly added
  // or newly marked feed's back catalog never floods in.
  // Future-dated items wait.
  const expiredIds: string[] = []
  let futureCount = 0
  const storyItems = pending
    .map((item) => {
      const feed = feedById.get(String(item.feed))
      if (!feed || feed.enabled === false) return null
      const storyItem = toStoryItem(
        item as EditionItemDoc,
        feed as EditionFeedDoc,
        feedItemsPerDay.get(String(item.feed)) ?? null
      )
      const verdict = itemWindowVerdict(
        { ...item, mustRead: storyItem.mustRead },
        window
      )
      if (verdict === 'too-old') {
        if (item.placement !== 'outside-window') {
          expiredIds.push(String(item._id))
        }
        return null
      }
      if (verdict === 'future') {
        futureCount++
        return null
      }
      return storyItem
    })
    .filter((x): x is StoryItem => x !== null)
  if (expiredIds.length) {
    await EditionItem.updateMany(
      { _id: { $in: expiredIds } },
      { placement: 'outside-window' }
    )
  }
  console.log(
    `[edition] window ${window.start.toISOString()} .. ` +
      `${window.end.toISOString()}: ${storyItems.length} in, ` +
      `${expiredIds.length} expired, ${futureCount} future-dated`
  )
  const pendingById = new Map(pending.map((i) => [String(i._id), i]))

  const affinity = await computeAffinity(now)

  // Carryover: unhandled must-read stories from earlier editions
  // that actually entered Still to read in their own edition
  // (placement 'still-to-read'); once in, they carry until
  // handled. Stories placed in a section or also-in-feeds do
  // not resurrect when their feed is later marked must-read —
  // entry is window-gated above, so back catalog stays out.
  const mustReadFeedIds = feeds.filter((f) => f.mustRead).map((f) => f._id)
  const carryoverDocs = await EditionItem.find({
    editionDate: { $exists: true, $lt: dateKey },
    placement: 'still-to-read',
    readAt: { $exists: false },
    dismissedAt: { $exists: false },
    readLaterAt: { $exists: false },
    $or: [
      { feed: { $in: mustReadFeedIds } },
      { sourceKind: 'intake', mustRead: true },
    ],
  }).lean()
  const carryoverStories: Story[] = carryoverDocs
    .filter((item) => mustReadCarryoverEligible(item) && !isHandled(item))
    .flatMap((item) => {
      const feed = feedById.get(String(item.feed))
      if (!feed) return []
      const storyItem = toStoryItem(
        item as EditionItemDoc,
        feed as EditionFeedDoc
      )
      return [
        {
          id: storyItem.id,
          item: { ...storyItem, mustRead: true },
          alsoCovered: (item.alsoCovered ?? []).map((c) => ({
            title: c.title,
            url: c.url,
            outlet: c.outlet ?? null,
            dek: c.dek ?? '',
          })),
          clusterSize: (item.alsoCovered?.length ?? 0) + 1,
          section: migrateSection(item.section) ?? 'World',
          topic: item.topic ?? null,
          longTermImportance: item.longTermImportance,
          longTermRationale: item.longTermRationale ?? null,
          vitriol: item.vitriol,
          interestingness: item.interestingness,
          translatedTitle: item.translatedTitle ?? null,
          translatedDek: item.translatedDek ?? null,
          mustRead: true,
          handled: false,
          memberIds: item.memberIds?.length ? item.memberIds : [storyItem.id],
          score: item.score ?? 0,
          breakdown: item.breakdown ?? {},
          reasons: item.reasons ?? [],
        },
      ]
    })

  // Corrections watch, same-URL form: handled stories whose text
  // was corrected since resurface once in Still to read. The
  // pending flag clears at placement below, so it is once only.
  const pendingCorrections = await EditionItem.find({
    pendingCorrection: true,
    placement: { $ne: 'clustered' },
  }).lean()
  const carryoverIds = new Set(carryoverStories.map((s) => s.id))
  const correctionStories: Story[] = pendingCorrections
    .filter((item) => !carryoverIds.has(String(item._id)))
    .flatMap((item) => {
    const feed = feedById.get(String(item.feed))
    if (!feed) return []
    const storyItem = toStoryItem(
      item as EditionItemDoc,
      feed as EditionFeedDoc
    )
    return [
      {
        id: storyItem.id,
        item: storyItem,
        alsoCovered: (item.alsoCovered ?? []).map((c) => ({
          title: c.title,
          url: c.url,
          outlet: c.outlet ?? null,
          dek: c.dek ?? '',
        })),
        clusterSize: (item.alsoCovered?.length ?? 0) + 1,
        section: migrateSection(item.section) ?? 'World',
        topic: item.topic ?? null,
        longTermImportance: item.longTermImportance,
        longTermRationale: item.longTermRationale ?? null,
        vitriol: item.vitriol,
        weirdness: item.weirdness,
        interestingness: item.interestingness,
        translatedTitle: item.translatedTitle ?? null,
        translatedDek: item.translatedDek ?? null,
        mustRead: Boolean(item.mustRead),
        handled: false,
        correction: true,
        memberIds: item.memberIds?.length ? item.memberIds : [storyItem.id],
        score: item.score ?? 0,
        breakdown: item.breakdown ?? {},
        reasons: ['corrected since you read it', ...(item.reasons ?? [])],
      },
    ]
  })

  // Prior coverage (last 7 days of placed, non-clustered stories)
  // for developing-story matching and AI novelty scoring.
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000)
  const priorDocs = await EditionItem.find({
    editionDate: {
      $exists: true,
      $lt: dateKey,
      $gte: editionDateKey(weekAgo, editionTimeZone(settings)),
    },
    placement: { $ne: 'clustered' },
  })
    .select('title topic editionDate readAt dismissedAt readLaterAt')
    .lean()
  const priorCoverage: PriorCoverage[] = priorDocs.map((d) => ({
    topic: d.topic ?? null,
    title: d.title,
    editionDate: d.editionDate as string,
  }))
  const handledPrior = priorDocs
    .filter((d) => isHandled(d))
    .map((d) => ({ id: String(d._id), title: d.title }))

  // Deterministic dedupe + clustering first, then one AI pass
  // groups similar stories and assesses section / long-term
  // importance / topic. AI unconfigured or failed: deterministic
  // clusters and fallback scores publish the paper, and the
  // edition records grouping: 'basic' for the colophon.
  const deterministic = clusterItems(dedupeItems(storyItems))
  const aiCandidates = selectAiCandidates(
    deterministic,
    settings.learnedSections ?? {}
  )
  console.log(
    `[edition] ${deterministic.length} clusters, AI pool ${aiCandidates.length}`
  )
  // Recent thumb comments ride into the AI prompt as reader
  // preference guidance for importance scoring (capped).
  const commented = await EditionItem.find({
    feedbackComment: { $exists: true, $ne: '' },
  })
    .select('feedback feedbackComment feedbackAt title')
    .lean()
  const preferenceComments = recentFeedbackComments(commented, 20)
  const ai = await analyzeClusters(aiCandidates, undefined, {
    priorCoverage,
    preferenceComments,
  })
  const clusters = applyAiGroups(deterministic, ai.groups)
  const freshStories: Story[] = clusters.map((cluster) => {
    const { item, alsoCovered, mustRead, memberIds, members } = cluster
    // Assessment the merged story carries: the representative's,
    // field by field, filled from members where it lacks one
    // (strongest long-term, most heated vitriol) — see
    // mergeAiAssessments. No assessment at all: fallback scores.
    const assessment = mergeAiAssessments(
      members
        .map((m) => ai.assessments.get(m.id))
        .filter((a): a is AiAssessment => a !== undefined),
      item.id
    )
    const topic = cluster.topic ?? assessment?.topic ?? null
    // Developing story: matched against prior editions' topics/
    // headlines, labeled Update; novelty from AI, else title
    // distance. Fresh correction items matching a handled story
    // resurface in Still to read (once: they are placed today
    // and never carried).
    const prior = matchPriorCoverage({ topic, title: item.title }, priorCoverage)
    const correctionMember = members.find(
      (m) => pendingById.get(m.id)?.correction
    )
    const isCorrection = Boolean(
      correctionMember &&
        matchCorrectionTarget(correctionMember, handledPrior) != null
    )
    return scoreStory(
      {
        id: item.id,
        item: { ...item, firstEditionDate: dateKey },
        alsoCovered,
        clusterSize: members.length,
        section: sectionForStory(assessment?.section, item),
        topic,
        longTermImportance: assessment?.longTermImportance ?? undefined,
        longTermRationale: assessment?.rationale ?? null,
        vitriol: calibratedVitriol(assessment?.vitriol, item),
        weirdness: assessment?.weirdness ?? undefined,
        interestingness: assessment?.interestingness ?? undefined,
        disagreement:
          cluster.disagreement ??
          fallbackDisagreement(
            members.map((m) => ({
              title: m.title,
              outlet: m.outlet,
              feedTitle: m.feedTitle,
            }))
          ),
        updateOfDate: prior?.editionDate ?? null,
        updateTopic: prior?.topic ?? null,
        novelty: prior
          ? (assessment?.novelty ?? fallbackNovelty(item.title, prior.title))
          : undefined,
        correction: isCorrection,
        mustRead,
        handled: false,
        memberIds,
      },
      {
        now,
        weights: {
          ...(settings.weights ?? {}),
          // Dedicated setting wins over the weights-map alias.
          vitriol:
            settings.vitriolWeight ?? settings.weights?.vitriol ?? 1,
        } as never,
        affinity,
        followedTopics: activeFollowedTopics(
          settings.followedTopics,
          now
        ),
      }
    )
  })
  const stories = [...carryoverStories, ...correctionStories, ...freshStories]

  const yesterday = await Edition.findOne({ date: { $lt: dateKey } })
    .sort({ date: -1 })
    .lean()
  const layout = layoutEdition(stories, {
    perSectionCap: settings.perSectionCap ?? DEFAULT_PER_SECTION_CAP,
    perFeedCap: settings.perFeedCap ?? DEFAULT_PER_FEED_CAP,
    sectionOrder,
    yesterdayLeadSection: yesterday?.leadSection ?? null,
    weirdCap: settings.weirdCap ?? DEFAULT_WEIRD_CAP,
    weirdThreshold: settings.weirdThreshold ?? WEIRD_THRESHOLD,
  })
  // Translation, display only and cost-bounded: after ranking
  // and layout, only stories that will be displayed (Still to
  // read, front, sections — never also-in-feeds), only from
  // feeds with the translate toggle on, only title + dek.
  // Cached on the item; reading stays in the original.
  const displayed = [
    ...layout.stillToRead,
    ...(layout.frontLead ? [layout.frontLead] : []),
    ...layout.frontSecondary,
    ...layout.frontBriefs,
    ...layout.sections.flatMap((sec) => [
      ...(sec.lead ? [sec.lead] : []),
      ...sec.stories,
    ]),
  ]
  const translations = await translateStories(
    selectForTranslation(displayed)
  )
  for (const story of displayed) {
    const t = translations.get(story.id)
    if (t) {
      story.translatedTitle = t.title
      story.translatedDek = t.dek
    }
  }

  // Feedback targets snapshot per fresh story, from the placed
  // story (a Weird placement teaches the Weird section), lead
  // full and cluster members half.
  const placedById = new Map<string, Story>()
  for (const s of [
    ...layout.stillToRead,
    ...(layout.frontLead ? [layout.frontLead] : []),
    ...layout.frontSecondary,
    ...layout.frontBriefs,
    ...layout.sections.flatMap((sec) => [
      ...(sec.lead ? [sec.lead] : []),
      ...sec.stories,
    ]),
    ...layout.alsoInFeeds,
  ]) {
    placedById.set(s.id, s)
  }
  const membersByStory = new Map(
    clusters.map((c) => [c.item.id, c.members] as const)
  )
  const targetsByStory = new Map(
    freshStories.map((story) => {
      const placed = placedById.get(story.id) ?? story
      return [
        story.id,
        feedbackTargets({
          item: placed.item,
          members: membersByStory.get(story.id),
          section: placed.section,
          topic: placed.topic ?? null,
        }),
      ] as const
    })
  )

  const placement = new Map<string, string>()
  for (const s of layout.stillToRead) placement.set(s.id, 'still-to-read')
  if (layout.frontLead) placement.set(layout.frontLead.id, 'front-lead')
  for (const s of layout.frontSecondary) placement.set(s.id, 'front-secondary')
  for (const s of layout.frontBriefs) placement.set(s.id, 'front-brief')
  for (const section of layout.sections) {
    if (section.lead) placement.set(section.lead.id, `section-lead:${section.section}`)
    for (const s of section.stories) {
      placement.set(s.id, `section:${section.section}`)
    }
  }
  for (const s of layout.alsoInFeeds) placement.set(s.id, 'also')

  // Fresh stories are placed once. Carryovers keep their original
  // editionDate/placement — the archive stands as published; only
  // the must-read snapshot flag is backfilled if newly inherited.
  for (const story of freshStories) {
    const placed = placedById.get(story.id) ?? story
    await EditionItem.updateOne(
      { _id: story.id },
      {
        editionDate: dateKey,
        mustRead: story.mustRead,
        section: placed.section,
        topic: story.topic ?? undefined,
        longTermImportance: story.longTermImportance,
        longTermRationale: story.longTermRationale ?? undefined,
        vitriol: story.vitriol,
        weirdness: story.weirdness,
        interestingness: story.interestingness,
        language: story.item.language ?? undefined,
        translatedTitle: story.translatedTitle ?? undefined,
        translatedDek: story.translatedDek ?? undefined,
        disagreement: story.disagreement ?? undefined,
        updateOfDate: story.updateOfDate ?? undefined,
        updateTopic: story.updateTopic ?? undefined,
        novelty: story.novelty,
        followedTopic: story.followedTopic ?? undefined,
        correction: Boolean(story.correction),
        memberIds: story.memberIds,
        feedbackTargets: targetsByStory.get(story.id) ?? [],
        score: story.score,
        breakdown: story.breakdown,
        reasons: story.reasons,
        alsoCovered: story.alsoCovered,
        placement: placement.get(story.id) ?? 'also',
      }
    )
    // Dedupe/cluster members are placed too, or they would be
    // pending again next edition and reappear as their own story.
    const memberIds = story.memberIds.filter((id) => id !== story.id)
    if (memberIds.length) {
      await EditionItem.updateMany(
        { _id: { $in: memberIds } },
        {
          editionDate: dateKey,
          // Members never inherit the cluster flag: must-read is
          // derived from each story's own feed at build.
          mustRead: false,
          section: placed.section,
          topic: story.topic ?? undefined,
          vitriol: story.vitriol,
          weirdness: story.weirdness,
          placement: 'clustered',
        }
      )
    }
  }
  for (const story of carryoverStories) {
    await EditionItem.updateOne(
      { _id: story.id },
      {
        mustRead: true,
        ...(story.translatedTitle
          ? {
              translatedTitle: story.translatedTitle,
              translatedDek: story.translatedDek ?? undefined,
              language: story.item.language ?? undefined,
            }
          : {}),
      }
    )
  }
  // Correction resurfaces are once-only: clear the pending flag
  // as they are frozen into this edition's Still to read.
  for (const story of correctionStories) {
    await EditionItem.updateOne(
      { _id: story.id },
      {
        pendingCorrection: false,
        correction: true,
        correctionSurfacedAt: now,
      }
    )
  }

  const weather = await fetchWeather(settings, dateKey)
  const number = (await Edition.countDocuments()) + 1
  return Edition.create({
    // weather/thinDay added after schema freeze; cast below
    ...(weather ? { weather } : {}),
    thinDay: layout.thinDay,
    date: dateKey,
    number,
    fetchedAt: now,
    windowStart: window.start,
    windowEnd: window.end,
    feedCount: feeds.filter((f) => f.enabled).length,
    storyCount: layout.total,
    stillToReadIds: layout.stillToRead.map((s) => s.id),
    failures: [],
    grouping: ai.aiUsed ? 'ai' : 'basic',
    leadSection: layout.frontLead?.section,
  } as never).then((doc) => (doc as { toObject: () => Record<string, unknown> }).toObject())
}

/** Fetch every enabled feed, then publish. Feed failures land on
 *  the edition; they never block the paper.
 *
 *  Ingest takes every feed item not already known (conditional
 *  fetch unchanged); the build then places only items published
 *  in the edition's window — since the previous standard
 *  edition was generated, so Monday covers the weekend and a
 *  post-holiday edition covers the gap. Older items expire
 *  unplaced, must-read included; only must-read stories that
 *  entered Still to read in an earlier window carry over.
 *  Caveat: an item that rolls off its feed before the next
 *  publish day is never seen — feeds are only fetched on
 *  publish days (or manual fetch), so short-retention feeds
 *  can lose skipped-day items. */
export async function runDailyFetch(
  dateKey?: string,
  opts: { window?: EditionWindow } = {}
) {
  if (!dateKey) {
    const settings = await getSettings()
    dateKey = editionDateKey(new Date(), editionTimeZone(settings))
  }
  // Intake pseudo-feeds are never fetched; their items arrive by
  // POST and wait pending like everyone else.
  const feeds = (await EditionFeed.find({ enabled: true })).filter(
    (f) => !isIntakeFeed(f)
  )
  const failures: Array<{ feedTitle: string; xmlUrl: string; error: string }> = []
  for (const feed of feeds) {
    try {
      await ingestFeed(feed)
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      failures.push({ feedTitle: feed.title, xmlUrl: feed.xmlUrl, error })
      await EditionFeed.updateOne(
        { _id: feed._id },
        { lastFetchedAt: new Date(), lastError: error }
      )
    }
  }
  const edition = await buildEdition(dateKey, opts)
  if (failures.length) {
    await Edition.updateOne({ date: dateKey }, { failures })
  }
  return { edition, failures }
}

let scheduleTimer: NodeJS.Timeout | null = null

/** In-server schedule: check once a minute; on a publish day
 *  (weekdays non-holiday by default), fetch when local time
 *  reaches settings.fetchTime and today has no edition yet. Also
 *  catches up after a restart later in the day. Non-publish days
 *  never fetch or publish; the next edition's window reaches
 *  back across them (see runDailyFetch). A missed publish day
 *  (server down) is not backfilled — the next edition's window
 *  anchors on the last standard edition. Manual fetch-now
 *  ignores all of
 *  this and works any day. */
export function scheduleEdition() {
  if (scheduleTimer) return
  const tick = async () => {
    try {
      const settings = await getSettings()
      const now = new Date()
      const tz = editionTimeZone(settings)
      if (editionTimeKey(now, tz) < settings.fetchTime) return
      const today = editionDateKey(now, tz)
      if (!isPublishDay(today, resolvePublishSchedule(settings))) return
      const exists = await Edition.exists({ date: today })
      if (!exists) await runDailyFetch(today)
    } catch (e) {
      console.error('[edition] scheduled fetch failed', e)
    }
  }
  scheduleTimer = setInterval(() => void tick(), 60_000)
  scheduleTimer.unref?.()
  void tick()
}

// --- story actions ---------------------------------------------------
// Handled transitions (clear must-read carryover): mark read,
// dismiss, send to Read Later — see isHandled in edition.pure.
// Highlight and email-opened deliberately do not clear it. Undoing
// a dismiss or Read Later makes the story unhandled again, so it
// carries into the next edition.

export async function getItemOr404(id: unknown) {
  if (!Types.ObjectId.isValid(String(id))) {
    throw httpError(404, 'Story not found')
  }
  const item = await EditionItem.findById(id as string)
  if (!item) throw httpError(404, 'Story not found')
  return item
}

/** Make sure the story exists as a Commonplace Article+Work, using
 *  the same save path as Read Later (dedupe by URL, author/outlet/
 *  year handling). `state: 'none'` leaves the Work out of the queue
 *  piles — highlighting alone should not queue a story. */
export async function ensureArticle(
  item: EditionItemDoc,
  state: 'unread' | 'none'
) {
  // Stored full text (intake-provided or feed-extracted) is
  // passed as supplied text: saveArticle uses it verbatim and
  // never refetches the URL. See saveArticleBodyForItem.
  const { article } = await saveArticle(
    saveArticleBodyForItem(item, state)
  )
  const articleId = String((article as { _id: unknown })._id)
  const workId = String(
    (article as { work: unknown }).work &&
      typeof (article as { work: unknown }).work === 'object'
      ? ((article as { work: { _id: unknown } }).work._id as string)
      : ((article as { work: unknown }).work as string)
  )
  await EditionItem.updateOne(
    { _id: item._id },
    { article: articleId, work: workId }
  )
  return { articleId, workId }
}

/** Read later: queue the Work and verify it actually sits in the
 *  Read Later pile before reporting success. readerPath is the
 *  Read Later reader route for the saved article (the same path
 *  the bookmarklet save returns). */
export async function sendToReadLater(item: EditionItemDoc) {
  const { articleId, workId } = await ensureArticle(item, 'unread')
  const pile = await Pile.findOne({ name: READ_LATER_PILE }).lean()
  const work = await Work.findById(workId).select('piles').lean()
  const queued =
    pile &&
    work?.piles?.some((p) => String(p) === String(pile._id))
  if (!queued) throw httpError(502, 'Read Later save did not land')
  await EditionItem.updateOne(
    { _id: item._id },
    { readLaterAt: new Date() }
  )
  return { articleId, workId, readerPath: `/article/${articleId}` }
}

/** Read: exactly the Read Later save (Work in the DB, queued in
 *  the Read Later pile, edition story handled via readLaterAt),
 *  then the site opens readerPath immediately in the Read Later
 *  reader. Archiving there marks the edition story read — see
 *  the archive hook in article.controllers. readAt is not set
 *  here: the story is queued to read, not yet read. */
export async function readStory(item: EditionItemDoc) {
  const saved = await sendToReadLater(item)
  return { ...saved, inReadLater: true, handled: true }
}

export async function undoReadLater(item: EditionItemDoc) {
  if (item.work) {
    const pile = await Pile.findOne({ name: READ_LATER_PILE }).lean()
    if (pile) {
      await Work.updateOne(
        { _id: item.work },
        { $pull: { piles: pile._id } }
      )
    }
  }
  await EditionItem.updateOne(
    { _id: item._id },
    { $unset: { readLaterAt: 1 } }
  )
  return { undone: true }
}

/** Highlight: a Note on the story's Work, anchored on its Article,
 *  exactly like Read Later highlights. Same text twice returns the
 *  existing highlight; undo deletes the note it created. */
export async function createHighlight(
  item: EditionItemDoc,
  body: {
    text: string
    prefix?: string
    suffix?: string
    take?: string
    ideaIds?: string[]
    pileIds?: string[]
  }
) {
  const { articleId } = await ensureArticle(item, 'none')
  const article = await Article.findById(articleId).lean()
  if (!article) throw httpError(502, 'Article save did not land')
  const existingNotes = await Note.find({
    _id: { $in: article.highlights.map((h) => h.note) },
  })
    .select('text')
    .lean()
  const existing = deriveHighlightTexts(
    article.highlights,
    new Map(existingNotes.map((n) => [String(n._id), n.text]))
  ).find((h) => h.text === body.text)
  if (existing) return { highlight: existing, existed: true, articleId }

  const work = await Work.findById(article.work)
    .select('authors year')
    .lean()
  const note = await Note.create({
    text: body.text,
    work: article.work,
    authors: work?.authors ?? [],
    url: article.canonicalUrl ?? article.url,
    year: work?.year,
    take: body.take?.trim() || undefined,
    ideas: body.ideaIds ?? [],
    piles: body.pileIds ?? [],
  })
  // No text copy on the anchor (#623): the note is canonical.
  const highlight = {
    _id: new Types.ObjectId(),
    note: note._id,
    prefix: body.prefix,
    suffix: body.suffix,
    createdAt: new Date(),
  }
  await Article.updateOne(
    { _id: articleId },
    { $push: { highlights: highlight } }
  )
  await EditionItem.updateOne(
    { _id: item._id },
    { $inc: { highlightCount: 1 } }
  )
  return { highlight: { ...highlight, text: body.text }, existed: false, articleId }
}

export async function deleteHighlight(
  item: EditionItemDoc,
  highlightId: string,
  deleteNote: boolean
) {
  if (!item.article) throw httpError(404, 'Highlight not found')
  const article = await Article.findById(item.article).lean()
  const highlight = article?.highlights.find(
    (h) => String(h._id) === highlightId
  )
  if (!article || !highlight) throw httpError(404, 'Highlight not found')
  let noteDeleted = false
  if (deleteNote) {
    noteDeleted = await deleteEntity('note', String(highlight.note))
  }
  await Article.updateOne(
    { _id: article._id },
    { $pull: { highlights: { _id: highlight._id } } }
  )
  await EditionItem.updateOne(
    { _id: item._id },
    { $inc: { highlightCount: -1 } }
  )
  return { deleted: true, highlightId, note: highlight.note, noteDeleted }
}

// --- regenerate (CLI only; no UI button) ------------------------------
// Rebuild one date's edition from scratch, bypassing the weekday
// gate. Items placed that day are unplaced and re-ranked; what
// was done with them (read/dismissed/read-later, thumbs feedback)
// lives on the items and is preserved, so handled stories stay
// handled and thumbs still shape affinity. There is deliberately
// no regenerate/fetch-now button in the UI; this is reached from
// the server CLI (edition.cli.ts) or the API-only POST /fetch.

export async function regenerateEdition(
  dateKey: string,
  opts: { fetchFeeds?: boolean } = {}
) {
  // Keep the original publish window, so a same-day regenerate
  // neither widens the paper nor moves tomorrow's anchor.
  const original = await Edition.findOne({ date: dateKey })
    .select('windowStart windowEnd')
    .lean()
  const window =
    original?.windowStart && original?.windowEnd
      ? {
          start: new Date(original.windowStart),
          end: new Date(original.windowEnd),
        }
      : undefined
  await EditionItem.updateMany(
    { editionDate: dateKey },
    {
      $unset: {
        editionDate: 1,
        placement: 1,
        section: 1,
        topic: 1,
        score: 1,
        breakdown: 1,
        reasons: 1,
        alsoCovered: 1,
        memberIds: 1,
        feedbackTargets: 1,
        disagreement: 1,
        updateOfDate: 1,
        updateTopic: 1,
        novelty: 1,
        followedTopic: 1,
      },
      $set: {
        // Correction flag returns to candidate state; a
        // correction already surfaced (correctionSurfacedAt)
        // does not resurface again on regenerate.
        correction: false,
      },
    }
  )
  await Edition.deleteOne({ date: dateKey })
  if (opts.fetchFeeds === false) {
    const edition = await buildEdition(dateKey, { window })
    return { edition, failures: [] }
  }
  return runDailyFetch(dateKey, { window })
}

// --- Sunday long read ---------------------------------------------------
// One labeled pick on Sunday, frozen in settings for that date.
// No Sunday edition, no fetch; the weekday rule is unchanged.

export async function sundayLongRead(dateKey: string) {
  if (!isSunday(dateKey)) return null
  const settings = await getSettings()
  const frozen = settings.sundayLongRead
  if (frozen?.date === dateKey && frozen.itemId) {
    const doc = await EditionItem.findById(frozen.itemId).lean()
    if (doc) return doc
  }
  const weekAgo = new Date(
    new Date(dateKey + 'T12:00:00').getTime() - 7 * 86_400_000
  )
  const candidates = await EditionItem.find({
    editionDate: {
      $gte: editionDateKey(weekAgo, editionTimeZone(settings)),
      $lt: dateKey,
    },
    placement: { $ne: 'clustered' },
  }).lean()
  const pick = selectSundayLongRead(
    candidates.map((c) => ({
      ...c,
      id: String(c._id),
      section: c.section ?? null,
      editionDate: c.editionDate ?? null,
      handled: isHandled(c),
    })),
    dateKey
  )
  if (!pick) return null
  settings.sundayLongRead = { date: dateKey, itemId: pick.id }
  await settings.save()
  return candidates.find((c) => String(c._id) === pick.id) ?? null
}
