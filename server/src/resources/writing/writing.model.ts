import mongoose, { Schema, Types } from 'mongoose'

// Writing pieces: one document per piece, markdown files embedded.
// The client id is stable across browsers so localStorage pieces
// migrate in place and autosave is a whole-piece upsert.
export interface WritingFileDoc {
  id: string
  kind: 'draft' | 'version' | 'scrap'
  name: string
  text: string
  createdAt: Date
}
export interface WritingPieceDoc {
  _id: Types.ObjectId
  clientId: string
  title: string
  status: string
  pileName?: string
  draftVersion: number
  files: WritingFileDoc[]
  createdAt: Date
  updatedAt: Date
}

const fileSchema = new Schema<WritingFileDoc>(
  {
    id: { type: String, required: true },
    kind: { type: String, enum: ['draft', 'version', 'scrap'], required: true },
    name: { type: String, required: true },
    text: { type: String, default: '' },
    createdAt: { type: Date, default: () => new Date() },
  },
  { _id: false }
)

const pieceSchema = new Schema<WritingPieceDoc>({
  clientId: { type: String, required: true, unique: true, index: true },
  title: { type: String, required: true },
  status: { type: String, default: 'drafting' },
  pileName: String,
  draftVersion: { type: Number, default: 1 },
  files: { type: [fileSchema], default: [] },
  createdAt: { type: Date, default: () => new Date() },
  updatedAt: { type: Date, default: () => new Date() },
})
pieceSchema.index({ updatedAt: -1 })

export default mongoose.model<WritingPieceDoc>('writingpiece', pieceSchema)

// Writing config: one singleton document (disliked phrases and
// future editor preferences), persisted server-side so it
// follows the writer across browsers.
export interface WritingConfigDoc {
  _id: Types.ObjectId
  key: string
  dislikedPhrases: string[]
  updatedAt: Date
}

const configSchema = new Schema<WritingConfigDoc>({
  key: { type: String, required: true, unique: true, index: true },
  dislikedPhrases: { type: [String], default: [] },
  updatedAt: { type: Date, default: () => new Date() },
})

export const WritingConfig = mongoose.model<WritingConfigDoc>(
  'writingconfig',
  configSchema
)
