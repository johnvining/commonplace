import type { Request, Response } from 'express'
import { isValidObjectId } from 'mongoose'
import {
  Edition,
  EditionFeed,
  EditionItem,
  type EditionItemDoc,
} from './edition.model.js'
import {
  activeFollowedTopics,
  affinitySums,
  ageLabel,
  buildOpml,
  canonicalUrl,
  cleanAuthorName,
  cleanFeedbackComment,
  cleanDek,
  cleanHeadline,
  dekFrom,
  editionDateKey,
  editionGenerationInstant,
  federalHolidayOn,
  followExpiry,
  isHandled,
  isIntakeFeed,
  isPublishDay,
  isSection,
  migrateSection,
  nextPublishDay,
  normalizeSectionOrder,
  resolvePublishSchedule,
  isValidTimeZone,
  parseOpml,
  previousStandardEdition,
  recentFeedbackComments,
  feedStats,
  sourceHealth,
  validLatLon,
  validateIntakePayload,
  whyThisRank,
  SECTIONS,
  DEFAULT_PER_SECTION_CAP,
  DEFAULT_SECTION_ORDER,
  DEFAULT_WEIGHTS,
  DEFAULT_WEIRD_CAP,
  WEIRD_THRESHOLD,
} from './edition.pure.js'
import {
  affinityEvents,
  createHighlight,
  deleteHighlight,
  getItemOr404,
  editionTimeZone,
  getSettings,
  ingestIntake,
  readStory,
  runDailyFetch,
  sendToReadLater,
  sundayLongRead,
  undoReadLater,
} from './edition.service.js'
import { httpError } from '../article/article.controllers.js'
import { pickAllowed } from '../../utils/pickAllowed.js'
import {
  normalizePublicationName,
  outletForUrl,
} from '../../utils/outlet.js'

// API under /api/edition (authenticated like the rest of /api):
//   GET    /today                 today's edition + stories
//   GET    /archive               past edition dates
//   GET    /:date                 a frozen past edition
//   GET    /story/:id             story detail with full text
//   POST   /story/:id/read|read-now|dismiss|email|read-later|highlight
//          (read-now = Read Later save + readerPath to open at once)
//   DELETE /story/:id/read-later, /story/:id/highlight/:highlightId
//   POST   /story/:id/feedback    thumbs {value:1|-1|0, comment?}
//   POST   /story/:id/section     reassign (learns the lean)
//   POST   /feedback/reset        clear all thumbs feedback
//   GET/POST/PUT/DELETE /feeds[/:id], POST /feeds/opml, GET /feeds.opml
//   POST   /intake                scheduled-job candidates (single/batch)
//   POST   /topics/follow|unfollow  pin a topic ~1 week
//   GET/PUT /settings, POST /fetch (API-only; no UI button by design)

function serializeStory(
  item: EditionItemDoc,
  full = false,
  editionDate?: string
) {
  const { markdown, ...rest } = item as EditionItemDoc & {
    markdown: string
  }
  return {
    ...rest,
    // Display-time cleanup: a frozen edition cleans without
    // regenerating (headline prefixes/suffixes, byline roles,
    // placeholder authors/deks).
    // Translated display (title/dek only, feed toggle on):
    // English headline, original kept alongside; reading and
    // the stored text stay in the original language.
    title: item.translatedTitle
      ? cleanHeadline(item.translatedTitle, item.outlet)
      : cleanHeadline(item.title, item.outlet),
    originalTitle: item.translatedTitle
      ? cleanHeadline(item.title, item.outlet)
      : null,
    translated: Boolean(item.translatedTitle),
    language: item.language ?? null,
    author: cleanAuthorName(item.author),
    alsoCovered: (item.alsoCovered ?? []).map((c) => ({
      ...c,
      title: cleanHeadline(c.title, c.outlet),
      dek: cleanDek(c.dek),
    })),
    dek: item.translatedTitle
      ? cleanDek(item.translatedDek ?? '')
      : cleanDek(dekFrom(item.summary, item.markdown)),
    originalDek: item.translatedTitle
      ? cleanDek(dekFrom(item.summary, item.markdown))
      : null,
    section: migrateSection(item.section) ?? item.section,
    vitriol: item.vitriol ?? null,
    weirdness: item.weirdness ?? null,
    disagreement: item.disagreement ?? null,
    isUpdate: Boolean(item.updateOfDate),
    updateOfDate: item.updateOfDate ?? null,
    novelty: item.novelty ?? null,
    followedTopic: item.followedTopic ?? null,
    correction: Boolean(item.correction),
    sourceKind: item.sourceKind ?? 'rss',
    // Why this rank, complete: importance, vitriol, weirdness,
    // affinity, novelty, every blend part, rationale, reasons.
    // Quiet, on demand in the UI.
    why: whyThisRank(item),
    lookedAt: Boolean(item.readAt || item.dismissedAt),
    handled: isHandled(item),
    mustRead: Boolean(item.mustRead),
    firstEditionDate: item.editionDate ?? null,
    ageLabel: editionDate
      ? ageLabel(item.editionDate, editionDate)
      : undefined,
    ...(full ? { markdown } : {}),
  }
}

async function editionPayload(dateKey: string) {
  const edition = await Edition.findOne({ date: dateKey }).lean()
  if (!edition) return null
  // Equal scores order by _id: Mongo tie order is otherwise
  // unspecified and can change after writes to the documents (#639).
  const items = await EditionItem.find({ editionDate: dateKey })
    .sort({ score: -1, _id: 1 })
    .lean()
  const stories = items.map((i) =>
    serializeStory(i as EditionItemDoc, false, dateKey)
  )
  // Still to read is the frozen snapshot on the edition doc, in
  // order. Carryovers keep their original editionDate, so they are
  // fetched by id; clearing one later does not rewrite this list.
  const stillIds = (edition.stillToReadIds ?? []).map(String)
  const stillDocs = stillIds.length
    ? await EditionItem.find({ _id: { $in: stillIds } }).lean()
    : []
  const stillById = new Map(stillDocs.map((i) => [String(i._id), i]))
  const stillToRead = stillIds
    .map((id) => stillById.get(id))
    .filter(Boolean)
    .map((i) => serializeStory(i as EditionItemDoc, false, dateKey))
  const byPlacement = (placement: string) =>
    stories.filter((s) => s.placement === placement)
  const settings = await getSettings()
  const order = normalizeSectionOrder(settings.sectionOrder)
  const sections = order
    .map((section) => ({
      section,
      lead: byPlacement(`section-lead:${section}`)[0] ?? null,
      stories: byPlacement(`section:${section}`),
    }))
    .filter((s) => s.lead)
  const ephemeral = stories.filter(
    (s) => s.placement !== 'also' && s.placement !== 'still-to-read'
  )
  const sunday = await sundayLongRead(dateKey)
  return {
    edition,
    // Weather frozen at publish; absent when unset/failed.
    weather: edition.weather ?? null,
    thinDay: Boolean(edition.thinDay),
    sundayLongRead: sunday
      ? serializeStory(sunday as EditionItemDoc, false, dateKey)
      : null,
    stillToRead,
    stillToReadCount: stillToRead.filter((s) => !s.handled).length,
    frontLead: byPlacement('front-lead')[0] ?? null,
    frontSecondary: byPlacement('front-secondary'),
    frontBriefs: byPlacement('front-brief'),
    sections,
    // Always present and checkable, thin day or not.
    alsoInFeeds: byPlacement('also'),
    alsoInFeedsCount: byPlacement('also').length,
    lookedAt: ephemeral.filter((s) => s.lookedAt).length,
    total: ephemeral.length,
  }
}

export const reqToday = async () => {
  const settings = await getSettings()
  const today = editionDateKey(new Date(), editionTimeZone(settings))
  const schedule = resolvePublishSchedule(settings)
  const publishToday = isPublishDay(today, schedule)
  const nextEditionDate = nextPublishDay(today, schedule, {
    inclusive: true,
  })
  const holidayName = schedule.skipHolidays
    ? federalHolidayOn(today)
    : null
  const payload = await editionPayload(today)
  if (payload) {
    return {
      ...payload,
      today,
      isPublishDay: publishToday,
      nextEditionDate,
    }
  }
  const latest = await Edition.findOne().sort({ date: -1 }).lean()
  // Non-publish day (weekend/holiday by default): no edition is
  // coming today, so the most recent edition is the current
  // paper. showingLatest + nextEditionDate let the page say so
  // instead of erroring or looking stale.
  if (!publishToday && latest) {
    const latestPayload = await editionPayload(latest.date)
    if (latestPayload) {
      return {
        ...latestPayload,
        today,
        isPublishDay: false,
        showingLatest: true,
        nextEditionDate,
        holidayName,
      }
    }
  }
  // Publish day before the fetch (or no feeds/edition yet): say
  // so plainly, with the most recent edition date so the page
  // can link it. No fetch clock time: dates only in the UI.
  const sunday = await sundayLongRead(today)
  return {
    edition: null,
    sundayLongRead: sunday
      ? serializeStory(sunday as EditionItemDoc, false, today)
      : null,
    today,
    isPublishDay: publishToday,
    nextEditionDate,
    holidayName,
    latestDate: latest?.date ?? null,
    feedCount: await EditionFeed.countDocuments({ enabled: true }),
  }
}

export const reqArchive = async () => {
  const editions = await Edition.find()
    .sort({ date: -1 })
    .select('date number storyCount feedCount stillToReadIds weather thinDay')
    .lean()
  return { editions }
}

export const reqEditionByDate = async (req: Request) => {
  const date = String(req.params.date)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw httpError(400, 'Date must be YYYY-MM-DD')
  }
  const payload = await editionPayload(date)
  if (!payload) throw httpError(404, 'No edition that day')
  return payload
}

export const reqStory = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  return serializeStory(item.toObject() as EditionItemDoc, true)
}

// Paywall queue: displayed summary-only stories from subscription
// outlets the anonymous server fetch cannot read (401/paywall).
// The signed-in browser fetch job fills them via /story/:id/fill.
// PAYWALL_HOSTS is the single source for both queues: the Read Later
// fetch job reads `hosts` from this endpoint instead of keeping its
// own list, so adding an outlet here covers Edition and Read Later.
const PAYWALL_HOSTS = [
  'wsj.com', 'barrons.com', 'washingtonpost.com', 'marketwatch.com',
  'madison.com', 'faz.net', 'lemonde.fr', 'zeit.de',
  'texasmonthly.com', 'elpais.com', 'wortfm.org',
]
export const reqPaywallQueue = async () => {
  const latest = await Edition.findOne().sort({ date: -1 }).lean()
  if (!latest) return { hosts: PAYWALL_HOSTS, items: [] }
  const items = await EditionItem.find({
    editionDate: latest.date,
    summaryOnly: true,
    placement: { $nin: ['also', 'clustered', 'outside-window'] },
  }).lean()
  return {
    date: latest.date,
    hosts: PAYWALL_HOSTS,
    items: items
      .filter((i) => PAYWALL_HOSTS.some((h) => (i.url || '').includes(h)))
      .map((i) => ({
        _id: String(i._id), url: i.url, title: i.title,
        outlet: i.outlet, wordCount: i.wordCount,
      })),
  }
}

export const reqFillStory = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  const markdown = String(req.body?.markdown || '').trim()
  const words = markdown.split(/\s+/).filter(Boolean).length
  await EditionItem.updateOne(
    { _id: item._id },
    { markdown, wordCount: words, summaryOnly: false }
  )
  return { filled: true, wordCount: words, summaryOnly: false }
}

export const reqMarkRead = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  if (!item.readAt) {
    await EditionItem.updateOne(
      { _id: item._id },
      { readAt: new Date() }
    )
  }
  return { read: true }
}

export const reqDismiss = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  const undo = req.body?.undo === true
  await EditionItem.updateOne(
    { _id: item._id },
    undo ? { $unset: { dismissedAt: 1 } } : { dismissedAt: new Date() }
  )
  return { dismissed: !undo }
}

// Record-only: the Email button is a mailto: link composed in the
// browser and sent from the user's own mail app. The server sends
// nothing and cannot know whether the message went out; this just
// marks that the compose window was opened, for the in-place state
// and ranking affinity.
export const reqMarkEmailOpened = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  if (!item.emailedAt) {
    await EditionItem.updateOne(
      { _id: item._id },
      { emailedAt: new Date() }
    )
  }
  return { emailOpened: true }
}

// Record-only: the story was sent to Loose Ends (the send itself
// goes through /api/loose-ends). For per-feed scoring.
export const reqMarkLooseEnds = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  const undo = req.body?.undo === true
  await EditionItem.updateOne(
    { _id: item._id },
    undo ? { $unset: { looseEndsAt: 1 } } : { looseEndsAt: new Date() }
  )
  return { inLooseEnds: !undo }
}

export const reqReadLater = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  const { articleId, workId, readerPath } = await sendToReadLater(
    item.toObject() as EditionItemDoc
  )
  return { inReadLater: true, handled: true, articleId, workId, readerPath }
}

// Read: save into the Read Later queue exactly like Read later,
// then the site opens readerPath immediately in the Read Later
// reader (back returns to the edition). Archiving in Read Later
// marks this story read/handled (archive hook in
// article.controllers). Distinct from /read, which only marks.
export const reqReadNow = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  return readStory(item.toObject() as EditionItemDoc)
}

export const reqUndoReadLater = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  return undoReadLater(item.toObject() as EditionItemDoc)
}

const idArray = (v: unknown, field: string): string[] => {
  if (v === undefined) return []
  if (
    !Array.isArray(v) ||
    v.some((x) => typeof x !== 'string' || !isValidObjectId(x))
  ) {
    throw httpError(400, `${field} must be an array of ids`)
  }
  return v
}

export const reqHighlight = async (req: Request, res: Response) => {
  const item = await getItemOr404(req.params.id)
  const body = pickAllowed(req.body, [
    'text',
    'prefix',
    'suffix',
    'take',
    'ideaIds',
    'pileIds',
  ])
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text) throw httpError(400, 'Highlight text is required')
  const result = await createHighlight(item.toObject() as EditionItemDoc, {
    text,
    prefix: typeof body.prefix === 'string' ? body.prefix : undefined,
    suffix: typeof body.suffix === 'string' ? body.suffix : undefined,
    take: typeof body.take === 'string' ? body.take : undefined,
    ideaIds: idArray(body.ideaIds, 'ideaIds'),
    pileIds: idArray(body.pileIds, 'pileIds'),
  })
  if (result.existed) {
    res.status(200).json({ data: result })
    return
  }
  return result
}

export const reqDeleteHighlight = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  return deleteHighlight(
    item.toObject() as EditionItemDoc,
    String(req.params.highlightId),
    req.query.deleteNote === '1'
  )
}

// Thumbs up/down, with an optional small comment on why. Stored
// on the story with a timestamp; affinity (feed/author/section/
// topic, cluster members half) is computed from it at the next
// build with 90-day decay, and recent comments guide the AI
// importance scoring. It never reorders today's frozen edition
// and never hides a must-read story. Clearing the thumb clears
// the comment; a comment-only post keeps the thumb's timestamp.
export const reqFeedback = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  const value = Number(req.body?.value)
  if (![1, -1, 0].includes(value)) {
    throw httpError(400, 'value must be 1, -1, or 0')
  }
  const hasComment = req.body != null && 'comment' in req.body
  const comment = hasComment
    ? cleanFeedbackComment(req.body.comment)
    : undefined
  if (value === 0) {
    await EditionItem.updateOne(
      { _id: item._id },
      { $unset: { feedback: 1, feedbackAt: 1, feedbackComment: 1 } }
    )
    return { feedback: undefined, feedbackComment: undefined }
  }
  const sameThumb = item.feedback === value && item.feedbackAt
  await EditionItem.updateOne(
    { _id: item._id },
    {
      feedback: value,
      feedbackAt: sameThumb ? item.feedbackAt : new Date(),
      ...(hasComment
        ? comment
          ? { feedbackComment: comment }
          : { $unset: { feedbackComment: 1 } }
        : {}),
    }
  )
  return {
    feedback: value,
    feedbackComment: hasComment
      ? (comment ?? undefined)
      : item.feedbackComment,
  }
}

export const reqResetFeedback = async () => {
  const result = await EditionItem.updateMany(
    { feedback: { $exists: true } },
    { $unset: { feedback: 1, feedbackAt: 1, feedbackComment: 1 } }
  )
  return { cleared: result.modifiedCount }
}

/** Inspectable affinity: strongest liked/disliked feeds, authors,
 *  sections, and topics, decayed sums, for the settings view. */
async function feedbackSummary() {
  const sums = affinitySums(await affinityEvents(), new Date())
  const feeds = await EditionFeed.find().select('title').lean()
  const feedTitle = new Map(feeds.map((f) => [String(f._id), f.title]))
  const label = (key: string) => {
    const [kind, ...rest] = key.split(':')
    const name = rest.join(':')
    return {
      kind,
      label: kind === 'feed' ? (feedTitle.get(name) ?? 'a feed') : name,
    }
  }
  const entries = Object.entries(sums)
    .map(([key, value]) => ({ ...label(key), value: Math.round(value * 100) / 100 }))
    .filter((e) => Math.abs(e.value) >= 0.05)
  const commented = await EditionItem.find({
    feedbackComment: { $exists: true, $ne: '' },
  })
    .select('feedback feedbackComment feedbackAt title')
    .lean()
  return {
    liked: entries.filter((e) => e.value > 0).sort((a, b) => b.value - a.value).slice(0, 8),
    disliked: entries.filter((e) => e.value < 0).sort((a, b) => a.value - b.value).slice(0, 8),
    recentComments: recentFeedbackComments(commented, 20).map((c) => ({
      value: c.value,
      comment: c.comment,
      title: cleanHeadline(c.title),
      feedbackAt: c.feedbackAt.toISOString(),
    })),
  }
}

export const reqReassignSection = async (req: Request) => {
  const item = await getItemOr404(req.params.id)
  const section = migrateSection(req.body?.section) ?? ''
  if (!isSection(section)) throw httpError(400, 'Unknown section')
  const settings = await getSettings()
  await EditionItem.updateOne({ _id: item._id }, { section })
  // Section is by topic only; a reassignment teaches nothing
  // about the feed or author.
  return { section }
}

// --- feeds + settings --------------------------------------------------

export const reqListFeeds = async () => {
  const feeds = await EditionFeed.find().sort({ title: 1 }).lean()
  // Source health over the last 30 days of placed items.
  const settings = await getSettings()
  const since = editionDateKey(
    new Date(Date.now() - 30 * 86_400_000),
    editionTimeZone(settings)
  )
  const placed = await EditionItem.find({
    editionDate: { $gte: since },
  })
    .select('feed placement')
    .lean()
  const health = sourceHealth(
    feeds.map((f) => ({
      id: String(f._id),
      lastFetchedAt: f.lastFetchedAt ?? null,
      lastIntakeAt: f.lastIntakeAt ?? null,
      lastError: f.lastError ?? null,
    })),
    placed.map((i) => ({
      feedId: String(i.feed),
      placement: i.placement ?? null,
    }))
  )
  // Per-feed scoring, all-time from item history: fetched, placed,
  // also-in-feeds, read/saved/dismissed/thumbs/emailed/loose-ends,
  // rates, last placed/saved, trim candidates (suggest only).
  const [allItems, editions] = await Promise.all([
    EditionItem.find()
      .select(
        'feed editionDate placement readAt readLaterAt dismissedAt emailedAt looseEndsAt feedback'
      )
      .lean(),
    Edition.find().select('date').lean(),
  ])
  const stats = feedStats(
    feeds.map((f) => String(f._id)),
    allItems.map((i) => ({
      feedId: String(i.feed),
      editionDate: i.editionDate ?? null,
      placement: i.placement ?? null,
      readAt: i.readAt ?? null,
      readLaterAt: i.readLaterAt ?? null,
      dismissedAt: i.dismissedAt ?? null,
      emailedAt: i.emailedAt ?? null,
      looseEndsAt: i.looseEndsAt ?? null,
      feedback: i.feedback ?? null,
    })),
    editions.map((e) => e.date)
  )
  return {
    feeds: feeds.map((f) => ({
      ...f,
      type: isIntakeFeed(f) ? 'intake' : 'rss',
      health: health[String(f._id)],
      stats: stats[String(f._id)],
    })),
  }
}

// Intake: scheduled-job candidates. Same auth as every edition
// endpoint (requireXhr + signed-in session in server.ts). Single
// item, array, or {items:[...]}; per-item errors reported, valid
// items ingest; re-posts idempotent by canonical URL.
export const reqIntake = async (req: Request) => {
  const { items, errors } = validateIntakePayload(req.body)
  if (!items.length && errors.length) {
    throw httpError(400, errors[0].error)
  }
  const results = await ingestIntake(items)
  return {
    accepted: results.filter((r) => !r.existed).length,
    existed: results.filter((r) => r.existed).length,
    items: results,
    errors,
  }
}

// Follow a topic for about a week (auto-expires; capped jump).
export const reqFollowTopic = async (req: Request) => {
  const topic =
    typeof req.body?.topic === 'string' ? req.body.topic.trim() : ''
  if (!topic) throw httpError(400, 'topic is required')
  const settings = await getSettings()
  const now = new Date()
  const days = Number(req.body?.days)
  const followed = activeFollowedTopics(settings.followedTopics, now)
    .filter((t) => t.topic.toLowerCase() !== topic.toLowerCase())
  followed.push({
    topic: topic.slice(0, 80),
    expiresAt: followExpiry(now, Number.isFinite(days) ? days : undefined),
  })
  settings.followedTopics = followed
  await settings.save()
  return { followedTopics: followed }
}

export const reqUnfollowTopic = async (req: Request) => {
  const topic =
    typeof req.body?.topic === 'string' ? req.body.topic.trim() : ''
  const settings = await getSettings()
  settings.followedTopics = activeFollowedTopics(
    settings.followedTopics,
    new Date()
  ).filter((t) => t.topic.toLowerCase() !== topic.toLowerCase())
  await settings.save()
  return { followedTopics: settings.followedTopics }
}

function feedFields(body: Record<string, unknown>, partial: boolean) {
  const out: Record<string, unknown> = {}
  if (!partial || body.xmlUrl !== undefined) {
    const xmlUrl = canonicalUrl(
      typeof body.xmlUrl === 'string' ? body.xmlUrl : null
    )
    if (!xmlUrl) throw httpError(400, 'Give an http(s) feed url')
    out.xmlUrl = xmlUrl
  }
  if (typeof body.title === 'string' && body.title.trim()) {
    // Proper publication name ("WSJ Technology" the feed is
    // The Wall Street Journal).
    out.title =
      normalizePublicationName(body.title) ??
      outletForUrl(typeof out.xmlUrl === 'string' ? out.xmlUrl : null) ??
      body.title.trim()
  } else if (!partial) {
    out.title =
      outletForUrl(typeof out.xmlUrl === 'string' ? out.xmlUrl : null) ??
      out.xmlUrl
  }
  if (body.sourceWeight !== undefined) {
    const w = Number(body.sourceWeight)
    if (![0.5, 1, 2].includes(w)) {
      throw httpError(400, 'sourceWeight must be 0.5, 1, or 2')
    }
    out.sourceWeight = w
  }
  if (body.enabled !== undefined) out.enabled = body.enabled === true
  if (body.mustRead !== undefined) out.mustRead = body.mustRead === true
  if (body.translate !== undefined) out.translate = body.translate === true
  if (body.language !== undefined) {
    const language =
      typeof body.language === 'string' ? body.language.trim() : ''
    out.language = language ? language.slice(0, 40) : undefined
  }
  return out
}

export const reqCreateFeed = async (req: Request) => {
  const body = pickAllowed(req.body, [
    'xmlUrl',
    'title',
    'sourceWeight',
    'enabled',
    'mustRead',
    'translate',
    'language',
  ])
  const fields = feedFields(body, false)
  const existing = await EditionFeed.findOne({
    xmlUrl: fields.xmlUrl as string,
  }).lean()
  if (existing) return { feed: existing, existed: true }
  const feed = await EditionFeed.create({ ...fields, type: 'rss' })
  return { feed: feed.toObject(), existed: false }
}

export const reqUpdateFeed = async (req: Request) => {
  if (!isValidObjectId(req.params.id)) throw httpError(404, 'Feed not found')
  const before = await EditionFeed.findById(req.params.id)
    .select('mustRead type xmlUrl')
    .lean()
  if (
    before &&
    isIntakeFeed(before) &&
    (req.body?.xmlUrl !== undefined || req.body?.title !== undefined)
  ) {
    // Renaming would split the source: future posts under the
    // original name would mint a second pseudo-feed. Weight,
    // must-read, and enabled stay editable.
    throw httpError(400, 'Intake sources: only weight, must-read, translate, and enabled can change')
  }
  const body = pickAllowed(req.body, [
    'xmlUrl',
    'title',
    'sourceWeight',
    'enabled',
    'mustRead',
    'translate',
    'language',
  ])
  const fields = feedFields(body, true)
  const feed = await EditionFeed.findByIdAndUpdate(req.params.id, fields, {
    new: true,
  }).lean()
  if (!feed) throw httpError(404, 'Feed not found')
  // Must-read is derived from this feed flag at build time, so
  // toggling needs no per-item stamping (stamps went stale).
  // Entry stays window-gated: marking a source must-read only
  // brings in stories published inside an edition window (back
  // catalog never floods Still to read); unmarking releases its
  // carried stories back to ephemeral at the next build.
  return { feed }
}

export const reqDeleteFeed = async (req: Request) => {
  if (!isValidObjectId(req.params.id)) throw httpError(404, 'Feed not found')
  const feed = await EditionFeed.findByIdAndDelete(req.params.id).lean()
  if (!feed) throw httpError(404, 'Feed not found')
  return { deleted: true }
}

export const reqImportOpml = async (req: Request) => {
  const opml = typeof req.body?.opml === 'string' ? req.body.opml : ''
  if (!opml.trim()) throw httpError(400, 'Give OPML text')
  const parsed = parseOpml(opml)
  let added = 0
  let existed = 0
  for (const f of parsed) {
    const known = await EditionFeed.exists({ xmlUrl: f.xmlUrl })
    if (known) {
      existed++
      continue
    }
    // OPML carries no must-read flag: imports default ephemeral,
    await EditionFeed.create({
      type: 'rss',
      title:
        normalizePublicationName(f.title) ??
        outletForUrl(f.htmlUrl ?? f.xmlUrl) ??
        f.title,
      xmlUrl: f.xmlUrl,
      htmlUrl: f.htmlUrl ?? undefined,
      mustRead: false,
    })
    added++
  }
  return { added, existed, total: parsed.length }
}

export const reqExportOpml = async (_req: Request, res: Response) => {
  const feeds = (await EditionFeed.find().sort({ title: 1 }).lean())
    .filter((f) => !isIntakeFeed(f))
  res
    .status(200)
    .type('text/x-opml')
    .send(
      buildOpml(
        feeds.map((f) => ({
          title: f.title,
          xmlUrl: f.xmlUrl,
          htmlUrl: f.htmlUrl ?? null,
        }))
      )
    )
}

export const reqGetSettings = async () => {
  const settings = await getSettings()
  const vitriolWeight =
    settings.vitriolWeight ?? settings.weights?.vitriol ?? 1
  const schedule = resolvePublishSchedule(settings)
  // Next edition's window opens at the last standard edition's
  // generation (Monday: Friday morning). Null before the first.
  const today = editionDateKey(new Date(), editionTimeZone(settings))
  const editions = await Edition.find({ date: { $lte: today } })
    .select('date windowStart windowEnd')
    .lean()
  // Today's edition already out: it anchors tomorrow. Not out
  // yet: the previous standard edition anchors today's window.
  const anchorBefore = editions.some((e) => e.date === today)
    ? (nextPublishDay(today, schedule) ?? today)
    : today
  const lastStandard = previousStandardEdition(
    editions,
    anchorBefore,
    schedule
  )
  const lastEdition = editions.sort((a, b) =>
    a.date < b.date ? 1 : -1
  )[0]
  return {
    window: {
      lastEditionDate: lastEdition?.date ?? null,
      lastWindowStart: lastEdition?.windowStart ?? null,
      lastWindowEnd: lastEdition?.windowEnd ?? null,
      nextWindowStart: lastStandard
        ? editionGenerationInstant(
            lastStandard,
            settings.fetchTime,
            editionTimeZone(settings)
          ).toISOString()
        : null,
    },
    fetchTime: settings.fetchTime,
    timeZone: editionTimeZone(settings),
    publishDays: schedule.publishDays,
    skipHolidays: schedule.skipHolidays,
    perSectionCap: settings.perSectionCap ?? DEFAULT_PER_SECTION_CAP,
    vitriolWeight,
    sections: [...SECTIONS],
    sectionOrder: normalizeSectionOrder(settings.sectionOrder),
    // Defaults merged in so every tunable weight (vitriol
    // included) is visible; vitriol mirrors vitriolWeight.
    weights: {
      ...DEFAULT_WEIGHTS,
      ...(settings.weights ?? {}),
      vitriol: vitriolWeight,
    },
    weatherLat: settings.weatherLat ?? null,
    weatherLon: settings.weatherLon ?? null,
    weatherPlace: settings.weatherPlace ?? '',
    weirdCap: settings.weirdCap ?? DEFAULT_WEIRD_CAP,
    weirdThreshold: settings.weirdThreshold ?? WEIRD_THRESHOLD,
    followedTopics: activeFollowedTopics(
      settings.followedTopics,
      new Date()
    ),
    feedbackSummary: await feedbackSummary(),
  }
}

export const reqUpdateSettings = async (req: Request) => {
  const body = pickAllowed(req.body, [
    'fetchTime',
    'timeZone',
    'publishDays',
    'skipHolidays',
    'perSectionCap',
    'vitriolWeight',
    'sectionOrder',
    'weights',
    'weatherLat',
    'weatherLon',
    'weatherPlace',
    'weirdCap',
    'weirdThreshold',
  ])
  const settings = await getSettings()
  if (body.fetchTime !== undefined) {
    if (
      typeof body.fetchTime !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.fetchTime)
    ) {
      throw httpError(400, 'fetchTime must be HH:MM')
    }
    settings.fetchTime = body.fetchTime
  }
  if (body.timeZone !== undefined) {
    if (!isValidTimeZone(body.timeZone)) {
      throw httpError(400, 'timeZone must be an IANA time zone name')
    }
    settings.timeZone = (body.timeZone as string).trim()
  }
  if (body.publishDays !== undefined) {
    if (
      !Array.isArray(body.publishDays) ||
      body.publishDays.length === 0 ||
      body.publishDays.some(
        (d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6
      )
    ) {
      throw httpError(
        400,
        'publishDays must be a non-empty array of weekday numbers 0..6'
      )
    }
    settings.publishDays = [
      ...new Set(body.publishDays as number[]),
    ].sort((a, b) => a - b)
  }
  if (body.skipHolidays !== undefined) {
    if (typeof body.skipHolidays !== 'boolean') {
      throw httpError(400, 'skipHolidays must be true or false')
    }
    settings.skipHolidays = body.skipHolidays
  }
  if (body.perSectionCap !== undefined) {
    const perSectionCap = Number(body.perSectionCap)
    if (!Number.isInteger(perSectionCap) || perSectionCap < 1 || perSectionCap > 50) {
      throw httpError(400, 'perSectionCap must be 1..50')
    }
    settings.perSectionCap = perSectionCap
  }
  if (body.vitriolWeight !== undefined) {
    const vitriolWeight = Number(body.vitriolWeight)
    if (!Number.isFinite(vitriolWeight) || vitriolWeight < 0 || vitriolWeight > 4) {
      throw httpError(400, 'vitriolWeight must be 0..4')
    }
    settings.vitriolWeight = vitriolWeight
  }
  if (body.sectionOrder !== undefined) {
    if (
      !Array.isArray(body.sectionOrder) ||
      body.sectionOrder.some((t) => !migrateSection(t))
    ) {
      throw httpError(400, 'sectionOrder must list known sections')
    }
    // Legacy names migrate; Weird is forced last.
    settings.sectionOrder = normalizeSectionOrder(
      body.sectionOrder as string[]
    )
  }
  if (
    body.weatherLat !== undefined ||
    body.weatherLon !== undefined ||
    body.weatherPlace !== undefined
  ) {
    const lat = body.weatherLat !== undefined ? body.weatherLat : settings.weatherLat
    const lon = body.weatherLon !== undefined ? body.weatherLon : settings.weatherLon
    if ((lat == null) !== (lon == null)) {
      throw httpError(400, 'weatherLat and weatherLon go together')
    }
    if (lat != null && !validLatLon(lat, lon)) {
      throw httpError(400, 'weatherLat/weatherLon out of range')
    }
    settings.weatherLat = lat == null ? undefined : Number(lat)
    settings.weatherLon = lon == null ? undefined : Number(lon)
    if (body.weatherPlace !== undefined) {
      settings.weatherPlace =
        typeof body.weatherPlace === 'string' && body.weatherPlace.trim()
          ? body.weatherPlace.trim().slice(0, 120)
          : undefined
    }
  }
  if (body.weirdCap !== undefined) {
    const weirdCap = Number(body.weirdCap)
    if (!Number.isInteger(weirdCap) || weirdCap < 0 || weirdCap > 20) {
      throw httpError(400, 'weirdCap must be 0..20')
    }
    settings.weirdCap = weirdCap
  }
  if (body.weirdThreshold !== undefined) {
    const weirdThreshold = Number(body.weirdThreshold)
    if (
      !Number.isFinite(weirdThreshold) ||
      weirdThreshold < 0 ||
      weirdThreshold > 100
    ) {
      throw httpError(400, 'weirdThreshold must be 0..100')
    }
    settings.weirdThreshold = weirdThreshold
  }
  if (body.weights !== undefined) {
    if (!body.weights || typeof body.weights !== 'object') {
      throw httpError(400, 'weights must be an object')
    }
    const weights: Record<string, number> = {}
    for (const [key, value] of Object.entries(
      body.weights as Record<string, unknown>
    )) {
      const n = Number(value)
      if (Number.isFinite(n)) weights[key] = Math.max(0, Math.min(4, n))
    }
    settings.weights = weights
    // weights.vitriol is an alias for the dedicated setting.
    if (body.vitriolWeight === undefined && weights.vitriol !== undefined) {
      settings.vitriolWeight = weights.vitriol
    }
  }
  await settings.save()
  return reqGetSettings()
}

// Manual fetch, API-only: works any day, publish schedule or
// not. No UI button by design (John, 2026-12-21); regenerate is
// the server CLI.
export const reqFetchNow = async () => {
  const { edition, failures } = await runDailyFetch()
  return { edition, failures }
}
