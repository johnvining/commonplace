import mongoose, { Schema, Types } from 'mongoose'
import type { PdfRect } from '../../utils/pdfStorage.js'

// A PDF attached to one or more Works, like Article text is attached
// to a Work — there is no separate PDF library. The bytes live on
// disk, content-addressed by sha256 (see utils/pdfStorage.ts); this
// doc is the metadata plus the highlight anchors.
//
// Highlights are embedded here, mirroring Article.highlights: each
// anchor points at the Note the highlight created. The Note is the
// real record (quote text, take, ideas, piles, search, embeddings);
// the anchor is only geometry — page + normalized line rects — so
// clients can draw the mark over the page. Nothing is ever written
// into the PDF file itself.
export interface PdfHighlight {
  _id: Types.ObjectId
  note: Types.ObjectId
  // The Work the Note was filed under (a file can link several).
  work?: Types.ObjectId
  page: number
  rects: PdfRect[]
  quote: string
  color: string
  kind?: 'text' | 'ocr'
  piece?: number
  createdAt: Date
}

export interface PdfFileDoc {
  _id: Types.ObjectId
  sha256: string
  filename: string
  size: number
  // Null until known: counted cheaply at upload when the object
  // table is uncompressed, else reported by the viewer on open.
  pageCount?: number | null
  works: Types.ObjectId[]
  user?: Types.ObjectId
  highlights: PdfHighlight[]
  // Set when baked-in annotations have been imported once (upload
  // auto-import); explicit reruns stay available and idempotent.
  highlightsImportedAt?: Date | null
  createdAt: Date
  updatedAt: Date
}

const rectSchema = new Schema<PdfRect>(
  {
    x: { type: Number, required: true, min: 0, max: 1 },
    y: { type: Number, required: true, min: 0, max: 1 },
    w: { type: Number, required: true, min: 0, max: 1 },
    h: { type: Number, required: true, min: 0, max: 1 },
  },
  { _id: false }
)

const highlightSchema = new Schema<PdfHighlight>(
  {
    note: { type: Schema.Types.ObjectId, ref: 'note', required: true },
    work: { type: Schema.Types.ObjectId, ref: 'work' },
    page: { type: Number, required: true, min: 1 },
    rects: { type: [rectSchema], required: true },
    quote: { type: String, default: '' },
    color: { type: String, default: 'yellow' },
    kind: { type: String, enum: ['text', 'ocr'], default: 'text' },
    piece: { type: Number, min: 0 },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
)

const pdfFileSchema = new Schema<PdfFileDoc>(
  {
    sha256: { type: String, required: true },
    filename: { type: String, required: true },
    size: { type: Number, required: true },
    pageCount: { type: Number, default: null },
    works: [{ type: Schema.Types.ObjectId, ref: 'work' }],
    user: { type: Schema.Types.ObjectId, ref: 'user' },
    highlights: [highlightSchema],
    highlightsImportedAt: { type: Date, default: null },
  },
  { timestamps: true }
)

// Dedupe key: same bytes, same user = same record.
pdfFileSchema.index({ sha256: 1, user: 1 }, { unique: true })
pdfFileSchema.index({ works: 1 })

export default mongoose.model<PdfFileDoc>('pdfFile', pdfFileSchema)
