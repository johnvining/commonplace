import { createReadStream, promises as fs } from 'fs'
import type { Request, Response } from 'express'
import Article from './article.model.js'
import Work from '../work/work.model.js'
import { Auth as Author } from '../auth/auth.model.js'
import Pile from '../pile/pile.model.js'
import {
  getArticleOr404,
  httpError,
  READ_LATER_PILE,
} from './article.controllers.js'
import {
  autoPrepareEnabled,
  chunkTextForSpeech,
  selectAutoPrepare,
  deleteTtsChunkCache,
  readTtsChunkAlignment,
  readTtsChunkCache,
  renderTts,
  selectTtsVoice,
  spokenTextForArticle,
  spokenTextWithImageDescriptions,
  type SpokenText,
  ttsAlignmentPath,
  ttsAudioPath,
  ttsCacheExists,
  ttsCacheKey,
  ttsChunkAudioFile,
  ttsChunkAudioPath,
  ttsConfig,
  ttsIntroText,
  ttsVoiceName,
  writeTtsCache,
  writeTtsChunkCache,
  type TtsChunkInfo,
  type TtsConfig,
} from '../../utils/tts.js'
import { resolveImageDescriptions } from '../../utils/ttsImages.js'
import {
  applyArticlePosition,
  currentArticlePosition,
  refreshDerivedPositionAfterRender,
} from './articlePosition.controllers.js'

// Listening endpoints for a saved article. Same auth as the rest of
// the article router (session JWT cookie, or Bearer personal access
// token — see reqAuthenticate); mutating routes also need the
// X-Requested-With header (requireXhr), which both the web client
// (axios defaults) and the iOS APIClient already send.
//
//   GET  /api/article/:id/tts            status (poll while rendering)
//   POST /api/article/:id/tts            start render (idempotent)
//   GET  /api/article/:id/tts/alignment  word timings JSON (partial
//                                        while rendering: words for
//                                        the chunks ready so far)
//   GET  /api/article/:id/tts/audio      full audio when ready, Range
//   GET  /api/article/:id/tts/chunks/:i/audio
//                                        one chunk's audio, Range;
//                                        playable as soon as that
//                                        chunk is ready, while later
//                                        chunks still render
//   PUT  /api/article/:id/tts/position   save resume position
//
// Progressive playback: the first chunk is small (~1,500 chars), so
// clients can start playing seconds after Listen while the rest
// renders. Status carries chunkList (ready chunks with global
// startSeconds/durationSeconds + audioUrl), chunksReady/chunksTotal,
// renderedSeconds (the playable frontier) and estDurationSeconds.
// Legacy ready renders (pre-progressive, stitched file only) have an
// empty chunkList and keep playing via /audio + /alignment; they are
// never re-rendered for chunking's sake.
//
// The audio URL is not public: web <audio> sends the cookie
// same-origin, iOS AVPlayer must be given the session cookies (see
// ArticleListenPlayer.swift, AVURLAssetHTTPCookiesKey).

type LeanArticle = Awaited<ReturnType<typeof getArticleOr404>>

function statusPayload(article: LeanArticle, config: TtsConfig) {
  const tts = article.tts
  const ready = tts?.status === 'ready'
  const chunkList = [...(tts?.chunkList ?? [])].sort((a, b) => a.index - b.index)
  const renderedSeconds = chunkList.length
    ? Math.round(
        (chunkList[chunkList.length - 1].startSeconds +
          chunkList[chunkList.length - 1].durationSeconds) *
          100
      ) / 100
    : ready
      ? (tts?.durationSeconds ?? null)
      : null
  const renderedChars = chunkList.reduce((sum, c) => sum + (c.chars ?? 0), 0)
  const estDurationSeconds = ready
    ? (tts?.durationSeconds ?? null)
    : renderedSeconds && renderedChars > 0 && tts?.chars
      ? Math.round(renderedSeconds * (tts.chars / renderedChars) * 100) / 100
      : null
  return {
    articleId: String(article._id),
    status: tts?.status ?? 'none',
    // What a render started now would produce, and what the cached
    // audio actually is. mock=true audio is placeholder tones.
    mode: config.mock ? 'mock' : 'live',
    // apply_text_normalization a new render would send ElevenLabs
    // ('off' by default; TTS_ELEVENLABS_NORMALIZE=auto re-enables).
    elevenLabsNormalize: config.elevenLabsNormalize,
    mock: tts?.mock ?? config.mock,
    modelId: tts?.modelId ?? (config.mock ? null : config.modelId),
    voiceId: tts?.voiceId ?? null,
    voiceName: tts?.voiceName ?? ttsVoiceName(tts?.voiceId),
    voiceAge: tts?.voiceAge ?? null,
    authorGender: tts?.authorGender ?? null,
    voiceBasis: tts?.voiceBasis ?? null,
    authorAge: tts?.authorAge ?? null,
    ageBasis: tts?.ageBasis ?? null,
    introText: tts?.introText ?? null,
    chars: tts?.chars ?? null,
    chunks: tts?.chunks ?? null,
    chunksTotal: tts?.chunks ?? null,
    chunksReady: chunkList.length,
    chunkList: chunkList.map((c) => ({
      index: c.index,
      chars: c.chars,
      charStart: c.charStart,
      startSeconds: c.startSeconds,
      durationSeconds: c.durationSeconds,
      audioUrl: `/api/article/${article._id}/tts/chunks/${c.index}/audio`,
    })),
    renderedSeconds,
    estDurationSeconds,
    durationSeconds: tts?.durationSeconds ?? null,
    estCostUsd: tts?.estCostUsd ?? null,
    error: tts?.error ?? null,
    requestedAt: tts?.requestedAt ?? null,
    renderedAt: tts?.renderedAt ?? null,
    positionSeconds: tts?.positionSeconds ?? 0,
    audioUrl: ready ? `/api/article/${article._id}/tts/audio` : null,
    alignmentUrl:
      ready || chunkList.length
        ? `/api/article/${article._id}/tts/alignment`
        : null,
  }
}

// The config for one article's render: base config with this
// article's voice, plus the spoken intro for a new render. A stored
// voiceId (audio already generated, or a render already started)
// always wins, so existing audio is never re-rendered just because
// voice selection shipped, and every chunk of the article is
// synthesized by the same person. Otherwise the voice is picked
// now — random across articles, gender- and age-matched to the
// first author on the work when inferable/on record, seeded by
// article id so retries and restarts pick the same voice. Author
// data comes from the Work's author records, falling back to the
// extracted byline for the name.
async function configForArticle(article: {
  _id: unknown
  work?: unknown
  byline?: string | null
  publishedAt?: Date | null
  tts?: {
    voiceId?: string
    voiceName?: string
    voiceAge?: number
    authorGender?: string
    voiceBasis?: string
    authorAge?: number
    ageBasis?: string
    introText?: string
  }
}) {
  const base = ttsConfig()
  let authorNames: Array<string | null | undefined> = []
  let firstAuthor: {
    name?: string
    birth_year?: number
    death_year?: number
  } | null = null
  let workYear: number | null = null
  let workYearSource: string | null = null
  if (article.work) {
    const work = await Work.findById(article.work)
      .select('authors year yearsSource')
      .lean()
    workYear = work?.year ?? null
    workYearSource = work?.yearsSource ?? null
    const authorIds = (work?.authors ?? []).map((id) => String(id))
    if (authorIds.length) {
      const authors = await Author.find({ _id: { $in: authorIds } })
        .select('name birth_year death_year')
        .lean()
      const byId = new Map(authors.map((a) => [String(a._id), a]))
      const ordered = authorIds
        .map((id) => byId.get(id))
        .filter(Boolean) as typeof authors
      authorNames = ordered.map((a) => a.name)
      firstAuthor = ordered[0] ?? null
    }
  }
  if (!authorNames.some(Boolean) && article.byline) {
    authorNames = [article.byline]
  }
  // Intro: author + publishing date, only what is on record. The
  // article's publishedAt wins; a work year is used only when it is
  // not an AI-filled guess.
  const intro = ttsIntroText({
    authorName: firstAuthor?.name ?? authorNames.find(Boolean) ?? null,
    publishedAt: article.publishedAt ?? null,
    publicationYear: workYearSource === 'ai' ? null : workYear,
  })
  if (article.tts?.voiceId) {
    return {
      config: { ...base, voiceId: article.tts.voiceId },
      voiceName: article.tts.voiceName ?? ttsVoiceName(article.tts.voiceId),
      voiceAge: article.tts.voiceAge ?? null,
      authorGender: article.tts.authorGender ?? null,
      voiceBasis: article.tts.voiceBasis ?? 'stored',
      authorAge: article.tts.authorAge ?? null,
      ageBasis: article.tts.ageBasis ?? 'stored',
      intro,
    }
  }
  const choice = selectTtsVoice(String(article._id), authorNames, process.env, {
    birthYear: firstAuthor?.birth_year ?? null,
    deathYear: firstAuthor?.death_year ?? null,
    publicationYear:
      article.publishedAt?.getUTCFullYear() ?? workYear,
  })
  return {
    config: { ...base, voiceId: choice.voiceId },
    voiceName: choice.voiceName,
    voiceAge: choice.voiceAge,
    authorGender: choice.authorGender,
    voiceBasis: choice.basis,
    authorAge: choice.authorAge,
    ageBasis: choice.ageBasis,
    intro,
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

async function runRender(
  articleId: string,
  force = false,
  prepared?: SpokenText
): Promise<void> {
  if (rendering.has(articleId)) return
  rendering.add(articleId)
  try {
    const article = await Article.findById(articleId)
    if (!article) return
    const { config, voiceName, voiceAge, authorGender, voiceBasis, authorAge, ageBasis } =
      await configForArticle(article)
    // Manual renders pass text with image descriptions already
    // resolved (and cached) by kickRender; auto-prepare renders
    // plain text and never calls the vision LLM.
    const spoken = prepared ?? spokenTextWithImageDescriptions(article)
    const text = spoken.text
    const chunks = chunkTextForSpeech(text)
    const cacheKey = ttsCacheKey(text, config)
    if (force) {
      await deleteTtsChunkCache(config, articleId, cacheKey, chunks.length)
    }
    // Publish render shape upfront so clients polling status know
    // the chunk total and can fetch chunk audio as chunks land.
    // A retry of the same cacheKey keeps the previous chunkList
    // (those chunks are reused, never re-billed); a different key
    // (text/voice/model/mock changed) starts the list over.
    const sameKey = !force && article.tts?.cacheKey === cacheKey
    await Article.updateOne(
      { _id: articleId },
      {
        $set: {
          'tts.status': 'rendering',
          'tts.error': null,
          'tts.mock': config.mock,
          'tts.modelId': config.mock ? null : config.modelId,
          'tts.voiceId': config.mock ? null : config.voiceId,
          'tts.voiceName': config.mock ? null : voiceName,
          'tts.voiceAge': config.mock ? null : voiceAge,
          'tts.authorGender': authorGender,
          'tts.voiceBasis': voiceBasis,
          'tts.authorAge': authorAge,
          'tts.ageBasis': ageBasis,
          'tts.introText': spoken.introText,
          'tts.outputFormat': config.mock ? 'mock' : config.outputFormat,
          'tts.chars': text.length,
          'tts.chunks': chunks.length,
          'tts.cacheKey': cacheKey,
          'tts.audioFile':
            config.mock || config.outputFormat.startsWith('pcm_')
              ? 'audio.wav'
              : 'audio.mp3',
          'tts.contentType':
            config.mock || config.outputFormat.startsWith('pcm_')
              ? 'audio/wav'
              : 'audio/mpeg',
          ...(sameKey ? {} : { 'tts.chunkList': [] }),
        },
      }
    )
    const readyChunks: TtsChunkInfo[] = []
    const result = await renderTts(text, config, {
      // Intro words are non-body like image descriptions: marked so
      // highlight-as-it-reads never maps them onto the article page.
      imageDescriptionTexts: [
        ...(spoken.introText ? [spoken.introText] : []),
        ...spoken.imageDescriptionTexts,
      ],
      reuseChunk: force
        ? undefined
        : (index, chunkText) =>
            readTtsChunkCache(config, articleId, cacheKey, index, chunkText),
      onChunk: async (chunk) => {
        if (!chunk.reused) {
          await writeTtsChunkCache(
            config,
            articleId,
            cacheKey,
            chunk,
            chunks[chunk.info.index]
          )
        }
        readyChunks.push(chunk.info)
        // Publish before the next chunk starts synthesizing: this
        // is the moment the chunk becomes playable.
        await Article.updateOne(
          { _id: articleId },
          { $set: { 'tts.chunkList': [...readyChunks] } }
        )
      },
    })
    await writeTtsCache(config, articleId, result)
    await Article.updateOne(
      { _id: articleId },
      {
        $set: {
          'tts.status': 'ready',
          'tts.mock': result.mock,
          'tts.modelId': result.modelId,
          'tts.voiceId': result.voiceId,
          'tts.voiceName': result.mock ? null : voiceName,
          'tts.voiceAge': result.mock ? null : voiceAge,
          'tts.authorGender': authorGender,
          'tts.voiceBasis': voiceBasis,
          'tts.authorAge': authorAge,
          'tts.ageBasis': ageBasis,
          'tts.introText': spoken.introText,
          'tts.outputFormat': result.outputFormat,
          'tts.chars': result.chars,
          'tts.chunks': result.chunks,
          'tts.chunkList': readyChunks,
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
    // Exact alignment is known now: point the derived listening
    // seconds at the canonical reading/listening spot, so a first
    // play after reading ahead starts where reading stopped.
    await refreshDerivedPositionAfterRender(
      articleId,
      result.alignment.words,
      result.durationSeconds
    ).catch(() => {})
  } catch (e) {
    // Failed mid-render: chunkList already published stays, so the
    // rendered prefix remains playable and a retry reuses it. The
    // stored error is the plain client message (provider detail is
    // logged in utils/tts.ts); 'failed' is retryable — the next
    // Listen/Prepare POST re-kicks the render and reuses chunks.
    console.error(`[tts] render failed for article ${articleId}`, e)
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
    // Render complete/fail is a buffer trigger: a finished buffer
    // article may need the next one prepared, and a failed one is
    // skipped for the next candidate (never auto-retried itself).
    void ensureTtsBuffer('render-finished')
  }
}

// Start a render if one is needed. Shared by the manual endpoint
// and the auto-prepare buffer. Idempotent: a ready render of
// exactly this text/voice/model is served from cache and never
// re-billed; changing the text, voice, model, or adding the API
// key changes the key and re-renders.
//
// Manual renders (Listen/Prepare) first resolve image descriptions:
// cached ones are free, missing ones go to the vision LLM and are
// persisted on the article before the cache-key check, so a ready
// pre-feature render re-renders once with descriptions on the next
// manual Listen — and only then. Auto-prepare never resolves
// descriptions (no background LLM spend) and renders plain text.
// Mock renders skip descriptions too: no LLM spend for placeholder
// audio.
async function kickRender(
  articleId: string,
  force = false,
  manual = false
): Promise<boolean> {
  const article = await getArticleOr404(articleId)
  const { config, voiceName, voiceAge, authorGender, voiceBasis, authorAge, ageBasis, intro } =
    await configForArticle(article)
  let descriptions: Map<string, string> | undefined
  let spoken = spokenTextWithImageDescriptions(article)
  if (!spoken.text) return false
  if (manual && !config.mock) {
    const { descriptions: resolved, newEntries } =
      await resolveImageDescriptions(
      article.markdown ?? '',
      article.tts?.imageDescriptions
    )
    if (newEntries.length) {
      await Article.updateOne(
        { _id: article._id },
        { $push: { 'tts.imageDescriptions': { $each: newEntries } } }
      )
    }
    if (resolved.size) {
      descriptions = resolved
      spoken = spokenTextWithImageDescriptions(article, resolved)
    }
  }
  const cacheKey = ttsCacheKey(spoken.text, config)
  // A ready render may carry the spoken intro (new renders) or not
  // (audio prepared before intros existed); either key counts as
  // ready, so neither kind is ever re-rendered on Listen/Prepare.
  const introSpoken = intro
    ? spokenTextWithImageDescriptions({ ...article, intro }, descriptions)
    : null
  const introCacheKey = introSpoken
    ? ttsCacheKey(introSpoken.text, config)
    : null
  const tts = article.tts
  if (
    !force &&
    tts?.status === 'ready' &&
    (tts.cacheKey === cacheKey || tts.cacheKey === introCacheKey) &&
    tts.audioFile &&
    tts.cacheKey &&
    (await ttsCacheExists(config, String(article._id), tts.cacheKey, tts.audioFile))
  ) {
    return false
  }
  if (!force && rendering.has(String(article._id))) {
    return false
  }
  // New renders open with the spoken intro. The ready check above
  // deliberately used the intro-less text, so audio prepared before
  // intros existed stays ready and playable (playlist included) and
  // is never re-rendered just to add the intro; only a fresh render
  // (or an explicit force) gets one.
  if (introSpoken) spoken = introSpoken
  await Article.updateOne(
    { _id: article._id },
    {
      $set: {
        'tts.status': 'queued',
        'tts.mock': config.mock,
        'tts.voiceId': config.mock ? null : config.voiceId,
        'tts.voiceName': config.mock ? null : voiceName,
        'tts.voiceAge': config.mock ? null : voiceAge,
        'tts.authorGender': authorGender,
        'tts.voiceBasis': voiceBasis,
        'tts.authorAge': authorAge,
        'tts.ageBasis': ageBasis,
        'tts.error': null,
        'tts.requestedAt': new Date(),
      },
      $setOnInsert: { 'tts.positionSeconds': 0 },
    },
    { upsert: false }
  )
  // Fire and forget: clients poll GET .../tts. Errors land in
  // tts.status/tts.error, never as an unhandled rejection.
  void runRender(String(article._id), force, spoken)
  return true
}

export const reqStartArticleTts = async (req: Request) => {
  const article = await getArticleOr404(req.params.id)
  if (!spokenTextForArticle(article)) {
    throw httpError(400, 'Article has no speakable text yet')
  }
  await kickRender(String(article._id), req.body?.force === true, true)
  const fresh = await getArticleOr404(req.params.id)
  return statusPayload(fresh, ttsConfig())
}

// ---------------------------------------------------- auto-prepare
// Buffer rule (John, Dec 15 2026): always have 1-2 top unread
// articles prepared, totalling ~30 min. Supersedes strict
// on-demand-only; manual Listen/Prepare is unchanged and manual
// prepares beyond the buffer are untouched. Triggers are
// event-driven: server startup, article save, archive/unarchive
// (and markdown/refetch updates), render complete/fail. No periodic
// check: every state change that can open a buffer slot goes
// through one of those paths in this process. (Hand-editing piles
// in the generic pile UI is the one uncovered path; the next save,
// archive, render, or restart re-checks.) Kill switch:
// TTS_AUTO_PREPARE=0. Mock mode renders mock audio, labelled, $0.
let bufferCheckRunning = false
let bufferCheckPending = false

export async function ensureTtsBuffer(reason: string): Promise<void> {
  if (!autoPrepareEnabled()) return
  if (bufferCheckRunning) {
    bufferCheckPending = true
    return
  }
  bufferCheckRunning = true
  try {
    do {
      bufferCheckPending = false
      const pile = await Pile.findOne({ name: READ_LATER_PILE })
        .select('_id')
        .lean()
      if (!pile) return
      const works = await Work.find({ piles: pile._id }).select('_id').lean()
      if (!works.length) return
      // Same order the list shows: newest saved first. Selection
      // only needs summaries; full text loads per started render.
      const articles = await Article.find({
        work: { $in: works.map((w) => w._id) },
      })
        .sort({ savedAt: -1, _id: -1 })
        .limit(50)
        .select('title fetchStatus wordCount readingMinutes tts')
        .lean()
      const candidates = articles.map((a) => {
        const chunkList = a.tts?.chunkList ?? []
        const renderedSeconds = chunkList.length
          ? chunkList[chunkList.length - 1].startSeconds +
            chunkList[chunkList.length - 1].durationSeconds
          : null
        const renderedChars = chunkList.reduce(
          (sum, c) => sum + (c.chars ?? 0),
          0
        )
        return {
          id: String(a._id),
          status: a.tts?.status ?? 'none',
          fetchStatus: a.fetchStatus,
          wordCount: a.wordCount,
          readingMinutes: a.readingMinutes,
          chars: a.tts?.chars ?? null,
          durationSeconds: a.tts?.durationSeconds ?? null,
          estDurationSeconds:
            renderedSeconds && renderedChars > 0 && a.tts?.chars
              ? renderedSeconds * (a.tts.chars / renderedChars)
              : null,
        }
      })
      const toStart = selectAutoPrepare(candidates)
      for (const id of toStart) {
        const started = await kickRender(id).catch(() => false)
        if (started) {
          const article = articles.find((a) => String(a._id) === id)
          console.log(
            `[tts auto-prepare] ${reason}: started ${id}` +
              (article?.title ? ` "${article.title}"` : '')
          )
        }
      }
    } while (bufferCheckPending)
  } catch (e) {
    // Buffer maintenance must never break the triggering request.
    console.error('[tts auto-prepare] check failed', e)
  } finally {
    bufferCheckRunning = false
  }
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
  const config = ttsConfig()
  const tts = article.tts
  if (!tts?.cacheKey) {
    throw httpError(404, 'No rendered audio for this article yet')
  }
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'private, no-transform')
  if (tts.status === 'ready') {
    const file = ttsAlignmentPath(config, String(article._id), tts.cacheKey)
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch {
      throw httpError(404, 'Alignment cache file is missing; render again')
    }
    // Full alignment, plus progressive bookkeeping fields.
    const alignment = JSON.parse(raw)
    res.send(
      JSON.stringify({
        ...alignment,
        complete: true,
        chunksReady: tts.chunkList?.length ?? tts.chunks ?? null,
        chunksTotal: tts.chunks ?? null,
      })
    )
    return
  }
  // Rendering/failed with some chunks ready: accumulated alignment
  // for the playable prefix. Words are global (chunk start added).
  const chunkList = [...(tts.chunkList ?? [])].sort((a, b) => a.index - b.index)
  if (!chunkList.length) {
    throw httpError(404, 'No rendered audio for this article yet')
  }
  const words = []
  let spokenText: string | undefined
  let imageDescriptionRanges: unknown
  for (const chunk of chunkList) {
    const alignment = await readTtsChunkAlignment(
      config,
      String(article._id),
      tts.cacheKey,
      chunk.index
    )
    if (!alignment) continue
    spokenText ??= alignment.spokenText
    imageDescriptionRanges ??= alignment.imageDescriptionRanges
    for (const w of alignment.words) {
      words.push({
        ...w,
        start: Math.round((w.start + chunk.startSeconds) * 1000) / 1000,
        end: Math.round((w.end + chunk.startSeconds) * 1000) / 1000,
        charStart: w.charStart + chunk.charStart,
        charEnd: w.charEnd + chunk.charStart,
      })
    }
  }
  const last = chunkList[chunkList.length - 1]
  res.send(
    JSON.stringify({
      duration:
        Math.round((last.startSeconds + last.durationSeconds) * 100) / 100,
      mock: tts.mock ?? config.mock,
      // v2 payload fields when the chunk cache carries them;
      // absent on pre-v2 renders (old clients ignore either way).
      ...(spokenText !== undefined ? { spokenText } : {}),
      ...(imageDescriptionRanges !== undefined
        ? { imageDescriptionRanges }
        : {}),
      words,
      complete: false,
      chunksReady: chunkList.length,
      chunksTotal: tts.chunks ?? null,
    })
  )
}

// Audio with HTTP Range support — AVPlayer requires 206 responses to
// seek/stream, and web <audio> uses them too.
async function serveAudioFile(
  req: Request,
  res: Response,
  file: string,
  contentType: string
) {
  let size: number
  try {
    size = (await fs.stat(file)).size
  } catch {
    throw httpError(404, 'Audio cache file is missing; render again')
  }
  res.setHeader('Content-Type', contentType)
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

export const reqGetArticleTtsAudio = async (req: Request, res: Response) => {
  const article = await getArticleOr404(req.params.id)
  const { config, tts } = await readyCacheOr404(article)
  const file = ttsAudioPath(
    config,
    String(article._id),
    tts.cacheKey as string,
    tts.audioFile as string
  )
  await serveAudioFile(req, res, file, tts.contentType ?? 'audio/wav')
}

// One chunk's audio, playable while later chunks still render (and
// after a mid-render failure, for the rendered prefix). Only chunks
// published in chunkList are served.
export const reqGetArticleTtsChunkAudio = async (req: Request, res: Response) => {
  const article = await getArticleOr404(req.params.id)
  const config = ttsConfig()
  const tts = article.tts
  const index = Number(req.params.index)
  if (
    !tts?.cacheKey ||
    !Number.isInteger(index) ||
    index < 0 ||
    !(tts.chunkList ?? []).some((c) => c.index === index)
  ) {
    throw httpError(404, 'That audio chunk is not ready yet')
  }
  // Chunk file extension follows the render's own format, not the
  // current env, so a format change cannot orphan ready chunks.
  const renderConfig = {
    ...config,
    mock: tts.mock ?? config.mock,
    outputFormat: tts.outputFormat ?? config.outputFormat,
  }
  const file = ttsChunkAudioPath(
    renderConfig,
    String(article._id),
    tts.cacheKey,
    index
  )
  const contentType =
    ttsChunkAudioFile(renderConfig) === 'chunk.mp3'
      ? 'audio/mpeg'
      : 'audio/wav'
  await serveAudioFile(req, res, file, contentType)
}

// Legacy listening write (playlist, native player): applied
// through the unified position so reading follows listening. An
// echo of the current derived seconds is not activity and does
// not re-stamp. New clients use PUT /article/:id/position.
export const reqPutArticleTtsPosition = async (req: Request) => {
  const article = await getArticleOr404(req.params.id)
  const position = req.body?.positionSeconds
  if (typeof position !== 'number' || Number.isNaN(position) || position < 0) {
    throw httpError(400, 'positionSeconds must be a non-negative number')
  }
  const chunkList = article.tts?.chunkList ?? []
  const rendered = chunkList.length
    ? chunkList[chunkList.length - 1].startSeconds +
      chunkList[chunkList.length - 1].durationSeconds
    : null
  const duration = article.tts?.durationSeconds ?? rendered
  const clamped = duration ? Math.min(position, duration) : position
  const current = await currentArticlePosition(article)
  const isEcho =
    current &&
    !current.derived &&
    current.positionSeconds != null &&
    Math.abs(current.positionSeconds - clamped) < 0.5
  if (!isEcho) {
    await applyArticlePosition(article, {
      source: 'listen',
      updatedAt: Date.now(),
      positionSeconds: clamped,
    })
  }
  const fresh = await getArticleOr404(req.params.id)
  return statusPayload(fresh, ttsConfig())
}
