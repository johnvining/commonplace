import mongoose, { Schema, Types } from 'mongoose'

// A scan batch is one sitting with one work: its ordered page photos
// (image-store/scans/<batchId>/…) and the draft notes extracted from
// them. Drafts become real Notes only on approval; until then search
// and embeddings never see them.
export type ScanBatchStatus = 'uploading' | 'extracting' | 'review' | 'done'
export type ScanPageStatus = 'pending' | 'extracting' | 'extracted' | 'failed'
export type ScanDraftStatus = 'pending' | 'approved' | 'discarded'

export interface ScanBatchDoc {
  _id: Types.ObjectId
  work: Types.ObjectId
  status: ScanBatchStatus
  createdAt: Date
  updatedAt: Date
}

export interface ScanPageDoc {
  _id: Types.ObjectId
  batch: Types.ObjectId
  work: Types.ObjectId
  order: number
  image: string
  width?: number
  height?: number
  pageLabel?: string
  pageGuessed?: boolean
  duplicateSuspected?: boolean
  extractionStatus: ScanPageStatus
  extractionError?: string
  extractionDoubts?: string[]
  extractionModel?: string
  extractionPipeline?: string
  extractionEscalated?: boolean
  extractionFeedback?: string
  rawExtraction?: unknown
  segments?: unknown[]
  createdAt: Date
  updatedAt: Date
}

export interface ScanDraftPageRef {
  page: Types.ObjectId
  bbox?: { x: number; y: number; width: number; height: number } | null
}

export interface ScanDraftDoc {
  _id: Types.ObjectId
  batch: Types.ObjectId
  order: number
  kind: 'passage' | 'marginalia'
  text: string
  take: string
  pageLabel?: string
  pageGuessed?: boolean
  pages: ScanDraftPageRef[]
  status: ScanDraftStatus
  note?: Types.ObjectId
  createdAt: Date
  updatedAt: Date
}

const bboxSchema = new Schema(
  { x: Number, y: Number, width: Number, height: Number },
  { _id: false }
)

const scanBatchSchema = new Schema<ScanBatchDoc>(
  {
    work: { type: Schema.Types.ObjectId, ref: 'work', required: true },
    status: {
      type: String,
      enum: ['uploading', 'extracting', 'review', 'done'],
      default: 'uploading',
    },
  },
  { timestamps: true }
)
scanBatchSchema.index({ work: 1, createdAt: -1 })

const scanPageSchema = new Schema<ScanPageDoc>(
  {
    batch: { type: Schema.Types.ObjectId, ref: 'scanBatch', required: true },
    work: { type: Schema.Types.ObjectId, ref: 'work', required: true },
    order: { type: Number, required: true },
    image: { type: String, required: true },
    width: Number,
    height: Number,
    pageLabel: String,
    pageGuessed: Boolean,
    duplicateSuspected: Boolean,
    extractionStatus: {
      type: String,
      enum: ['pending', 'extracting', 'extracted', 'failed'],
      default: 'pending',
    },
    extractionError: String,
    extractionDoubts: [String],
    extractionModel: String,
    extractionPipeline: String,
    extractionEscalated: Boolean,
    extractionFeedback: String,
    rawExtraction: Schema.Types.Mixed,
    segments: [Schema.Types.Mixed],
  },
  { timestamps: true }
)
scanPageSchema.index({ batch: 1, order: 1 })

const scanDraftSchema = new Schema<ScanDraftDoc>(
  {
    batch: { type: Schema.Types.ObjectId, ref: 'scanBatch', required: true },
    order: { type: Number, required: true },
    kind: { type: String, enum: ['passage', 'marginalia'], default: 'passage' },
    text: { type: String, default: '' },
    take: { type: String, default: '' },
    pageLabel: String,
    pageGuessed: Boolean,
    pages: [
      {
        _id: false,
        page: { type: Schema.Types.ObjectId, ref: 'scanPage' },
        bbox: { type: bboxSchema, default: null },
      },
    ],
    status: {
      type: String,
      enum: ['pending', 'approved', 'discarded'],
      default: 'pending',
    },
    note: { type: Schema.Types.ObjectId, ref: 'note' },
  },
  { timestamps: true }
)
scanDraftSchema.index({ batch: 1, order: 1 })

export const ScanBatch = mongoose.model<ScanBatchDoc>('scanBatch', scanBatchSchema)
export const ScanPage = mongoose.model<ScanPageDoc>('scanPage', scanPageSchema)
export const ScanDraft = mongoose.model<ScanDraftDoc>('scanDraft', scanDraftSchema)
