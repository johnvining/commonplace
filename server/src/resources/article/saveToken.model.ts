import mongoose, { Schema, Types } from 'mongoose'

// The one active bookmarklet save token (see utils/saveToken.ts).
// Creating a new one deletes the prior row, so rotation revokes every
// old bookmarklet copy at once. Hash only, never the plaintext.
export interface ArticleSaveTokenDoc {
  _id: Types.ObjectId
  tokenHash: string
  label: string
  lastUsedAt?: Date
  createdAt: Date
  updatedAt: Date
}

const articleSaveTokenSchema = new Schema<ArticleSaveTokenDoc>(
  {
    tokenHash: { type: String, required: true, unique: true },
    label: { type: String, default: 'Bookmarklet', trim: true, maxlength: 80 },
    lastUsedAt: Date,
  },
  { timestamps: true }
)

export default mongoose.model<ArticleSaveTokenDoc>(
  'articleSaveToken',
  articleSaveTokenSchema
)
