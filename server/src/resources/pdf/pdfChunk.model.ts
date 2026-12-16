import mongoose, { Schema, Types } from 'mongoose'

// One chunk of an attached PDF's text layer, embedded for search.
// The PDF bytes stay the record (see pdf.model.ts); chunks are a
// derived index, rebuilt wholesale whenever a PDF is (re)indexed
// and deleted with its PdfFile. Text layer only — no OCR, so a
// scanned PDF simply has no chunks.
export interface PdfChunkDoc {
  _id: Types.ObjectId
  pdf: Types.ObjectId
  page: number
  chunkIndex: number
  text: string
  embedding: number[]
  embeddingHash: string
  createdAt: Date
  updatedAt: Date
}

const pdfChunkSchema = new Schema<PdfChunkDoc>(
  {
    pdf: { type: Schema.Types.ObjectId, ref: 'pdfFile', required: true },
    page: { type: Number, required: true, min: 1 },
    chunkIndex: { type: Number, required: true, min: 0 },
    text: { type: String, required: true },
    embedding: { type: [Number], default: [] },
    embeddingHash: { type: String, required: true },
  },
  { timestamps: true }
)

pdfChunkSchema.index({ pdf: 1, page: 1, chunkIndex: 1 }, { unique: true })
pdfChunkSchema.index({ text: 'text' })

export default mongoose.model<PdfChunkDoc>('pdfChunk', pdfChunkSchema)
