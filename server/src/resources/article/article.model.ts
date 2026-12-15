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
  text: string
  prefix?: string
  suffix?: string
  createdAt: Date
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
  wordCount: number
  readingMinutes: number
  progress: number
  savedAt: Date
  publishedAt?: Date
  fetchedAt?: Date
  fetchStatus: FetchStatus
  fetchError?: string
  highlights: ArticleHighlight[]
  createdAt: Date
  updatedAt: Date
}

const highlightSchema = new Schema<ArticleHighlight>(
  {
    note: { type: Schema.Types.ObjectId, ref: 'note', required: true },
    text: { type: String, required: true },
    // Surrounding context, for re-anchoring the highlight in the text.
    prefix: String,
    suffix: String,
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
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
  },
  { timestamps: true }
)

articleSchema.index({ url: 1 })
articleSchema.index({ canonicalUrl: 1 })
articleSchema.index({ savedAt: -1 })

export default mongoose.model<ArticleDoc>('article', articleSchema)
