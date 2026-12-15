import { createReadStream, promises as fs } from 'fs'
import type { Request, Response } from 'express'
import Article from './article.model.js'
import { getArticleOr404, httpError } from './article.controllers.js'
import {
  renderTts,
  spokenTextForArticle,
  ttsAlignmentPath,
  ttsAudioPath,
  ttsCacheExists,
  ttsCacheKey,
  ttsConfig,
  writeTtsCache,
  type TtsConfig,
} from '../../utils/tts.js'

// Listening endpoints for a saved article. Same auth as the rest of
// the article router (session JWT cookie, or Bearer personal access
// token — see reqAuthenticate); mutating routes also need the
// X-Requested-With header (requireXhr), which both the web client
// (axios defaults) and the iOS APIClient already send.
//
//   GET  /api/article/:id/tts            status (poll while rendering)
//   POST /api/article/:id/tts            start render (idempotent)
//   GET  /api/article/:id/tts/alignment  word timings JSON
//   GET  /api/article/:id/tts/audio      audio, HTTP Range supported
//   PUT  /api/article/:id/tts/position   save resume position
//
// The audio URL is not public: web <audio> sends the cookie
// same-origin, iOS AVPlayer must be given the session cookies (see
// ArticleListenPlayer.swift, AVURLAssetHTTPCookiesKey).

type LeanArticle = Awaited<ReturnType<typeof getArticleOr404>>

function statusPayload(article: LeanArticle, config: TtsConfig) {
  const tts = article.tts
  const ready = tts?.status === 'ready'
  return {
    articleId: String(article._id),
    status: tts?.status ?? 'none',
    // What a render started now would produce, and what the cached
    // audio actually is. mock=true audio is placeholder tones.
    mode: config.mock ? 'mock' : 'live',
    mock: tts?.mock ?? config.mock,
    modelId: tts?.modelId ?? (config.mock ? null : config.modelId),
    voiceId: tts?.voiceId ?? (config.mock ? null : config.voiceId),
    chars: tts?.chars ?? null,
    chunks: tts?.chunks ?? null,
    durationSeconds: tts?.durationSeconds ?? null,
    estCostUsd: tts?.estCostUsd ?? null,
    error: tts?.error ?? null,
    requestedAt: tts?.requestedAt ?? null,
    renderedAt: tts?.renderedAt ?? null,
    positionSeconds: tts?.positionSeconds ?? 0,
    audioUrl: ready ? `/api/article/${article._id}/tts/audio` : null,
    alignmentUrl: ready ? `/api/article/${article._id}/tts/alignment` : null,
  }
}

export const reqGetArticleTts = async (req: Request) => {
  const article = await getArticleOr404(req.params.id)
  return statusPayload(article, ttsConfig())
}

// In-flight renders in this process, so a double-tap (or web + iOS at
// once) cannot start two paid renders of the same article. The DB
// status is the cross-restart record; a render orphaned by a restart
// sits in queued/rendering until the next POST, which re-kicks it
// when no in-flight entry exists.
const rendering = new Set<string>()

async function runRender(articleId: string): Promise<void> {
  if (rendering.has(articleId)) return
  rendering.add(articleId)
  const config = ttsConfig()
  try {
    const article = await Article.findById(articleId)
    if (!article) return
    await Article.updateOne(
      { _id: articleId },
      { $set: { 'tts.status': 'rendering', 'tts.error': null } }
    )
    const text = spokenTextForArticle(article)
    const result = await renderTts(text, config)
    await writeTtsCache(config, articleId, result)
    await Article.updateOne(
      { _id: articleId },
      {
        $set: {
          'tts.status': 'ready',
          'tts.mock': result.mock,
          'tts.modelId': result.modelId,
          'tts.voiceId': result.voiceId,
          'tts.outputFormat': result.outputFormat,
          'tts.chars': result.chars,
          'tts.chunks': result.chunks,
          'tts.durationSeconds': result.durationSeconds,
          'tts.estCostUsd': result.estCostUsd,
          'tts.cacheKey': result.cacheKey,
          'tts.audioFile': result.audioFile,
          'tts.contentType': result.contentType,
          'tts.error': null,
          'tts.renderedAt': new Date(),
        },
      }
    )
  } catch (e) {
    await Article.updateOne(
      { _id: articleId },
      {
        $set: {
          'tts.status': 'failed',
          'tts.error': e instanceof Error ? e.message : String(e),
        },
      }
    ).catch(() => {})
  } finally {
    rendering.delete(articleId)
  }
}

export const reqStartArticleTts = async (req: Request) => {
  const article = await getArticleOr404(req.params.id)
  const config = ttsConfig()
  const text = spokenTextForArticle(article)
  if (!text) throw httpError(400, 'Article has no speakable text yet')
  const cacheKey = ttsCacheKey(text, config)
  const force = req.body?.force === true
  const tts = article.tts

  // Idempotent: a ready render of exactly this text/voice/model is
  // served from cache and never re-billed. Changing the text, voice,
  // model, or adding the API key changes the key and re-renders.
  if (
    !force &&
    tts?.status === 'ready' &&
    tts.cacheKey === cacheKey &&
    tts.audioFile &&
    (await ttsCacheExists(config, String(article._id), cacheKey, tts.audioFile))
  ) {
    return statusPayload(article, config)
  }
  if (!force && rendering.has(String(article._id))) {
    return statusPayload(article, config)
  }

  await Article.updateOne(
    { _id: article._id },
    {
      $set: {
        'tts.status': 'queued',
        'tts.mock': config.mock,
        'tts.error': null,
        'tts.requestedAt': new Date(),
      },
      $setOnInsert: { 'tts.positionSeconds': 0 },
    },
    { upsert: false }
  )
  // Fire and forget: clients poll GET .../tts. Errors land in
  // tts.status/tts.error, never as an unhandled rejection.
  void runRender(String(article._id))
  const fresh = await getArticleOr404(req.params.id)
  return statusPayload(fresh, config)
}

async function readyCacheOr404(article: LeanArticle) {
  const config = ttsConfig()
  const tts = article.tts
  if (tts?.status !== 'ready' || !tts.cacheKey || !tts.audioFile) {
    throw httpError(404, 'No rendered audio for this article yet')
  }
  return { config, tts }
}

export const reqGetArticleTtsAlignment = async (req: Request, res: Response) => {
  const article = await getArticleOr404(req.params.id)
  const { config, tts } = await readyCacheOr404(article)
  const file = ttsAlignmentPath(config, String(article._id), tts.cacheKey as string)
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch {
    throw httpError(404, 'Alignment cache file is missing; render again')
  }
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'private, no-transform')
  res.send(raw)
}

// Audio with HTTP Range support — AVPlayer requires 206 responses to
// seek/stream, and web <audio> uses them too.
export const reqGetArticleTtsAudio = async (req: Request, res: Response) => {
  const article = await getArticleOr404(req.params.id)
  const { config, tts } = await readyCacheOr404(article)
  const file = ttsAudioPath(
    config,
    String(article._id),
    tts.cacheKey as string,
    tts.audioFile as string
  )
  let size: number
  try {
    size = (await fs.stat(file)).size
  } catch {
    throw httpError(404, 'Audio cache file is missing; render again')
  }
  res.setHeader('Content-Type', tts.contentType ?? 'audio/wav')
  res.setHeader('Accept-Ranges', 'bytes')
  // no-transform keeps the compression middleware off the audio, which
  // would otherwise break Range byte offsets.
  res.setHeader('Cache-Control', 'private, no-transform')

  const range = req.headers.range
  const match = typeof range === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null
  if (range && !match) {
    res.setHeader('Content-Range', `bytes */${size}`)
    res.status(416).json({ message: 'Invalid Range header' })
    return
  }
  if (match) {
    let start: number
    let end: number
    if (match[1] === '' && match[2] === '') {
      res.setHeader('Content-Range', `bytes */${size}`)
      res.status(416).json({ message: 'Invalid Range header' })
      return
    } else if (match[1] === '') {
      // Suffix range: last N bytes.
      const suffix = Number(match[2])
      if (suffix <= 0) {
        res.setHeader('Content-Range', `bytes */${size}`)
        res.status(416).json({ message: 'Invalid Range header' })
        return
      }
      start = Math.max(0, size - suffix)
      end = size - 1
    } else {
      start = Number(match[1])
      end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
    }
    if (start >= size || end < start) {
      res.setHeader('Content-Range', `bytes */${size}`)
      res.status(416).json({ message: 'Range not satisfiable' })
      return
    }
    res.status(206)
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
    res.setHeader('Content-Length', String(end - start + 1))
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    // Flush now: asyncWrapper would otherwise see no headers sent
    // when this handler returns and JSON-wrap the response.
    res.flushHeaders()
    createReadStream(file, { start, end }).pipe(res)
    return
  }
  res.status(200)
  res.setHeader('Content-Length', String(size))
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  res.flushHeaders()
  createReadStream(file).pipe(res)
}

export const reqPutArticleTtsPosition = async (req: Request) => {
  const article = await getArticleOr404(req.params.id)
  const position = req.body?.positionSeconds
  if (typeof position !== 'number' || Number.isNaN(position) || position < 0) {
    throw httpError(400, 'positionSeconds must be a non-negative number')
  }
  const duration = article.tts?.durationSeconds
  const clamped = duration ? Math.min(position, duration) : position
  await Article.updateOne(
    { _id: article._id },
    {
      $set: {
        'tts.positionSeconds': Math.round(clamped * 1000) / 1000,
        'tts.positionUpdatedAt': new Date(),
      },
    }
  )
  const fresh = await getArticleOr404(req.params.id)
  return statusPayload(fresh, ttsConfig())
}
