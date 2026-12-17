import { promises as fs } from 'fs'
import { isValidObjectId, Types } from 'mongoose'
import type { Request } from 'express'
import Article, { type ArticleDoc } from './article.model.js'
import {
  articleBodyText,
  deriveLegacyPosition,
  progressFromOffset,
  reanchorPosition,
  resolvePositionInput,
  secondsFromOffset,
  shouldApplyPosition,
  type ArticlePosition,
  type PositionInput,
  type PositionWord,
} from '../../utils/articlePosition.js'
import {
  readTtsChunkAlignment,
  ttsAlignmentPath,
  ttsConfig,
} from '../../utils/tts.js'

// Unified reading/listening position endpoints + the shared apply
// path every position write goes through (see
// utils/articlePosition.ts for the model).
//
//   GET /api/article/:id/position  current canonical position
//   PUT /api/article/:id/position  report read/listen activity
//
// PUT body: {source: 'read'|'listen', updatedAt?, charOffset?,
// anchorText?, progress?, positionSeconds?} — send whichever the
// client knows; the server resolves it to the canonical body
// offset and maintains the derived `progress` and
// `tts.positionSeconds`. updatedAt is the client's activity stamp
// (epoch ms or ISO; omitted = server now, 0 = age unknown, future
// stamps clamp to server now so clock skew cannot win forever).
// Latest stamp wins: a stale write is refused and the winning
// position returned with applied:false, so the caller adopts it on
// next open / next play instead of yanking anyone mid-session.
//
// Legacy writes keep working through the same path: PUT
// /article/:id {progress} (native Reader outbox, old web) and PUT
// /article/:id/tts/position {positionSeconds} (playlist, native
// player) are applied as read/listen activity stamped at arrival.
// They carry no client stamp, so a long-delayed replay can still
// land after newer activity; an echo of the current derived value
// (opening an article and flushing the restored spot) is ignored
// so merely opening never re-stamps and outranks another device.

type LeanArticle = ArticleDoc & { _id: Types.ObjectId }

const httpError = (status: number, message: string) =>
  Object.assign(new Error(message), { status })

async function getArticle(id: unknown): Promise<LeanArticle> {
  if (!isValidObjectId(id)) throw httpError(404, 'Article not found')
  const article = await Article.findById(id).lean()
  if (!article) throw httpError(404, 'Article not found')
  return article as LeanArticle
}

// Alignment words for conversion, from the on-disk cache: the full
// alignment when ready, else the ready chunks globalized (partial
// alignment covers the playable prefix; conversions past it fall
// back to fraction estimates). Cached in memory per render —
// position writes arrive every few seconds while reading/listening
// and the alignment file can be large. The cache key includes the
// chunk count so a growing render refreshes.
const wordsCache = new Map<string, PositionWord[] | null>()

export async function loadAlignmentWords(
  article: LeanArticle
): Promise<PositionWord[] | null> {
  const tts = article.tts
  if (!tts?.cacheKey) return null
  const chunkList = [...(tts.chunkList ?? [])].sort((a, b) => a.index - b.index)
  const cacheKey = `${article._id}:${tts.cacheKey}:${tts.status}:${chunkList.length}`
  const cached = wordsCache.get(cacheKey)
  if (cached !== undefined) return cached
  const config = ttsConfig()
  let words: PositionWord[] | null = null
  try {
    if (tts.status === 'ready') {
      const raw = await fs.readFile(
        ttsAlignmentPath(config, String(article._id), tts.cacheKey),
        'utf8'
      )
      const alignment = JSON.parse(raw)
      if (Array.isArray(alignment.words)) words = alignment.words
    } else if (chunkList.length) {
      const collected: PositionWord[] = []
      for (const chunk of chunkList) {
        const alignment = await readTtsChunkAlignment(
          config,
          String(article._id),
          tts.cacheKey,
          chunk.index
        )
        if (!alignment) continue
        for (const w of alignment.words) {
          collected.push({
            ...w,
            start: Math.round((w.start + chunk.startSeconds) * 1000) / 1000,
            end: Math.round((w.end + chunk.startSeconds) * 1000) / 1000,
            charStart: w.charStart + chunk.charStart,
            charEnd: w.charEnd + chunk.charStart,
          })
        }
      }
      if (collected.length) words = collected
    }
  } catch {
    words = null
  }
  // One entry per article is enough; drop its older renders.
  for (const key of [...wordsCache.keys()]) {
    if (key.startsWith(`${article._id}:`)) wordsCache.delete(key)
  }
  wordsCache.set(cacheKey, words)
  return words
}

function durationOf(article: LeanArticle): number | null {
  const tts = article.tts
  if (tts?.durationSeconds && tts.durationSeconds > 0) {
    return tts.durationSeconds
  }
  const chunkList = tts?.chunkList ?? []
  if (chunkList.length && tts?.chars) {
    // Estimate from the rendered prefix, same as the status payload.
    const last = chunkList[chunkList.length - 1]
    const renderedSeconds = last.startSeconds + last.durationSeconds
    const renderedChars = chunkList.reduce((sum, c) => sum + (c.chars ?? 0), 0)
    if (renderedChars > 0) return renderedSeconds * (tts.chars / renderedChars)
  }
  return null
}

export interface CurrentPosition extends ArticlePosition {
  progress: number
  positionSeconds: number | null
  // True when derived from legacy progress/positionSeconds rather
  // than a stored canonical position.
  derived: boolean
}

// The canonical position for an article, deriving it lazily from
// legacy fields when none is stored. Null when never started.
export async function currentArticlePosition(
  article: LeanArticle
): Promise<CurrentPosition | null> {
  const body = articleBodyText(article.markdown)
  if (!body.length) return null
  const stored = article.position
  if (stored) {
    const position = reanchorPosition(
      {
        charOffset: stored.charOffset,
        anchorText: stored.anchorText ?? '',
        source: stored.source,
        updatedAt: new Date(stored.updatedAt).getTime(),
      },
      body
    )
    return {
      ...position,
      progress: progressFromOffset(body, position.charOffset),
      positionSeconds: article.tts?.positionSeconds ?? null,
      derived: false,
    }
  }
  const words =
    (article.tts?.positionSeconds ?? 0) > 0
      ? await loadAlignmentWords(article)
      : null
  const derived = deriveLegacyPosition({
    body,
    progress: article.progress,
    positionSeconds: article.tts?.positionSeconds,
    positionUpdatedAt: article.tts?.positionUpdatedAt,
    words,
    durationSeconds: durationOf(article),
  })
  if (!derived) return null
  return {
    ...derived,
    progress: progressFromOffset(body, derived.charOffset),
    positionSeconds: article.tts?.positionSeconds ?? null,
    derived: true,
  }
}

export function serializePosition(position: CurrentPosition | null) {
  if (!position) return null
  return {
    charOffset: position.charOffset,
    anchorText: position.anchorText,
    source: position.source,
    updatedAt: new Date(position.updatedAt).toISOString(),
    progress: Math.round(position.progress * 10000) / 10000,
    positionSeconds: position.positionSeconds,
    derived: position.derived,
  }
}

// Apply one read/listen activity report. Returns the winning
// position and whether this write applied. The conditional update
// keeps two devices racing from letting the older stamp land last;
// the pre-check against the (possibly derived) current position
// covers legacy articles with no stored position to condition on.
export async function applyArticlePosition(
  article: LeanArticle,
  input: PositionInput
): Promise<{ position: CurrentPosition | null; applied: boolean }> {
  const body = articleBodyText(article.markdown)
  const current = await currentArticlePosition(article)
  if (!shouldApplyPosition(current, input.updatedAt)) {
    return { position: current, applied: false }
  }
  const words = await loadAlignmentWords(article)
  const resolved = resolvePositionInput(input, body, words, durationOf(article))
  const stamp = new Date(resolved.updatedAt)
  const set: Record<string, unknown> = {
    position: {
      charOffset: resolved.charOffset,
      anchorText: resolved.anchorText,
      source: resolved.source,
      updatedAt: stamp,
    },
    progress: resolved.progress,
  }
  if (resolved.positionSeconds != null) {
    set['tts.positionSeconds'] = resolved.positionSeconds
    set['tts.positionUpdatedAt'] = stamp
  }
  const result = await Article.updateOne(
    {
      _id: article._id,
      $or: [
        { position: null },
        { position: { $exists: false } },
        { 'position.updatedAt': { $lte: stamp } },
      ],
    },
    { $set: set }
  )
  if (result.matchedCount === 0) {
    const winner = await getArticle(article._id)
    return { position: await currentArticlePosition(winner), applied: false }
  }
  return {
    position: {
      charOffset: resolved.charOffset,
      anchorText: resolved.anchorText,
      source: resolved.source,
      updatedAt: resolved.updatedAt,
      progress: resolved.progress,
      positionSeconds:
        resolved.positionSeconds ?? article.tts?.positionSeconds ?? null,
      derived: false,
    },
    applied: true,
  }
}

// After a render completes, the exact seconds for the canonical
// offset become known (a reading position taken before any audio
// existed only had a fraction estimate, or none). Refresh the
// derived fields without re-stamping: rendering is not activity.
export async function refreshDerivedPositionAfterRender(
  articleId: string,
  words: PositionWord[],
  durationSeconds: number
): Promise<void> {
  const article = await Article.findById(articleId).lean()
  if (!article) return
  const current = await currentArticlePosition(article as LeanArticle)
  if (!current) return
  const body = articleBodyText(article.markdown)
  const seconds = secondsFromOffset(
    words,
    body,
    current.charOffset,
    durationSeconds
  )
  if (seconds == null) return
  await Article.updateOne(
    { _id: articleId },
    {
      $set: {
        'tts.positionSeconds': Math.round(seconds * 1000) / 1000,
        progress: Math.round(current.progress * 10000) / 10000,
      },
    }
  )
}

function parseStamp(value: unknown): number {
  if (value === undefined || value === null) return Date.now()
  const stamp =
    typeof value === 'number' ? value : new Date(value as string).getTime()
  if (typeof stamp !== 'number' || Number.isNaN(stamp) || stamp < 0) {
    throw httpError(400, 'updatedAt must be epoch ms or an ISO date')
  }
  // Future stamps clamp to server now: clock skew on one device
  // must not outrank every later position from another.
  return Math.min(stamp, Date.now())
}

const optionalNumber = (value: unknown, field: string): number | null => {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw httpError(400, `${field} must be a number`)
  }
  return value
}

// GET /article/:id/position
export const reqGetArticlePosition = async (req: Request) => {
  const article = await getArticle(req.params.id)
  return { position: serializePosition(await currentArticlePosition(article)) }
}

// PUT /article/:id/position — see header for the contract.
export const reqPutArticlePosition = async (req: Request) => {
  const article = await getArticle(req.params.id)
  const body = (req.body ?? {}) as Record<string, unknown>
  const source = body.source
  if (source !== 'read' && source !== 'listen') {
    throw httpError(400, "source must be 'read' or 'listen'")
  }
  const input: PositionInput = {
    source,
    updatedAt: parseStamp(body.updatedAt),
    charOffset: optionalNumber(body.charOffset, 'charOffset'),
    anchorText:
      typeof body.anchorText === 'string' ? body.anchorText.slice(0, 400) : null,
    progress: optionalNumber(body.progress, 'progress'),
    positionSeconds: optionalNumber(body.positionSeconds, 'positionSeconds'),
  }
  if (
    input.charOffset == null &&
    !input.anchorText &&
    input.progress == null &&
    input.positionSeconds == null
  ) {
    throw httpError(
      400,
      'Give one of charOffset, anchorText, progress, positionSeconds'
    )
  }
  const { position, applied } = await applyArticlePosition(article, input)
  return { position: serializePosition(position), applied }
}
