import mongoose, { Schema, Types } from 'mongoose'
import type { FetchStatus } from '../../utils/articleFetch.js'

// A saved web article (read-later). The Work is the bibliographic
// record (title, author, year, piles, ideas) and highlight Notes hang
// off it like any other notes; this doc holds the extracted text and
// reading state that do not belong on a Work.
//
// There is deliberately NO state/queue field: unread vs archived is
// derived from the Work's piles — "Read Later" (queue) and
// "Read Later: Archive" — so the piles stay the single source of truth
// and the queue is visible/editable anywhere piles are. (Not
// "Status: To Read": that pile is for books.)
export interface ArticleHighlight {
  _id: Types.ObjectId
  note: Types.ObjectId
  // Deprecated copy (#623): the note's text is canonical and the
  // serializer derives `text` from it. New anchors do not store
  // this; older ones keep it as a fallback if the note is gone.
  text?: string
  prefix?: string
  suffix?: string
  createdAt: Date
}

// Listening render state (ElevenLabs TTS, see utils/tts.ts). The audio
// and alignment live on disk in the TTS cache dir, keyed by cacheKey
// (hash of spoken text + model + voice + format, or mock + text); this
// subdoc is the status/record clients poll. positionSeconds is the
// derived listening resume point; the canonical spot is the unified
// `position` below, which keeps reading and listening in sync.
export type ArticleTtsStatus = 'none' | 'queued' | 'rendering' | 'ready' | 'failed'

export interface ArticleTtsChunk {
  index: number
  chars: number
  charStart: number
  startSeconds: number
  durationSeconds: number
}

export interface ArticleTtsImageDescription {
  // sha256(image URL) prefix; the URL itself is not stored.
  urlHash: string
  description: string
  model: string
  createdAt: Date
}

export interface ArticleTts {
  status: ArticleTtsStatus
  // Vision-LLM descriptions of images in the article text, cached
  // by image-URL hash so replays/re-renders never re-call the LLM.
  // Written only on manual Listen/Prepare (see utils/ttsImages.ts).
  imageDescriptions?: ArticleTtsImageDescription[]
  // Progressive playback: chunks synthesized so far, in order.
  // Empty/absent on legacy ready renders (stitched file only).
  chunkList?: ArticleTtsChunk[]
  // True when the cached audio is placeholder tones (no API key).
  mock?: boolean
  modelId?: string
  voiceId?: string
  // Random per-article voice (see selectTtsVoice in utils/tts.ts):
  // chosen at first render, then stable. authorGender/voiceBasis
  // record why that pool was used ('male'|'female'|'unknown').
  voiceName?: string
  voiceAge?: number
  authorGender?: string
  voiceBasis?: string
  authorAge?: number
  ageBasis?: string
  // Spoken intro baked into this render ("By ..., published ..."),
  // absent on audio rendered before intros existed.
  introText?: string
  outputFormat?: string
  chars?: number
  chunks?: number
  durationSeconds?: number
  estCostUsd?: number
  cacheKey?: string
  audioFile?: string
  contentType?: string
  error?: string
  requestedAt?: Date
  renderedAt?: Date
  positionSeconds: number
  positionUpdatedAt?: Date
}

// Unified reading/listening position (see utils/articlePosition.ts):
// one canonical spot per article, a character offset into the body
// plain text with the anchor text there, set by whichever happened
// last (source 'read' | 'listen'). `progress` and
// `tts.positionSeconds` are derived from it on every write so older
// surfaces keep working. Absent on articles last touched before
// this existed; derived lazily from progress/positionSeconds.
export interface ArticlePositionDoc {
  charOffset: number
  anchorText?: string
  source: 'read' | 'listen'
  updatedAt: Date
}

export interface ArticleDoc {
  _id: Types.ObjectId
  work: Types.ObjectId
  url: string
  canonicalUrl?: string
  title?: string
  byline?: string
  siteName?: string
  excerpt?: string
  markdown: string
  // Derived cache (#623): recomputed in the same write by every
  // markdown writer (articleFields, paste/refetch update) so list
  // payloads never load body text. readingMinutes is a pure
  // function of wordCount (utils/articleDerived.ts).
  wordCount: number
  readingMinutes: number
  // Derived cache of the canonical `position` below, maintained
  // on every position write for cheap queue-list reads (#623).
  progress: number
  position?: ArticlePositionDoc | null
  savedAt: Date
  publishedAt?: Date
  fetchedAt?: Date
  fetchStatus: FetchStatus
  fetchError?: string
  highlights: ArticleHighlight[]
  tts?: ArticleTts
  createdAt: Date
  updatedAt: Date
}

const highlightSchema = new Schema<ArticleHighlight>(
  {
    note: { type: Schema.Types.ObjectId, ref: 'note', required: true },
    // Deprecated (#623), see ArticleHighlight: not written anymore.
    text: String,
    // Surrounding context, for re-anchoring the highlight in the text.
    prefix: String,
    suffix: String,
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
)

const ttsChunkSchema = new Schema<ArticleTtsChunk>(
  {
    index: { type: Number, required: true },
    chars: Number,
    charStart: Number,
    startSeconds: Number,
    durationSeconds: Number,
  },
  { _id: false }
)

const ttsImageDescriptionSchema = new Schema<ArticleTtsImageDescription>(
  {
    urlHash: { type: String, required: true },
    description: { type: String, required: true },
    model: String,
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
)

const ttsSchema = new Schema<ArticleTts>(
  {
    chunkList: { type: [ttsChunkSchema], default: [] },
    imageDescriptions: { type: [ttsImageDescriptionSchema], default: [] },
    status: {
      type: String,
      enum: ['none', 'queued', 'rendering', 'ready', 'failed'],
      default: 'none',
    },
    mock: Boolean,
    modelId: String,
    voiceId: String,
    voiceName: String,
    voiceAge: Number,
    authorGender: String,
    voiceBasis: String,
    authorAge: Number,
    ageBasis: String,
    introText: String,
    outputFormat: String,
    chars: Number,
    chunks: Number,
    durationSeconds: Number,
    estCostUsd: Number,
    cacheKey: String,
    audioFile: String,
    contentType: String,
    error: String,
    requestedAt: Date,
    renderedAt: Date,
    positionSeconds: { type: Number, default: 0, min: 0 },
    positionUpdatedAt: Date,
  },
  { _id: false }
)

const positionSchema = new Schema<ArticlePositionDoc>(
  {
    charOffset: { type: Number, required: true, min: 0 },
    anchorText: String,
    source: { type: String, enum: ['read', 'listen'], required: true },
    updatedAt: { type: Date, required: true },
  },
  { _id: false }
)

const articleSchema = new Schema<ArticleDoc>(
  {
    work: {
      type: Schema.Types.ObjectId,
      ref: 'work',
      required: true,
      unique: true,
    },
    // Normalized (see normalizeUrl) — the dedupe key on save.
    url: { type: String, required: true },
    canonicalUrl: String,
    title: String,
    byline: String,
    siteName: String,
    excerpt: String,
    markdown: { type: String, default: '' },
    wordCount: { type: Number, default: 0 },
    readingMinutes: { type: Number, default: 0 },
    progress: { type: Number, default: 0, min: 0, max: 1 },
    position: { type: positionSchema, default: null },
    savedAt: { type: Date, default: Date.now },
    publishedAt: Date,
    fetchedAt: Date,
    // ok = full text, partial = summary/short extraction only,
    // failed = shell with no text (refetch or paste markdown to fix).
    fetchStatus: {
      type: String,
      enum: ['ok', 'partial', 'failed'],
      default: 'failed',
    },
    fetchError: String,
    highlights: [highlightSchema],
    tts: { type: ttsSchema, default: () => ({ status: 'none', positionSeconds: 0 }) },
  },
  { timestamps: true }
)

articleSchema.index({ url: 1 })
articleSchema.index({ canonicalUrl: 1 })
articleSchema.index({ savedAt: -1 })

export default mongoose.model<ArticleDoc>('article', articleSchema)
