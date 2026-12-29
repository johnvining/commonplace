import mongoose, { Schema, Types } from 'mongoose'

// Edition: a once-a-day RSS newspaper inside Commonplace. Feeds are
// fetched once per publish day (weekdays, non-holiday by
// default); items are deduped, clustered (AI grouping when configured),
// sectioned, ranked by long-term importance,
// and frozen into an Edition layout. Saved/highlighted stories live
// on as ordinary Works/Articles/Notes — these docs only hold the
// newspaper itself and what was done with each story.

export interface EditionFeedDoc {
  _id: Types.ObjectId
  title: string
  /** 'rss' (fetched) or 'intake' (pseudo-feed for a named
   *  scheduled-job source; xmlUrl holds intake://<slug> and is
   *  never fetched). Absent on legacy docs = rss. */
  type?: string
  xmlUrl: string
  htmlUrl?: string
  /** 0.5 background, 1 normal, 2 heavy. Ranking nudge only. */
  sourceWeight: number
  /** Must-read source: stories keep carrying into each new edition
   *  until handled. Default false = ephemeral (that day only). */
  mustRead: boolean
  /** Translate displayed title/dek to English (per-feed toggle).
   *  Reading stays in the original. Default false. */
  translate: boolean
  /** Feed language label (e.g. German), shown in the byline. */
  language?: string
  enabled: boolean
  etag?: string
  lastModified?: string
  lastFetchedAt?: Date
  /** Last successful intake POST for an intake source. */
  lastIntakeAt?: Date
  lastError?: string
  createdAt: Date
  updatedAt: Date
}

const feedSchema = new Schema<EditionFeedDoc>(
  {
    title: { type: String, required: true, trim: true },
    type: { type: String, enum: ['rss', 'intake'], default: 'rss' },
    xmlUrl: { type: String, required: true, unique: true },
    htmlUrl: String,
    sourceWeight: { type: Number, default: 1, min: 0.1, max: 4 },
    mustRead: { type: Boolean, default: false },
    translate: { type: Boolean, default: false },
    language: { type: String, trim: true },
    enabled: { type: Boolean, default: true },
    etag: String,
    lastModified: String,
    lastFetchedAt: Date,
    lastIntakeAt: Date,
    lastError: String,
  },
  { timestamps: true }
)

export interface EditionItemDoc {
  _id: Types.ObjectId
  feed: Types.ObjectId
  guid: string
  title: string
  url: string
  canonicalUrl: string
  author?: string
  outlet?: string
  publishedAt?: Date
  fetchedAt: Date
  summary: string
  markdown: string
  wordCount: number
  summaryOnly: boolean
  /** Edition the item first appeared in; absent = not yet placed.
   *  Never rewritten on carryover, so archive editions stand. */
  editionDate?: string
  /** Snapshot at placement: story (or its cluster) came from a
   *  must-read feed. Unhandled must-read items carry over. */
  mustRead: boolean
  /** Fixed newspaper section (Technology, Business, Politics,
   *  World, Local, Arts and Culture, Essays, Weird). Legacy
   *  Science/Culture/Sports values migrate on read/build. */
  section?: string
  /** Intake sectionHint, migrated; a prior, not a placement. */
  sectionHint?: string
  /** 'rss' or 'intake', snapshotted from the source. */
  sourceKind?: string
  /** AI topic label for the cluster, when grouped/assessed. */
  topic?: string
  /** 0-100 long-term importance; AI-scored, fallback estimated. */
  longTermImportance?: number
  longTermRationale?: string
  /** 0-100 heated/vitriolic language; AI-scored, fallback
   *  estimated. Ranking penalizes it (settings.vitriolWeight). */
  vitriol?: number
  /** 0-100 strangeness (Weird section), distinct from importance. */
  weirdness?: number
  /** 0-100 interestingness: primary rank axis for style/culture
   *  (Arts and Culture, Essays) instead of long-term importance. */
  interestingness?: number
  /** Feed language snapshot (e.g. German), for the byline. */
  language?: string
  /** English title/dek, translated only when the story is
   *  displayed and its feed's translate toggle is on. The
   *  original title/summary/markdown are never overwritten. */
  translatedTitle?: string
  translatedDek?: string
  /** How grouped outlets frame the story differently, one line. */
  disagreement?: string
  /** Prior edition date this story updates (developing story). */
  updateOfDate?: string
  updateTopic?: string
  /** 0-100 how much is new vs prior coverage. */
  novelty?: number
  /** Followed topic matched at build (capped jump, labeled). */
  followedTopic?: string
  /** Correction/retraction resurface: placed once in Still to
   *  read, never carried like must-read. */
  correction?: boolean
  /** Same-URL correction of an already-handled story, waiting
   *  for the next build to resurface it once. */
  pendingCorrection?: boolean
  correctionSurfacedAt?: Date
  /** Item ids folded into this story by dedupe/clustering/AI group. */
  memberIds: string[]
  score?: number
  breakdown?: Record<string, number>
  reasons: string[]
  alsoCovered: Array<{
    title: string
    url: string
    outlet?: string
    dek?: string
  }>
  placement?: string
  // What was done with the story. Presence is the state. Handled
  // (clears must-read carryover) = readAt, dismissedAt, or
  // readLaterAt. Highlighting and email-opened do not clear it.
  readAt?: Date
  dismissedAt?: Date
  /** When the mailto compose window was opened (not sent). */
  emailedAt?: Date
  /** When sent to Loose Ends from edition (record-only). */
  looseEndsAt?: Date
  readLaterAt?: Date
  highlightCount: number
  /** Thumbs up (+1) / down (-1); absent = no feedback. Applies to
   *  affinity from the next edition, never reorders today. */
  feedback?: number
  feedbackAt?: Date
  /** Optional small comment on why, given after the thumb.
   *  Recent comments guide future AI ranking; cleared with it. */
  feedbackComment?: string
  /** Snapshot of what feedback on this story teaches (lead
   *  feed/author/section/topic full, cluster members half). */
  feedbackTargets: Array<{ key: string; weight: number }>
  work?: Types.ObjectId
  article?: Types.ObjectId
  createdAt: Date
  updatedAt: Date
}

const itemSchema = new Schema<EditionItemDoc>(
  {
    feed: { type: Schema.Types.ObjectId, ref: 'editionFeed', required: true },
    guid: { type: String, required: true },
    title: { type: String, required: true },
    url: { type: String, required: true },
    canonicalUrl: { type: String, required: true, unique: true },
    author: String,
    outlet: String,
    publishedAt: Date,
    fetchedAt: { type: Date, default: Date.now },
    summary: { type: String, default: '' },
    markdown: { type: String, default: '' },
    wordCount: { type: Number, default: 0 },
    summaryOnly: { type: Boolean, default: false },
    editionDate: String,
    mustRead: { type: Boolean, default: false },
    section: String,
    sectionHint: String,
    sourceKind: String,
    topic: String,
    longTermImportance: Number,
    longTermRationale: String,
    vitriol: { type: Number, min: 0, max: 100 },
    weirdness: { type: Number, min: 0, max: 100 },
    interestingness: { type: Number, min: 0, max: 100 },
    language: String,
    translatedTitle: String,
    translatedDek: String,
    disagreement: String,
    updateOfDate: String,
    updateTopic: String,
    novelty: { type: Number, min: 0, max: 100 },
    followedTopic: String,
    correction: { type: Boolean, default: false },
    pendingCorrection: { type: Boolean, default: false },
    correctionSurfacedAt: Date,
    memberIds: [{ type: String }],
    score: Number,
    breakdown: { type: Schema.Types.Mixed },
    reasons: [{ type: String }],
    alsoCovered: [
      {
        _id: false,
        title: String,
        url: String,
        outlet: String,
        dek: String,
      },
    ],
    placement: String,
    readAt: Date,
    dismissedAt: Date,
    emailedAt: Date,
    looseEndsAt: Date,
    readLaterAt: Date,
    highlightCount: { type: Number, default: 0 },
    feedback: { type: Number, enum: [1, -1] },
    feedbackAt: Date,
    feedbackComment: { type: String, maxlength: 280 },
    feedbackTargets: [
      { _id: false, key: String, weight: Number },
    ],
    work: { type: Schema.Types.ObjectId, ref: 'work' },
    article: { type: Schema.Types.ObjectId, ref: 'article' },
  },
  { timestamps: true }
)
itemSchema.index({ editionDate: 1, score: -1, _id: 1 })
itemSchema.index({ mustRead: 1, editionDate: 1 })
itemSchema.index({ feed: 1, guid: 1 })

export interface EditionDoc {
  _id: Types.ObjectId
  /** Local calendar date, YYYY-MM-DD. One edition per day. */
  date: string
  number: number
  fetchedAt: Date
  /** Publish window: items published in (windowStart, windowEnd]
   *  belong to this edition. windowEnd is generation time and
   *  anchors the next standard edition's window. Absent on
   *  editions built before windows were stored. */
  windowStart?: Date
  windowEnd?: Date
  feedCount: number
  /** Ephemeral stories kept by the per-section cap (front +
   *  sections); still-to-read and also-in-feeds excluded. */
  storyCount: number
  /** Frozen Still to read block for this date, oldest first (item
   *  ids). Snapshot: clearing later does not rewrite this edition. */
  stillToReadIds: Types.ObjectId[]
  failures: Array<{ feedTitle: string; xmlUrl: string; error: string }>
  /** 'ai' when AI grouping/assessment ran for every chunk;
   *  'basic' when deterministic fallback published the edition.
   *  Shown in the colophon; frozen with the edition. */
  grouping: string
  leadSection?: string
  /** Weather frozen at publish (Open-Meteo). Absent when no
   *  location is set or the fetch failed — never blocks. */
  weather?: {
    label: string
    condition: string
    highF: number
    lowF: number
    place?: string
  }
  /** Quiet day: the paper ran short and says so. */
  thinDay?: boolean
  createdAt: Date
  updatedAt: Date
}

const editionSchema = new Schema<EditionDoc>(
  {
    date: { type: String, required: true, unique: true },
    number: { type: Number, required: true },
    fetchedAt: { type: Date, default: Date.now },
    windowStart: Date,
    windowEnd: Date,
    feedCount: { type: Number, default: 0 },
    storyCount: { type: Number, default: 0 },
    stillToReadIds: [{ type: Schema.Types.ObjectId, ref: 'editionItem' }],
    failures: [
      { _id: false, feedTitle: String, xmlUrl: String, error: String },
    ],
    grouping: { type: String, default: 'basic' },
    leadSection: String,
    weather: {
      _id: false,
      label: String,
      condition: String,
      highF: Number,
      lowF: Number,
      place: String,
    },
    thinDay: { type: Boolean, default: false },
  },
  { timestamps: true }
)

export interface EditionSettingsDoc {
  _id: Types.ObjectId
  key: string
  /** Local time of the fetch on a publish day, HH:MM. A setting,
   *  never shown as the edition's time in the UI. */
  fetchTime: string
  /** IANA time zone name edition dates/times are reckoned in
   *  (stored in DB, set in settings; absent = deployment env
   *  EDITION_TIME_ZONE, else UTC). The server itself may run
   *  in UTC regardless. */
  timeZone?: string
  /** JS weekday numbers the scheduled fetch/publish runs on
   *  (0 = Sunday .. 6 = Saturday). Default Mon-Fri. Absent on
   *  settings docs predating the field: read as the default
   *  (resolvePublishSchedule in edition.pure). */
  publishDays?: number[]
  /** Skip US federal holidays (observed dates) even when they
   *  fall on a publish day. Default true; absent = true. */
  skipHolidays?: boolean
  /** Stories kept per section (default 10); rest to also-in-feeds. */
  perSectionCap: number
  /** Stories kept per feed across the edition (default 4). */
  perFeedCap?: number
  /** Multiplier on the vitriol ranking penalty (default 1; 0
   *  ignores tone). Also mirrored as weights.vitriol. */
  vitriolWeight: number
  /** Section display order; defaults to the fixed newspaper order. */
  sectionOrder: string[]
  weights: Record<string, number>
  /** feed:<id> / author:<lower> -> section, learned from reassigns. */
  learnedSections: Record<string, string>
  /** Weather location, set by the user in settings/DB. Empty by
   *  default — no home location is hardcoded in the repo.
   *  weatherPlace is a city/place name (geocoded server-side);
   *  lat/lon win when both are set. */
  weatherLat?: number
  weatherLon?: number
  weatherPlace?: string
  /** Weird section size (default 5) and minimum weirdness. */
  weirdCap?: number
  weirdThreshold?: number
  /** Pinned topics (~1 week, auto-expire). */
  followedTopics?: Array<{ topic: string; expiresAt: string }>
  /** Frozen Sunday long-read pick for a date (no Sunday edition
   *  doc exists to freeze it on). */
  sundayLongRead?: { date: string; itemId: string }
  createdAt: Date
  updatedAt: Date
}

const settingsSchema = new Schema<EditionSettingsDoc>(
  {
    key: { type: String, required: true, unique: true },
    fetchTime: { type: String, default: '05:30' },
    timeZone: { type: String, trim: true },
    publishDays: {
      type: [{ type: Number, min: 0, max: 6 }],
      default: [1, 2, 3, 4, 5],
    },
    skipHolidays: { type: Boolean, default: true },
    perSectionCap: { type: Number, default: 12, min: 1, max: 50 },
    perFeedCap: { type: Number, default: 4, min: 1, max: 50 },
    vitriolWeight: { type: Number, default: 1, min: 0, max: 4 },
    sectionOrder: [{ type: String }],
    weights: { type: Schema.Types.Mixed, default: {} },
    learnedSections: { type: Schema.Types.Mixed, default: {} },
    weatherLat: { type: Number, min: -90, max: 90 },
    weatherLon: { type: Number, min: -180, max: 180 },
    weatherPlace: { type: String, trim: true },
    weirdCap: { type: Number, default: 6, min: 0, max: 20 },
    weirdThreshold: { type: Number, default: 50, min: 0, max: 100 },
    followedTopics: [
      { _id: false, topic: String, expiresAt: String },
    ],
    sundayLongRead: {
      _id: false,
      date: String,
      itemId: String,
    },
  },
  { timestamps: true }
)

export const EditionFeed = mongoose.model<EditionFeedDoc>(
  'editionFeed',
  feedSchema
)
export const EditionItem = mongoose.model<EditionItemDoc>(
  'editionItem',
  itemSchema
)
export const Edition = mongoose.model<EditionDoc>('edition', editionSchema)
export const EditionSettings = mongoose.model<EditionSettingsDoc>(
  'editionSettings',
  settingsSchema
)
