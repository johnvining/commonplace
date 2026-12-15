import mongoose, { Schema, Types } from 'mongoose'
import { mintNickOnCreate } from '../nick/nickLifecycle.js'
import { markNotesStaleOnRename } from '../../utils/embeddingFreshness.js'
import { scheduleYearsFillOnCreate } from '../../utils/yearsFreshness.js'

export interface WorkDoc {
  _id: Types.ObjectId
  name?: string
  original_name?: string
  authors: Types.ObjectId[]
  editors: Types.ObjectId[]
  translators: Types.ObjectId[]
  url?: string
  outlet?: string
  year?: number
  yearsCheckedAt?: Date
  yearsSource?: string
  yearsBasis?: string
  citation_information?: string
  summary?: string
  piles: Types.ObjectId[]
  ideas: Types.ObjectId[]
  openCount?: number
  lastOpenedAt?: Date
  createdAt: Date
  updatedAt: Date
}

const workSchema = new Schema<WorkDoc>(
  {
    name: { type: String, required: true, trim: true },
    // Title in the original language when `name` is a translation (#221).
    original_name: { type: String, trim: true },
    authors: [{ type: Schema.Types.ObjectId, ref: 'author' }],
    // Credited apart from the authors: editors of an edited volume and
    // translators of a translation (#358).
    editors: [{ type: Schema.Types.ObjectId, ref: 'author' }],
    translators: [{ type: Schema.Types.ObjectId, ref: 'author' }],
    url: String,
    outlet: { type: String, trim: true },
    year: Number,
    yearsCheckedAt: Date,
    yearsSource: String,
    yearsBasis: String,
    citation_information: String,
    summary: String,
    piles: [{ type: Schema.Types.ObjectId, ref: 'pile' }],
    ideas: [{ type: Schema.Types.ObjectId, ref: 'idea' }],
    // How often its page has been opened, for the well-worn look (#333).
    openCount: { type: Number, default: 0 },
    lastOpenedAt: Date,
  },
  { timestamps: true }
)

workSchema.index({ name: 1 })
workSchema.index({ authors: 1 })
workSchema.index({ editors: 1 })
workSchema.index({ translators: 1 })
workSchema.index({ ideas: 1 })

// Every new work gets its nick before the save returns (#367)
mintNickOnCreate(workSchema, 'work')
// Its name is part of its notes' embeddings (#373)
markNotesStaleOnRename(workSchema, ['work'])
// A missing publication year is filled in the background (#329)
scheduleYearsFillOnCreate(workSchema, 'work', ['year'])

export default mongoose.model<WorkDoc>('work', workSchema)
