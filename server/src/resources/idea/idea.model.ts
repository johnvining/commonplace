import mongoose, { Schema, Types } from 'mongoose'
import { mintNickOnCreate } from '../nick/nickLifecycle.js'
import { markNotesStaleOnRename } from '../../utils/embeddingFreshness.js'
import { scheduleYearsFillOnCreate } from '../../utils/yearsFreshness.js'

export interface IdeaDoc {
  _id: Types.ObjectId
  name?: string
  start_year?: number
  end_year?: number
  yearsCheckedAt?: Date
  yearsSource?: string
  yearsBasis?: string
  text?: string
  person?: boolean
  createdAt: Date
  updatedAt: Date
}

const ideaSchema = new Schema<IdeaDoc>(
  {
    name: { type: String, required: true, trim: true },
    start_year: Number,
    end_year: Number,
    yearsCheckedAt: Date,
    yearsSource: String,
    yearsBasis: String,
    // Free-form overview notes (#317).
    text: String,
    // Marks an idea that is a person (#313).
    person: { type: Boolean, default: false },
  },
  { timestamps: true }
)

ideaSchema.index({ name: 1 })

// Every new idea gets its nick before the save returns (#367)
mintNickOnCreate(ideaSchema, 'idea')
// Its name is part of its notes' embeddings (#373)
markNotesStaleOnRename(ideaSchema, ['ideas'])
// Clear start/end years are filled in the background (#329)
scheduleYearsFillOnCreate(ideaSchema, 'idea', ['start_year', 'end_year'])

export default mongoose.model<IdeaDoc>('idea', ideaSchema)
