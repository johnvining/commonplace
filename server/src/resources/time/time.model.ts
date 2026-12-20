import mongoose, { Schema, Types } from 'mongoose'

export const TIME_KINDS = ['reading', 'writing'] as const
export type TimeKind = (typeof TIME_KINDS)[number]

export interface TimeEntryDoc {
  _id: Types.ObjectId
  title?: string
  pile?: Types.ObjectId
  /** The work being read/written, when the time is tied to one. */
  work?: Types.ObjectId | null
  kind: TimeKind
  minutes: number
  date: Date
  /** Actual session start/end when captured by a timer (manual entries
   * leave these unset). Stored as instants for later analytics. */
  startedAt?: Date | null
  endedAt?: Date | null
  /** Which application started/ended the session (commonplace-web,
   * commonplace-ios, timer-mac, widget, shortcut, api, …). Null =
   * unknown (legacy or manual entry); never guessed. */
  startedBy?: string | null
  endedBy?: string | null
  notes?: string
  createdAt: Date
  updatedAt: Date
}

// One time-log entry: minutes spent reading or writing on a given day,
// labelled with a free-text title, a link to a pile (a piece being
// written/researched), or both. Titles keep one-off sessions describable;
// piles let a piece accumulate reading vs writing time across days.
const timeEntrySchema = new Schema<TimeEntryDoc>(
  {
    title: { type: String, trim: true, default: '' },
    pile: { type: Schema.Types.ObjectId, ref: 'pile' },
    work: { type: Schema.Types.ObjectId, ref: 'work', default: null },
    kind: { type: String, enum: TIME_KINDS, required: true },
    minutes: { type: Number, required: true, min: 1, max: 1440 },
    // The day the work happened, normalized to UTC midnight.
    date: { type: Date, required: true },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    startedBy: { type: String, default: null },
    endedBy: { type: String, default: null },
    notes: { type: String, default: '' },
  },
  { timestamps: true }
)

timeEntrySchema.index({ date: -1 })
timeEntrySchema.index({ pile: 1 })
timeEntrySchema.index({ work: 1 })
timeEntrySchema.index({ kind: 1 })

export default mongoose.model<TimeEntryDoc>('timeentry', timeEntrySchema)

export interface RunningTimerDoc {
  _id: string
  /** Subject key: pile:<id>, work:<id>, or title:<slug>. */
  key: string
  kind: TimeKind
  label?: string
  startedAt: Date
  /** Which application started this timer; null = unknown (started
   * before provenance existed, or by an unidentified caller). */
  startedBy?: string | null
  updatedAt: Date
}

// The one running timer, shared by every client (web/iOS/Mac) so a
// timer started in the app shows as running on the web too. Single
// document (_id 'current'); starting replaces, stopping deletes.
const runningTimerSchema = new Schema<RunningTimerDoc>(
  {
    _id: { type: String, required: true },
    key: { type: String, required: true },
    kind: { type: String, enum: TIME_KINDS, required: true },
    label: { type: String, default: '' },
    startedAt: { type: Date, required: true },
    startedBy: { type: String, default: null },
  },
  { timestamps: true }
)

export const RunningTimer = mongoose.model<RunningTimerDoc>('runningtimer', runningTimerSchema)

export interface TimerAuditDoc {
  _id: Types.ObjectId
  at: Date
  /** start | replace | start-duplicate | start-rejected | discard |
   * clear-empty | clear-rejected | entry-created */
  action: string
  clientApp: string
  trigger: string
  userAgent: string
  oldTimer?: Record<string, unknown> | null
  newTimer?: Record<string, unknown> | null
  entryId?: string | null
  reason?: string
  createdAt: Date
  updatedAt: Date
}

// Append-only diagnostic trail for every timer mutation, so a timer
// that appears, vanishes, or restarts can be attributed to the
// application and trigger that did it. Read via GET /time/timer-audit
// and shown in the Time UI history.
const timerAuditSchema = new Schema<TimerAuditDoc>(
  {
    at: { type: Date, required: true },
    action: { type: String, required: true },
    clientApp: { type: String, default: 'api' },
    trigger: { type: String, default: 'unknown' },
    userAgent: { type: String, default: '' },
    oldTimer: { type: Schema.Types.Mixed, default: null },
    newTimer: { type: Schema.Types.Mixed, default: null },
    entryId: { type: String, default: null },
    reason: { type: String, default: '' },
  },
  { timestamps: true }
)

timerAuditSchema.index({ at: -1 })

export const TimerAudit = mongoose.model<TimerAuditDoc>('timeraudit', timerAuditSchema)
