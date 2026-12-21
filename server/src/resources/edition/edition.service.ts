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
  applyAiGroups,
  assignSection,
  canonicalUrl,
  clusterItems,
  computeAffinityFromEvents,
  dedupeItems,
  editionDateKey,
  feedbackTargets,
  isHandled,
  isPublishDay,
  layoutEdition,
  mergeAiAssessments,
  parseFeedXml,
  resolvePublishSchedule,
  scoreStory,
  DEFAULT_PER_SECTION_CAP,
  DEFAULT_SECTION_ORDER,
  type Affinity,
  type AffinityEvent,
  type AiAssessment,
  type Story,
  type StoryItem,
} from './edition.pure.js'
import { analyzeClusters } from './edition.ai.js'
import {
  assertPublicUrl,
  countWords,
  fetchArticle,
  markdownToPlainText,
} from '../../utils/articleFetch.js'
import { outletForUrl } from '../../utils/outlet.js'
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

// Fetch -> frozen edition. One scheduled run per publish day
// (settings.publishDays, default Mon-Fri, skipping US federal
// holidays when settings.skipHolidays; at settings.fetchTime,
// default 05:30 local) plus a manual fetch from settings, which
// works any day. A feed that fails is recorded on the edition
// and never blocks the paper.

export async function getSettings() {
  const existing = await EditionSettings.findOne({ key: 'edition' })
  if (existing) return existing
  return EditionSettings.create({
    key: 'edition',
    fetchTime: '05:30',
    publishDays: [1, 2, 3, 4, 5],
    skipHolidays: true,
    perSectionCap: DEFAULT_PER_SECTION_CAP,
    vitriolWeight: 1,
    sectionOrder: DEFAULT_SECTION_ORDER,
    weights: {},
    learnedSections: {},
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
  const feedText = item.content || item.summary
  const feedWords = countWords(markdownToPlainText(feedText).text)
  // A feed that already carries the full text needs no fetch.
  if (feedWords >= 400) {
    return { markdown: feedText, wordCount: feedWords, summaryOnly: false }
  }
  const extracted = await fetchArticle(item.url)
  if (extracted.status !== 'failed' && extracted.wordCount > feedWords) {
    return {
      markdown: extracted.markdown,
      wordCount: extracted.wordCount,
      summaryOnly: extracted.status === 'partial',
    }
  }
  return {
    markdown: feedText,
    wordCount: feedWords,
    summaryOnly: true,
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
    const known = await EditionItem.exists({ canonicalUrl: canonical })
    if (known) continue
    const { markdown, wordCount, summaryOnly } = await extractItem(entry)
    try {
      await EditionItem.create({
        feed: feed._id,
        guid: entry.guid,
        title: entry.title,
        url: entry.url,
        canonicalUrl: canonical,
        author: entry.author ?? undefined,
        outlet: outletForUrl(entry.url, parsed.title) ?? feed.title,
        publishedAt: entry.publishedAt ?? undefined,
        summary: entry.summary,
        markdown,
        wordCount,
        summaryOnly,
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
 *  save/email/highlight lift (+1 each, highlights capped), dismiss
 *  sinks (-1). Feedback targets were snapshotted at placement, so
 *  cluster members count half. Applies from the next edition —
 *  today's frozen layout never reorders. */
export async function affinityEvents(): Promise<AffinityEvent[]> {
  const past = await EditionItem.find({
    editionDate: { $exists: true },
    $or: [
      { feedback: { $exists: true } },
      { readLaterAt: { $exists: true } },
      { emailedAt: { $exists: true } },
      { dismissedAt: { $exists: true } },
      { highlightCount: { $gt: 0 } },
    ],
  })
    .select(
      'feed author section topic feedback feedbackAt feedbackTargets readLaterAt emailedAt dismissedAt highlightCount updatedAt'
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
    const delta =
      (item.readLaterAt ? 1 : 0) +
      (item.emailedAt ? 1 : 0) +
      Math.min(2, item.highlightCount ?? 0) -
      (item.dismissedAt ? 1 : 0)
    if (delta) {
      events.push({
        targets,
        value: delta,
        at:
          item.readLaterAt ??
          item.emailedAt ??
          item.dismissedAt ??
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
  feed: EditionFeedDoc
): StoryItem {
  return {
    id: String(item._id),
    feedId: String(feed._id),
    feedTitle: feed.title,
    folder: feed.folder ?? null,
    sourceWeight: feed.sourceWeight,
    mustRead: Boolean(feed.mustRead || item.mustRead),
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
  }
}

/** Build (or return) the frozen edition for a date from every item
 *  not yet placed in an edition. Placements are written once; an
 *  existing edition is never re-laid-out. */
export async function buildEdition(dateKey: string) {
  const existing = await Edition.findOne({ date: dateKey }).lean()
  if (existing) return existing

  const settings = await getSettings()
  const sectionOrder = settings.sectionOrder?.length
    ? settings.sectionOrder
    : DEFAULT_SECTION_ORDER
  const pending = await EditionItem.find({
    editionDate: { $exists: false },
  }).lean()
  const feeds = await EditionFeed.find({}).lean()
  const feedById = new Map(feeds.map((f) => [String(f._id), f]))

  const storyItems = pending
    .map((item) => {
      const feed = feedById.get(String(item.feed))
      return feed ? toStoryItem(item as EditionItemDoc, feed as EditionFeedDoc) : null
    })
    .filter((x): x is StoryItem => x !== null)

  const now = new Date()
  const affinity = await computeAffinity(now)

  // Carryover: unhandled must-read stories from earlier editions.
  // Also resurrect unhandled stories from a feed since marked
  // must-read, even if they were demoted when ephemeral. Cluster
  // members are excluded — their representative carries the story.
  const mustReadFeedIds = feeds.filter((f) => f.mustRead).map((f) => f._id)
  const carryoverDocs = await EditionItem.find({
    editionDate: { $exists: true, $lt: dateKey },
    placement: { $ne: 'clustered' },
    readAt: { $exists: false },
    dismissedAt: { $exists: false },
    readLaterAt: { $exists: false },
    $or: [{ mustRead: true }, { feed: { $in: mustReadFeedIds } }],
  }).lean()
  const carryoverStories: Story[] = carryoverDocs
    .filter((item) => !isHandled(item))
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
          })),
          clusterSize: (item.alsoCovered?.length ?? 0) + 1,
          section: item.section ?? 'World',
          topic: item.topic ?? null,
          longTermImportance: item.longTermImportance,
          longTermRationale: item.longTermRationale ?? null,
          vitriol: item.vitriol,
          mustRead: true,
          handled: false,
          memberIds: item.memberIds?.length ? item.memberIds : [storyItem.id],
          score: item.score ?? 0,
          breakdown: item.breakdown ?? {},
          reasons: item.reasons ?? [],
        },
      ]
    })

  // Deterministic dedupe + clustering first, then one AI pass
  // groups similar stories and assesses section / long-term
  // importance / topic. AI unconfigured or failed: deterministic
  // clusters and fallback scores publish the paper, and the
  // edition records grouping: 'basic' for the colophon.
  const deterministic = clusterItems(dedupeItems(storyItems))
  const ai = await analyzeClusters(deterministic)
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
    return scoreStory(
      {
        id: item.id,
        item: { ...item, firstEditionDate: dateKey },
        alsoCovered,
        clusterSize: members.length,
        section:
          assessment?.section ??
          assignSection(item, settings.learnedSections ?? {}),
        topic: cluster.topic ?? assessment?.topic ?? null,
        longTermImportance: assessment?.longTermImportance ?? undefined,
        longTermRationale: assessment?.rationale ?? null,
        vitriol: assessment?.vitriol ?? undefined,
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
      }
    )
  })
  // Feedback targets snapshot per fresh story (lead full, cluster
  // members half), stored at placement below.
  const targetsByStory = new Map(
    clusters.map((cluster) => {
      const story = freshStories.find((s) => s.id === cluster.item.id)
      return [
        cluster.item.id,
        feedbackTargets({
          item: cluster.item,
          members: cluster.members,
          section: story?.section ?? 'World',
          topic: story?.topic ?? null,
        }),
      ] as const
    })
  )
  const stories = [...carryoverStories, ...freshStories]

  const yesterday = await Edition.findOne({ date: { $lt: dateKey } })
    .sort({ date: -1 })
    .lean()
  const layout = layoutEdition(stories, {
    perSectionCap: settings.perSectionCap ?? DEFAULT_PER_SECTION_CAP,
    sectionOrder,
    yesterdayLeadSection: yesterday?.leadSection ?? null,
  })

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
    await EditionItem.updateOne(
      { _id: story.id },
      {
        editionDate: dateKey,
        mustRead: story.mustRead,
        section: story.section,
        topic: story.topic ?? undefined,
        longTermImportance: story.longTermImportance,
        longTermRationale: story.longTermRationale ?? undefined,
        vitriol: story.vitriol,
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
          mustRead: story.mustRead,
          section: story.section,
          topic: story.topic ?? undefined,
          vitriol: story.vitriol,
          placement: 'clustered',
        }
      )
    }
  }
  for (const story of carryoverStories) {
    await EditionItem.updateOne(
      { _id: story.id },
      { mustRead: true }
    )
  }

  const number = (await Edition.countDocuments()) + 1
  return Edition.create({
    date: dateKey,
    number,
    fetchedAt: now,
    feedCount: feeds.filter((f) => f.enabled).length,
    storyCount: layout.total,
    stillToReadIds: layout.stillToRead.map((s) => s.id),
    failures: [],
    grouping: ai.aiUsed ? 'ai' : 'basic',
    leadSection: layout.frontLead?.section,
  }).then((doc) => doc.toObject())
}

/** Fetch every enabled feed, then publish. Feed failures land on
 *  the edition; they never block the paper.
 *
 *  No date window anywhere: ingest takes every feed item not
 *  already known, and the build places every unplaced item, so
 *  ephemeral stories from skipped weekend/holiday days (and
 *  unhandled must-read carryover) accumulate into the next
 *  published edition on their own. Caveat: an item that rolls
 *  off its feed before the next publish day is never seen —
 *  feeds are only fetched on publish days (or manual fetch), so
 *  short-retention feeds can lose skipped-day items. */
export async function runDailyFetch(dateKey = editionDateKey(new Date())) {
  const feeds = await EditionFeed.find({ enabled: true })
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
  const edition = await buildEdition(dateKey)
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
 *  never fetch or publish; their items accumulate into the next
 *  edition (see runDailyFetch). A missed publish day (server
 *  down) is not backfilled — the next publish day's edition
 *  carries everything pending. Manual fetch-now ignores all of
 *  this and works any day. */
export function scheduleEdition() {
  if (scheduleTimer) return
  const tick = async () => {
    try {
      const settings = await getSettings()
      const now = new Date()
      const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(
        now.getMinutes()
      ).padStart(2, '0')}`
      if (hhmm < settings.fetchTime) return
      const today = editionDateKey(now)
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
  const { article } = await saveArticle({
    url: item.canonicalUrl,
    title: item.title,
    text: item.markdown || item.summary,
    publishedAt: item.publishedAt?.toISOString(),
    state,
  })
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
  const existing = article.highlights.find((h) => h.text === body.text)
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
  const highlight = {
    _id: new Types.ObjectId(),
    note: note._id,
    text: body.text,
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
  return { highlight, existed: false, articleId }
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
