import mongoose, { Schema, Types } from 'mongoose'
import { markNotesStaleOnRename } from '../../utils/embeddingFreshness.js'
import { scheduleYearsFillOnCreate } from '../../utils/yearsFreshness.js'
import { mintNickOnCreate } from '../nick/nickLifecycle.js'

export interface AuthDoc {
  _id: Types.ObjectId
  name?: string
  birth_year?: number
  death_year?: number
  yearsCheckedAt?: Date
  yearsSource?: string
  yearsBasis?: string
  usernames: string[]
  // Extra names for lookup only; the display name stays `name`.
  synonyms: string[]
  createdAt: Date
  updatedAt: Date
}

const authSchema = new Schema<AuthDoc>(
  {
    name: { type: String, required: true, trim: true },
    birth_year: Number,
    death_year: Number,
    // AI year-fill provenance (#329): when the deferred/maintenance
    // job last consulted the model, and what it based a fill on.
    yearsCheckedAt: Date,
    yearsSource: String,
    yearsBasis: String,
    usernames: [{ type: String }],
    synonyms: [{ type: String }],
  },
  { timestamps: true }
)

authSchema.index({ name: 1 })
authSchema.index({ usernames: 1 })
authSchema.index({ synonyms: 1 })

// Its name is part of its notes' embeddings (#373)
markNotesStaleOnRename(authSchema, ['authors', 'people'])
// Every new author gets its nick before the save returns (#382)
mintNickOnCreate(authSchema, 'auth')
// …and its life years filled in the background when missing (#329)
scheduleYearsFillOnCreate(authSchema, 'author', ['birth_year', 'death_year'])

export const Auth = mongoose.model<AuthDoc>('author', authSchema)
