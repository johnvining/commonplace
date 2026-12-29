import { isValidObjectId, Types } from 'mongoose'
import type { Request, Response } from 'express'
import Article, { type ArticleDoc } from './article.model.js'
import Work from '../work/work.model.js'
import Pile from '../pile/pile.model.js'
import Idea from '../idea/idea.model.js'
import Note from '../note/note.model.js'
import { Auth as Author } from '../auth/auth.model.js'
import { findOrCreateAuthor } from '../auth/auth.controllers.js'
import { findOrCreatePile } from '../pile/pile.controllers.js'
import { findOrCreateIdea } from '../idea/idea.controllers.js'
import { pickAllowed } from '../../utils/pickAllowed.js'
import {
  assertPublicUrl,
  cleanByline,
  cleanTickerWidgets,
  countWords,
  extractFromHtml,
  fetchArticle,
  isBetterExtraction,
  markdownToPlainText,
  matchArticleByUrl,
  normalizeUrl,
  plainBodyToMarkdown,
  type ExtractedArticle,
} from '../../utils/articleFetch.js'
import ArticleSaveToken from './saveToken.model.js'
import {
  generateSaveToken,
  hashSaveToken,
  verifySaveToken,
  SAVE_TOKEN_HEADER,
} from '../../utils/saveToken.js'
import { highlightNoteToDelete } from '../../utils/highlightUndo.js'
import { deleteEntity } from '../../utils/deleteEntity.js'
import {
  applyArticlePosition,
  currentArticlePosition,
  serializePosition,
} from './articlePosition.controllers.js'
import { outletForUrl } from '../../utils/outlet.js'
// Edition archive hook (below). Model only — importing the edition
// service here would be circular (it imports saveArticle from here).
import { EditionItem } from '../edition/edition.model.js'
import { guessYearFromUrl } from '../../utils/urls.js'
import {
  deriveHighlightTexts,
  readingMinutesFor,
} from '../../utils/articleDerived.js'

// Queue state lives on the Work's piles, never on the Article (see
// article.model.ts). Found-or-created by exact name, like every pile.
export const READ_LATER_PILE = 'Read Later'
export const READ_LATER_ARCHIVE_PILE = 'Read Later: Archive'

export type ArticleState = 'unread' | 'archived'
// Edition highlight saves use 'none': Work+Article exist, queue piles untouched.
export type ArticleSaveState = ArticleState | 'none'

export const httpError = (status: number, message: string) =>
  Object.assign(new Error(message), { status })

// Auto-prepare buffer trigger (see ensureTtsBuffer in
// articleTts.controllers.ts). Dynamic import: that module imports
// helpers from this one, so a static import would be circular.
// Fire-and-forget; buffer maintenance never blocks the request.
function scheduleTtsBufferCheck(reason: string) {
  void import('./articleTts.controllers.js')
    .then((m) => m.ensureTtsBuffer(reason))
    .catch(() => {})
}

// A year with a dated source behind it, strictest first: an
// explicit publishedAt, the page's own date metadata, a date in
// the URL. Never a guess — the AI year fill no longer dates
// article works at all (workYearPlan.ts).
interface DatedYear {
  year: number
  source: 'publishedAt' | 'page' | 'url'
  basis: string
}

const datedYear = (
  extracted: ExtractedArticle | null,
  publishedAt: Date | undefined,
  url: string
): DatedYear | null => {
  if (publishedAt) {
    return { year: publishedAt.getUTCFullYear(), source: 'publishedAt', basis: 'article publishedAt' }
  }
  if (extracted?.publishedYear) {
    return { year: extracted.publishedYear, source: 'page', basis: 'date in page metadata' }
  }
  const fromUrl = guessYearFromUrl(extracted?.canonicalUrl ?? url)
  if (fromUrl !== null) return { year: fromUrl, source: 'url', basis: 'date in URL' }
  return null
}

// Put a dated year on a work: fill a blank, or replace an AI
// guess (a dated source outranks it). A year John typed, or one
// from another dated source, is never replaced.
async function applyDatedYear(workId: Types.ObjectId | string, dated: DatedYear | null) {
  if (!dated) return
  const work = await Work.findById(workId).select('year yearsSource').lean()
  if (!work) return
  if (work.year != null && work.yearsSource !== 'ai') return
  await Work.updateOne(
    { _id: workId },
    {
      year: dated.year,
      yearsSource: dated.source,
      yearsBasis: dated.basis,
      yearsCheckedAt: new Date(),
    }
  )
}

const idStrings = (ids: unknown[] | undefined) =>
  (ids ?? []).map((id) => String(id))

interface QueuePiles {
  unreadId: string | null
  archivedId: string | null
}

// Look the queue piles up; only create them on writes that need them,
// so a plain list on a fresh install creates nothing.
async function queuePiles(create: boolean): Promise<QueuePiles> {
  if (create) {
    const [unread, archived] = await Promise.all([
      findOrCreatePile(READ_LATER_PILE),
      findOrCreatePile(READ_LATER_ARCHIVE_PILE),
    ])
    return {
      unreadId: unread ? String(unread._id) : null,
      archivedId: archived ? String(archived._id) : null,
    }
  }
  const piles = await Pile.find({
    name: { $in: [READ_LATER_PILE, READ_LATER_ARCHIVE_PILE] },
  })
    .select('name')
    .lean()
  const byName = new Map(piles.map((p) => [p.name, String(p._id)]))
  return {
    unreadId: byName.get(READ_LATER_PILE) ?? null,
    archivedId: byName.get(READ_LATER_ARCHIVE_PILE) ?? null,
  }
}

// Unread wins if a work somehow sits in both piles; in neither pile
// (piles edited by hand) the state is null, not a guessed 'archived'.
function derivedState(
  workPileIds: string[],
  piles: QueuePiles
): ArticleState | null {
  if (piles.unreadId && workPileIds.includes(piles.unreadId)) return 'unread'
  if (piles.archivedId && workPileIds.includes(piles.archivedId)) return 'archived'
  return null
}

async function moveWorkToState(workId: Types.ObjectId, state: ArticleState) {
  const piles = await queuePiles(true)
  const add = state === 'unread' ? piles.unreadId : piles.archivedId
  const remove = state === 'unread' ? piles.archivedId : piles.unreadId
  // Two updates: $addToSet and $pull on the same path conflict in Mongo.
  if (remove) await Work.updateOne({ _id: workId }, { $pull: { piles: remove } })
  if (add) await Work.updateOne({ _id: workId }, { $addToSet: { piles: add } })
}

// Archiving in Read Later marks the matching edition story read
// (handled: clears must-read carryover). Match by the article/work
// the edition recorded when it saved the story, or by canonical
// URL for a story saved independently before the edition ensured
// it. Un-archiving does not unmark: it was read. Failure here must
// not fail the archive itself.
async function markEditionStoryRead(article: LeanArticle) {
  const urls = [article.canonicalUrl, article.url].filter(
    (u): u is string => Boolean(u)
  )
  await EditionItem.updateMany(
    {
      readAt: { $exists: false },
      $or: [
        { article: article._id },
        { work: article.work },
        ...(urls.length ? [{ canonicalUrl: { $in: urls } }] : []),
      ],
    },
    { readAt: new Date() }
  ).catch(() => {})
}

type LeanArticle = ArticleDoc & { _id: Types.ObjectId }

async function serialize(
  article: LeanArticle,
  piles: QueuePiles,
  { full }: { full: boolean }
) {
  const work = await Work.findById(article.work).select('name piles ideas authors year outlet').lean()
  const workPileIds = idStrings(work?.piles)
  const { markdown, highlights, tts, position, ...rest } = article
  const base = {
    ...rest,
    // Listening status without the on-disk cache internals; the full
    // contract is GET /article/:id/tts (articleTts.controllers.ts).
    tts: tts
      ? {
          status: tts.status,
          mock: tts.mock ?? false,
          voiceId: tts.voiceId ?? null,
          voiceName: tts.voiceName ?? null,
          voiceAge: tts.voiceAge ?? null,
          authorGender: tts.authorGender ?? null,
          authorAge: tts.authorAge ?? null,
          ageBasis: tts.ageBasis ?? null,
          introText: tts.introText ?? null,
          durationSeconds: tts.durationSeconds ?? null,
          positionSeconds: tts.positionSeconds ?? 0,
          error: tts.error ?? null,
          chunksReady: tts.chunkList?.length ?? 0,
          chunksTotal: tts.chunks ?? null,
        }
      : {
          status: 'none',
          mock: false,
          voiceId: null,
          voiceName: null,
          voiceAge: null,
          authorGender: null,
          authorAge: null,
          ageBasis: null,
          introText: null,
          durationSeconds: null,
          positionSeconds: 0,
          error: null,
          chunksReady: 0,
          chunksTotal: null,
        },
    state: derivedState(workPileIds, piles),
    highlightCount: highlights?.length ?? 0,
    workName: work?.name ?? null,
    workYear: work?.year ?? null,
    workOutlet: work?.outlet ?? outletForUrl(article.url, article.siteName),
  }
  if (!full) return base
  const highlightNotes = await Note.find({
    _id: { $in: (highlights ?? []).map((h) => h.note) },
  })
    .select('text')
    .lean()
  const noteTextById = new Map(
    highlightNotes.map((n) => [String(n._id), n.text])
  )
  const [workPiles, workIdeas, workAuthors] = await Promise.all([
    Pile.find({ _id: { $in: work?.piles ?? [] } }).select('name').lean(),
    Idea.find({ _id: { $in: work?.ideas ?? [] } }).select('name').lean(),
    Author.find({ _id: { $in: work?.authors ?? [] } }).select('name').lean(),
  ])
  const order = (ids: string[], docs: Array<{ _id: Types.ObjectId; name?: string }>) => {
    const byId = new Map(docs.map((d) => [String(d._id), d]))
    return ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((d) => ({ _id: d!._id, name: d!.name }))
  }
  return {
    ...base,
    markdown,
    // Highlight text is derived from each highlight's note (#623);
    // the stored copy on older anchors is only a fallback.
    highlights: deriveHighlightTexts(highlights, noteTextById),
    // Unified reading/listening position, derived lazily from
    // legacy progress/positionSeconds when none is stored yet.
    // Full payload only: the queue list runs on the derived
    // `progress`/`tts.positionSeconds` and must not pay for body
    // text conversion per row.
    position: serializePosition(await currentArticlePosition(article)),
    workPiles: order(workPileIds, workPiles),
    workIdeas: order(idStrings(work?.ideas), workIdeas),
    workAuthors: order(idStrings(work?.authors), workAuthors),
  }
}

export async function getArticleOr404(id: unknown): Promise<LeanArticle> {
  if (!isValidObjectId(id)) throw httpError(404, 'Article not found')
  const article = await Article.findById(id).lean()
  if (!article) throw httpError(404, 'Article not found')
  return article as LeanArticle
}

// "By Jane Doe and John Roe" -> one author record per name. Anything
// long or URL-shaped is a site credit, not a person; skip it rather
// than mint a junk author.
async function authorIdsForByline(byline: string | null): Promise<Types.ObjectId[]> {
  const cleaned = cleanByline(byline)
  if (!cleaned) return []
  const names = cleaned
    .split(/\s+and\s+|,\s*|\s*&\s*/i)
    .map((n) => n.trim())
    .filter((n) => n && n.length <= 80 && !/https?:|www\.|@/.test(n))
    .slice(0, 5)
  const ids: Types.ObjectId[] = []
  for (const name of names) {
    const author = await findOrCreateAuthor(name)
    if (author) ids.push(author._id)
  }
  return ids
}

function articleFields(extracted: ExtractedArticle, url: string) {
  return {
    url,
    canonicalUrl: extracted.canonicalUrl ?? undefined,
    title: extracted.title ?? undefined,
    byline: extracted.byline ?? undefined,
    siteName: extracted.siteName ?? undefined,
    excerpt: extracted.excerpt ?? undefined,
    markdown: extracted.markdown,
    wordCount: extracted.wordCount,
    readingMinutes: readingMinutesFor(extracted.wordCount),
    fetchedAt: new Date(),
    fetchStatus: extracted.status,
    fetchError: extracted.error ?? undefined,
  }
}

// Extraction from a save body: supplied html (bookmarklet on a
// logged-in page) or text wins; a bare url is fetched server-side,
// which is the path login walls reject. Only the fetch needs the
// SSRF check — supplied content is never dialed.
async function extractFromBody(
  body: Record<string, unknown>,
  normalized: string
): Promise<ExtractedArticle> {
  if (typeof body.html === 'string' && body.html.trim()) {
    return extractFromHtml(body.html, normalized)
  }
  if (typeof body.text === 'string' && body.text.trim()) {
    const markdown = plainBodyToMarkdown(body.text.trim(), normalized)
    return {
      title: typeof body.title === 'string' ? body.title.trim() || null : null,
      // Supplied-text saves (edition Read/Read Later) may carry
      // the byline/outlet they already know; stored full text is
      // used verbatim and the URL is never refetched.
      byline:
        typeof body.author === 'string' && body.author.trim()
          ? body.author.trim()
          : null,
      siteName:
        typeof body.outlet === 'string' && body.outlet.trim()
          ? body.outlet.trim()
          : new URL(normalized).hostname,
      excerpt: null,
      markdown,
      wordCount: countWords(markdownToPlainText(markdown).text),
      publishedYear: null,
      canonicalUrl: normalized,
      status: 'ok',
      error: null,
    }
  }
  // Reject private/metadata URLs outright instead of shelling them.
  await assertPublicUrl(normalized)
  return fetchArticle(normalized)
}

const hasSuppliedContent = (body: Record<string, unknown>) =>
  (typeof body.html === 'string' && !!body.html.trim()) ||
  (typeof body.text === 'string' && !!body.text.trim())

interface SaveResult {
  article: Record<string, unknown>
  existed: boolean
  // True when supplied content extracted worse than what was stored,
  // so the stored body was kept.
  keptExisting: boolean
  // True when this save replaced the stored extraction in place.
  upgraded: boolean
  outcome: 'created' | 'upgraded' | 'already-saved'
}

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Find the article a save refers to by normalized URL or canonical
// URL. Exact match first; then candidates narrowed by host+path, so
// legacy rows stored with a tracking param, www host, http scheme, or
// trailing slash still match instead of duplicating.
async function findExistingArticle(targets: Array<string | null | undefined>) {
  const wanted = [...new Set(targets.map((t) => normalizeUrl(t)).filter(Boolean))] as string[]
  if (!wanted.length) return null
  const exact = await Article.findOne({
    $or: wanted.flatMap((url) => [{ url }, { canonicalUrl: url }]),
  }).lean()
  if (exact) return exact
  const patterns = wanted.map((target) => {
    const { hostname, pathname } = new URL(target)
    const host = escapeRegExp(hostname)
    const path = escapeRegExp(pathname.replace(/\/+$/, ''))
    return new RegExp(
      `^https?://(www\\.)?${host}(:\\d+)?${path}/?(\\?|#|$)`,
      'i'
    )
  })
  const candidates = await Article.find({
    $or: patterns.flatMap((re) => [{ url: re }, { canonicalUrl: re }]),
  }).lean()
  return matchArticleByUrl(candidates, wanted)
}

// Shared save for the authenticated POST /article and the bookmarklet
// POST /article/save. Matching is by normalized URL or canonical URL
// (tracking params, www, scheme, and trailing slash do not make a
// new article). A bare re-save of a known URL resurrects it: back to
// the queue pile, savedAt bumped. A re-save carrying html/text (the
// bookmarklet retrying a partial/failed shell from a logged-in page)
// upgrades the article and its Work in place when it extracts better,
// preserving queue state, saved date, highlights, progress, work, and
// piles unless the caller explicitly passes state/savedAt; a worse
// extraction never clobbers a good body. A fetch failure still saves a shell (fetchStatus
// 'failed') so the link is not lost; a non-public URL is a 400 and
// saves nothing.
// Import options (authenticated POST /article only; the bookmarklet
// path never passes these): attach to an existing Work instead of
// creating one, land directly in a queue state, and keep the source
// saved date / reading progress. Work and Article stay 1:1.
function importOptions(body: Record<string, unknown>) {
  const workId = typeof body.workId === 'string' ? body.workId.trim() : ''
  if (workId && !isValidObjectId(workId)) throw httpError(400, 'workId is not a valid id')
  const state = body.state === undefined ? 'unread' : body.state
  if (state !== 'unread' && state !== 'archived' && state !== 'none') {
    throw httpError(400, 'state must be unread, archived, or none')
  }
  let savedAt = new Date()
  if (body.savedAt !== undefined) {
    savedAt = new Date(body.savedAt as string)
    if (Number.isNaN(savedAt.getTime())) throw httpError(400, 'savedAt is not a valid date')
  }
  let progress = 0
  if (body.progress !== undefined) {
    if (typeof body.progress !== 'number' || Number.isNaN(body.progress)) {
      throw httpError(400, 'progress must be a number 0..1')
    }
    progress = Math.min(1, Math.max(0, body.progress))
  }
  let publishedAt: Date | undefined
  if (body.publishedAt !== undefined && body.publishedAt !== null) {
    publishedAt = new Date(body.publishedAt as string)
    if (Number.isNaN(publishedAt.getTime())) throw httpError(400, 'publishedAt is not a valid date')
  }
  return { workId: workId || null, state: state as ArticleSaveState, savedAt, progress, publishedAt }
}

// Exported for edition: same save path as Read Later, in-process.
export async function saveArticle(body: Record<string, unknown>): Promise<SaveResult> {
  const rawUrl = typeof body.url === 'string' ? body.url.trim() : ''
  const normalized = normalizeUrl(rawUrl)
  if (!normalized) throw httpError(400, 'Give an http(s) url to save')
  const opts = importOptions(body)

  const handleExisting = async (
    existing: NonNullable<Awaited<ReturnType<typeof findExistingArticle>>>,
    preExtracted: ExtractedArticle | null
  ): Promise<SaveResult> => {
    if (opts.workId && String(existing.work) !== opts.workId) {
      throw httpError(409, 'That url already has an article on a different work')
    }
    let keptExisting = false
    let upgraded = false
    if (hasSuppliedContent(body)) {
      const extracted = preExtracted ?? (await extractFromBody(body, normalized))
      const title =
        extracted.title ??
        (typeof body.title === 'string' ? body.title.trim() || null : null)
      if (isBetterExtraction(existing, extracted)) {
        upgraded = true
        // articleFields touches extraction fields only: highlights,
        // progress, position, savedAt, work, and piles stay as stored.
        await Article.updateOne(
          { _id: existing._id },
          articleFields(
            { ...extracted, title: title ?? existing.title ?? null },
            normalizeUrl(existing.url) ?? existing.url
          )
        )
        const workUpdates: Record<string, unknown> = {}
        if (title) workUpdates.name = title
        if (extracted.canonicalUrl) workUpdates.url = extracted.canonicalUrl
        // Never Work.summary: that field is John's own notes. The
        // excerpt stays on the Article record only, and an existing
        // summary he wrote is left alone.
        const authorIds = await authorIdsForByline(extracted.byline)
        if (authorIds.length) workUpdates.authors = authorIds
        if (Object.keys(workUpdates).length) {
          await Work.updateOne({ _id: existing.work }, workUpdates)
        }
        await applyDatedYear(existing.work, datedYear(extracted, opts.publishedAt, normalized))
      } else {
        keptExisting = true
        // Clean a legacy unnormalized dedupe key even when the body
        // is kept, so the next save matches exactly.
        const cleanUrl = normalizeUrl(existing.url)
        const cleanCanonical = normalizeUrl(existing.canonicalUrl)
        const clean: Record<string, unknown> = {}
        if (cleanUrl && cleanUrl !== existing.url) clean.url = cleanUrl
        if (cleanCanonical && cleanCanonical !== existing.canonicalUrl) {
          clean.canonicalUrl = cleanCanonical
        }
        if (Object.keys(clean).length) {
          await Article.updateOne({ _id: existing._id }, clean)
        }
      }
    }
    if (!hasSuppliedContent(body) || keptExisting) {
      await applyDatedYear(existing.work, datedYear(null, opts.publishedAt, normalized))
    }
    // Supplied-content saves (bookmarklet) preserve queue state and
    // saved date; explicit state/savedAt (edition, import) and bare
    // re-saves keep the resurrect behavior.
    const preserveState = hasSuppliedContent(body) && body.state === undefined
    const preserveSavedAt = hasSuppliedContent(body) && body.savedAt === undefined
    if (!preserveState && opts.state !== 'none') {
      await moveWorkToState(existing.work, opts.state)
    }
    const updated = await Article.findByIdAndUpdate(
      existing._id,
      {
        ...(preserveSavedAt ? {} : { savedAt: opts.savedAt }),
        ...(opts.publishedAt ? { publishedAt: opts.publishedAt } : {}),
      },
      { new: true }
    ).lean()
    const article = await serialize(updated as LeanArticle, await queuePiles(false), {
      full: true,
    })
    return {
      article,
      existed: true,
      keptExisting,
      upgraded,
      outcome: upgraded ? 'upgraded' : 'already-saved',
    }
  }

  let existing = await findExistingArticle([normalized])
  let preExtracted: ExtractedArticle | null = null
  if (!existing && hasSuppliedContent(body)) {
    // The page's canonical URL may name an existing article even
    // when the saved URL itself does not match it.
    preExtracted = await extractFromBody(body, normalized)
    if (preExtracted.canonicalUrl) {
      existing = await findExistingArticle([preExtracted.canonicalUrl])
    }
  }
  if (existing) return handleExisting(existing, preExtracted)

  const extracted = preExtracted ?? (await extractFromBody(body, normalized))
  if (extracted.canonicalUrl) {
    const byCanonical = await findExistingArticle([extracted.canonicalUrl])
    if (byCanonical) return handleExisting(byCanonical, extracted)
  }
  const hostname = new URL(normalized).hostname
  const title =
    extracted.title ??
    (typeof body.title === 'string' ? body.title.trim() || null : null) ??
    hostname
  const piles = await queuePiles(true)
  // No summary: Work.summary is John's own field, never generated.
  // The extracted excerpt lives on the Article record only.
  let work
  let createdWork = false
  if (opts.workId) {
    work = await Work.findById(opts.workId)
    if (!work) throw httpError(404, 'Work not found')
    const attached = await Article.findOne({ work: work._id }).lean()
    if (attached) throw httpError(409, 'That work already has an article')
    // Backfill only what the work lacks; never rename it or replace
    // authors John already set.
    const backfill: Record<string, unknown> = {}
    if (!work.url) backfill.url = extracted.canonicalUrl ?? normalized
    if (!work.outlet) { const o = outletForUrl(normalized, extracted.siteName); if (o) backfill.outlet = o }
    if (!work.authors?.length) {
      const authorIds = await authorIdsForByline(extracted.byline)
      if (authorIds.length) backfill.authors = authorIds
    }
    if (Object.keys(backfill).length) await Work.updateOne({ _id: work._id }, backfill)
    await applyDatedYear(work._id, datedYear(extracted, opts.publishedAt, normalized))
  } else {
    const dated = datedYear(extracted, opts.publishedAt, normalized)
    work = await Work.create({
      name: title,
      url: extracted.canonicalUrl ?? normalized,
      year: dated?.year,
      yearsSource: dated?.source,
      yearsBasis: dated?.basis,
      yearsCheckedAt: dated ? new Date() : undefined,
      authors: await authorIdsForByline(extracted.byline),
      outlet: outletForUrl(normalized, extracted.siteName) ?? undefined,
      piles: [],
    })
    createdWork = true
  }
  let article
  try {
    article = await Article.create({
      work: work._id,
      savedAt: opts.savedAt,
      publishedAt: opts.publishedAt,
      progress: opts.progress,
      ...articleFields({ ...extracted, title }, normalized),
    })
  } catch (e) {
    if (createdWork) await Work.deleteOne({ _id: work._id }).catch(() => {})
    throw e
  }
  if (opts.state !== 'none') await moveWorkToState(work._id, opts.state)
  const serialized = await serialize(article.toObject() as LeanArticle, piles, {
    full: true,
  })
  return { article: serialized, existed: false, keptExisting: false, upgraded: false, outcome: 'created' }
}

// POST /article {url} | {url, html} | {url, text, title?}
// Import form adds {workId?, state?, savedAt?, progress?}.
export const reqCreateArticle = async (req: Request, res: Response) => {
  const body = pickAllowed(req.body, [
    'url',
    'html',
    'text',
    'title',
    'workId',
    'state',
    'savedAt', 'publishedAt',
    'progress',
  ])
  const { article, existed, keptExisting, upgraded, outcome } = await saveArticle(body)
  scheduleTtsBufferCheck('article-save')
  if (existed) {
    // 200, not the router's 201: nothing was created.
    res.status(200).json({ data: { ...article, existed, keptExisting, upgraded, outcome } })
    return
  }
  return { ...article, existed, keptExisting, upgraded, outcome }
}

// --- Bookmarklet save token (scoped: save only, see utils/saveToken) ---

// POST /article/save-token — create or rotate. Plaintext returned
// once; rotation deletes the prior token, killing old bookmarklets.
export const reqCreateSaveToken = async () => {
  const plain = generateSaveToken()
  await ArticleSaveToken.deleteMany({})
  const doc = await ArticleSaveToken.create({
    tokenHash: hashSaveToken(plain),
    label: 'Bookmarklet',
  })
  return { token: plain, label: doc.label, createdAt: doc.createdAt }
}

// GET /article/save-token — status only, never hash or plaintext.
export const reqGetSaveToken = async () => {
  const doc = await ArticleSaveToken.findOne().lean()
  if (!doc) return { exists: false }
  return {
    exists: true,
    label: doc.label,
    createdAt: doc.createdAt,
    lastUsedAt: doc.lastUsedAt ?? null,
  }
}

// DELETE /article/save-token — revoke; every bookmarklet copy dies.
export const reqDeleteSaveToken = async () => {
  await ArticleSaveToken.deleteMany({})
  return { exists: false }
}

// POST /article/save — the public bookmarklet endpoint, mounted in
// server.ts before auth/requireXhr with its own CORS + rate limit.
// The scoped token header is the only credential; it can save an
// article and do nothing else. Responses are {ok, ...} JSON the
// bookmarklet reads cross-origin.
export const reqPublicSaveArticle = async (req: Request, res: Response) => {
  try {
    const doc = await ArticleSaveToken.findOne().lean()
    if (!verifySaveToken(req.get(SAVE_TOKEN_HEADER), doc?.tokenHash)) {
      res.status(401).json({ ok: false, message: 'Invalid save token' })
      return
    }
    const body = pickAllowed(req.body, ['url', 'html', 'text', 'title'])
    const { article, existed, keptExisting, upgraded, outcome } = await saveArticle(body)
    scheduleTtsBufferCheck('article-save')
    await ArticleSaveToken.updateOne(
      { _id: doc!._id },
      { lastUsedAt: new Date() }
    ).catch(() => {})
    res.status(existed ? 200 : 201).json({
      ok: true,
      title: article.title ?? article.workName ?? null,
      state: article.state ?? 'unread',
      existed,
      keptExisting,
      upgraded,
      outcome,
      articleId: String(article._id),
      readerPath: `/article/${article._id}`,
    })
  } catch (e) {
    const status =
      e && typeof e === 'object' && typeof (e as { status?: unknown }).status === 'number'
        ? (e as { status: number }).status
        : 500
    if (!process.env.VITEST) console.error('[POST /api/article/save]', e)
    res.status(status).json({
      ok: false,
      message: status === 500 ? 'Could not save the article' : (e as Error).message,
    })
  }
}

// GET /article?state=unread|archived|all (default unread)
// Queue list: no markdown, newest saved first.
// &audio=ready narrows to articles whose listening audio is fully
// rendered — with state=unread that is the listen playlist.
export const reqListArticles = async (req: Request) => {
  const state = typeof req.query.state === 'string' ? req.query.state : 'unread'
  if (!['unread', 'archived', 'all'].includes(state)) {
    throw httpError(400, 'state must be unread, archived, or all')
  }
  const audio = typeof req.query.audio === 'string' ? req.query.audio : null
  if (audio !== null && audio !== 'ready') {
    throw httpError(400, 'audio must be ready')
  }
  const piles = await queuePiles(false)
  let filter: Record<string, unknown> = {}
  if (state !== 'all') {
    const pileId = state === 'unread' ? piles.unreadId : piles.archivedId
    if (!pileId) return []
    const works = await Work.find({ piles: pileId }).select('_id').lean()
    filter = { work: { $in: works.map((w) => w._id) } }
  }
  if (audio === 'ready') filter['tts.status'] = 'ready'
  const articles = await Article.find(filter).sort({ savedAt: -1, _id: -1 }).lean()
  const serialized = await Promise.all(
    articles.map((a) => serialize(a as LeanArticle, piles, { full: false }))
  )
  // Queue rows show the author record (saved capitalization), same as
  // the reader; raw byline is the fallback. Batch: works, then authors.
  const works = await Work.find({
    _id: { $in: articles.map((a) => a.work) },
  })
    .select('authors')
    .lean()
  const authorIds = works.flatMap((w) => idStrings(w.authors))
  const authors = authorIds.length
    ? await Author.find({ _id: { $in: authorIds } }).select('name').lean()
    : []
  const authorById = new Map(authors.map((a) => [String(a._id), a]))
  const authorsByWork = new Map(
    works.map((w) => [
      String(w._id),
      idStrings(w.authors)
        .map((id) => authorById.get(id))
        .filter(Boolean)
        .map((a) => ({ _id: a!._id, name: a!.name })),
    ])
  )
  serialized.forEach((s, i) => {
    ;(s as Record<string, unknown>).workAuthors =
      authorsByWork.get(String(articles[i].work)) ?? []
  })
  return serialized
}

// GET /article/by-work/:workId — the article for a work, if any, so
// the Work page can link straight to the reader. Summary only (no
// markdown). No article is 200 {data:null}, not 404: most works have
// no article, and a 404 would toast on every Work page.
export const reqGetArticleByWork = async (req: Request) => {
  if (!isValidObjectId(req.params.workId)) return null
  const article = await Article.findOne({ work: req.params.workId }).lean()
  if (!article) return null
  const summary = await serialize(article as LeanArticle, await queuePiles(false), {
    full: false,
  })
  const { _id, title, url, state, wordCount, readingMinutes, fetchStatus, fetchError, progress, highlightCount } =
    summary as Record<string, unknown>
  return {
    _id, title, url, state, wordCount, readingMinutes,
    fetchStatus, fetchError, progress, highlightCount,
  }
}

// GET /article/:id — full text, derived state, the work's piles/ideas.
export const reqGetArticle = async (req: Request) => {
  const article = await getArticleOr404(req.params.id)
  return serialize(article, await queuePiles(false), { full: true })
}

// PUT /article/:id {state?, progress?, markdown?, title?, byline?}
// `state` moves the work between queue piles; it is never stored.
// `byline` is cleaned on write, same as extraction, so bad source
// capitalization cannot be saved through the API either.
export const reqUpdateArticle = async (req: Request) => {
  const article = await getArticleOr404(req.params.id)
  const body = pickAllowed(req.body, ['state', 'progress', 'markdown', 'title', 'publishedAt', 'byline'])
  const updates: Record<string, unknown> = {}

  if (body.state !== undefined) {
    if (body.state !== 'unread' && body.state !== 'archived') {
      throw httpError(400, 'state must be unread or archived')
    }
    await moveWorkToState(article.work, body.state)
    if (body.state === 'archived') await markEditionStoryRead(article)
  }
  let progressInput: number | null = null
  if (body.progress !== undefined) {
    if (typeof body.progress !== 'number' || Number.isNaN(body.progress)) {
      throw httpError(400, 'progress must be a number 0..1')
    }
    progressInput = Math.min(1, Math.max(0, body.progress))
  }
  if (body.markdown !== undefined) {
    if (typeof body.markdown !== 'string') {
      throw httpError(400, 'markdown must be a string')
    }
    // Ticker widgets are cleaned on write, same as extraction, so a
    // paste or import cannot save them through the API either.
    const markdown = cleanTickerWidgets(body.markdown)
    const wordCount = countWords(markdownToPlainText(markdown).text)
    updates.markdown = markdown
    updates.wordCount = wordCount
    updates.readingMinutes = readingMinutesFor(wordCount)
    updates.fetchStatus = 'ok'
    updates.fetchError = null
  }
  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || !body.title.trim()) {
      throw httpError(400, 'title must be a non-empty string')
    }
    updates.title = body.title.trim()
    await Work.updateOne({ _id: article.work }, { name: updates.title })
  }

  if (body.byline !== undefined) {
    if (body.byline !== null && typeof body.byline !== 'string') {
      throw httpError(400, 'byline must be a string or null')
    }
    updates.byline = cleanByline(body.byline as string | null)
  }
  if (body.publishedAt !== undefined) {
    const d = new Date(body.publishedAt as string)
    if (Number.isNaN(d.getTime())) throw httpError(400, 'publishedAt is not a valid date')
    updates.publishedAt = d
  }
  let updated = Object.keys(updates).length
    ? await Article.findByIdAndUpdate(article._id, updates, { new: true }).lean()
    : await Article.findById(article._id).lean()
  if (progressInput != null && updated) {
    // Legacy reading write (native Reader outbox, old web): apply
    // through the unified position so listening follows reading.
    // An echo of the current derived progress — opening the
    // article and flushing the restored spot — is not activity
    // and must not re-stamp over another device.
    const current = await currentArticlePosition(updated as LeanArticle)
    const isEcho =
      current && !current.derived && Math.abs(current.progress - progressInput) < 0.001
    if (!isEcho) {
      await applyArticlePosition(updated as LeanArticle, {
        source: 'read',
        updatedAt: Date.now(),
        progress: progressInput,
      })
      updated = await Article.findById(article._id).lean()
    }
  }
  if (updates.publishedAt) {
    await applyDatedYear(article.work, datedYear(null, updates.publishedAt as Date, article.url))
  }
  if (body.state !== undefined || body.markdown !== undefined) {
    scheduleTtsBufferCheck(
      body.state !== undefined ? 'archive-change' : 'article-update'
    )
  }
  return serialize(updated as LeanArticle, await queuePiles(false), { full: true })
}

// POST /article/:id/refetch — re-run extraction. On failure the old
// text/title stay; only fetchStatus/fetchError/fetchedAt change.
export const reqRefetchArticle = async (req: Request) => {
  const article = await getArticleOr404(req.params.id)
  await assertPublicUrl(article.url)
  const extracted = await fetchArticle(article.url)
  let updated
  if (extracted.status === 'failed') {
    updated = await Article.findByIdAndUpdate(
      article._id,
      { fetchStatus: 'failed', fetchError: extracted.error, fetchedAt: new Date() },
      { new: true }
    ).lean()
  } else {
    updated = await Article.findByIdAndUpdate(
      article._id,
      articleFields(extracted, article.url),
      { new: true }
    ).lean()
    const workUpdates: Record<string, unknown> = {}
    if (extracted.title) workUpdates.name = extracted.title
    if (extracted.canonicalUrl) workUpdates.url = extracted.canonicalUrl
    if (Object.keys(workUpdates).length) {
      await Work.updateOne({ _id: article.work }, workUpdates)
    }
    await applyDatedYear(article.work, datedYear(extracted, undefined, article.url))
  }
  scheduleTtsBufferCheck('article-refetch')
  return serialize(updated as LeanArticle, await queuePiles(false), { full: true })
}

// DELETE /article/:id — the article only. The work, its highlight
// notes, and its pile memberships (including Read Later) are kept:
// deleting the saved text must not delete the bibliographic record or
// the notes taken from it. Remove the work from piles by hand if the
// queue entry should go too.
export const reqDeleteArticle = async (req: Request) => {
  const article = await getArticleOr404(req.params.id)
  await Article.deleteOne({ _id: article._id })
  scheduleTtsBufferCheck('article-delete')
  return { deleted: true, _id: article._id }
}

const stringArray = (v: unknown, field: string): string[] => {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
    throw httpError(400, `${field} must be an array of strings`)
  }
  return v
}

const idArray = (v: unknown, field: string): string[] => {
  const ids = stringArray(v, field)
  if (ids.some((id) => !isValidObjectId(id))) {
    throw httpError(400, `${field} must contain valid ids`)
  }
  return ids
}

// POST /article/:id/highlight
// {text, prefix?, suffix?, take?, ideaIds?, newIdeaNames?, pileIds?,
//  newPileNames?} — a highlight is a Note on the work, so it shows up
// everywhere notes do. Re-highlighting the exact same text returns the
// existing highlight (200, existed:true) and changes nothing.
export const reqCreateHighlight = async (req: Request, res: Response) => {
  const article = await getArticleOr404(req.params.id)
  const body = pickAllowed(req.body, [
    'text', 'prefix', 'suffix', 'take',
    'ideaIds', 'newIdeaNames', 'pileIds', 'newPileNames',
  ])
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text) throw httpError(400, 'Highlight text is required')

  const existingNotes = await Note.find({
    _id: { $in: article.highlights.map((h) => h.note) },
  })
    .select('text')
    .lean()
  const existingTextById = new Map(
    existingNotes.map((n) => [String(n._id), n.text])
  )
  const existing = deriveHighlightTexts(
    article.highlights,
    existingTextById
  ).find((h) => h.text === text)
  if (existing) {
    res.status(200).json({ data: { highlight: existing, existed: true } })
    return
  }

  const ideaIds = new Set(idArray(body.ideaIds, 'ideaIds'))
  for (const name of stringArray(body.newIdeaNames, 'newIdeaNames')) {
    const idea = await findOrCreateIdea(name.trim())
    if (idea) ideaIds.add(String(idea._id))
  }
  const pileIds = new Set(idArray(body.pileIds, 'pileIds'))
  for (const name of stringArray(body.newPileNames, 'newPileNames')) {
    const pile = await findOrCreatePile(name.trim())
    if (pile) pileIds.add(String(pile._id))
  }

  const work = await Work.findById(article.work).select('authors year').lean()
  const note = await Note.create({
    text,
    work: article.work,
    authors: work?.authors ?? [],
    url: article.canonicalUrl ?? article.url,
    year: work?.year,
    take: typeof body.take === 'string' && body.take.trim() ? body.take.trim() : undefined,
    ideas: [...ideaIds],
    piles: [...pileIds],
  })
  // No text copy on the anchor (#623): the note above is canonical
  // and reads derive highlight text from it.
  const highlight = {
    _id: new Types.ObjectId(),
    note: note._id,
    prefix: typeof body.prefix === 'string' ? body.prefix : undefined,
    suffix: typeof body.suffix === 'string' ? body.suffix : undefined,
    createdAt: new Date(),
  }
  await Article.updateOne({ _id: article._id }, { $push: { highlights: highlight } })
  return { highlight: { ...highlight, text }, existed: false }
}

// DELETE /article/:id/highlight/:highlightId — removes the highlight
// anchor only; the note it created is kept. With ?deleteNote=1 (undo
// of a just-made, accidental highlight) that note is deleted too, via
// the shared entity delete so its nick/links/star cascade. The note
// deleted is always the highlight's own, never one named in the
// request. Note first, anchor second: if either step fails, a retry
// finishes the job (deleteEntity on a gone note is a no-op).
export const reqDeleteHighlight = async (req: Request) => {
  const article = await getArticleOr404(req.params.id)
  const highlight = article.highlights.find(
    (h) => String(h._id) === String(req.params.highlightId)
  )
  if (!highlight) throw httpError(404, 'Highlight not found')
  const noteToDelete = highlightNoteToDelete(
    req.query as Record<string, unknown>,
    highlight
  )
  let noteDeleted = false
  if (noteToDelete) {
    noteDeleted = await deleteEntity('note', noteToDelete)
  }
  await Article.updateOne(
    { _id: article._id },
    { $pull: { highlights: { _id: highlight._id } } }
  )
  return {
    deleted: true,
    highlightId: highlight._id,
    note: highlight.note,
    noteDeleted,
  }
}

