import axios from 'axios'
// Side-effect import: Database sets axios credentials + CSRF header.
import './Database'

// Edition API client. Same origin in prod, dev server locally —
// mirrors Database.ts url_api.
const url_api =
  process.env.NODE_ENV === 'production'
    ? '/api/edition/'
    : 'http://localhost:3000/api/edition/'

export interface EditionStory {
  _id: string
  title: string
  url: string
  author?: string
  outlet?: string
  publishedAt?: string
  summary: string
  markdown?: string
  dek: string
  wordCount: number
  summaryOnly: boolean
  section?: string
  topic?: string
  longTermImportance?: number
  longTermRationale?: string
  interestingness?: number
  /** Translated display: title/dek in English, original kept. */
  translated?: boolean
  originalTitle?: string | null
  originalDek?: string | null
  language?: string | null
  /** Optional ranking signals; absent in older payloads. */
  vitriol?: number
  vitriolScore?: number
  vitriolRationale?: string
  weirdness?: number | null
  disagreement?: string | null
  isUpdate?: boolean
  updateOfDate?: string | null
  novelty?: number | null
  followedTopic?: string | null
  correction?: boolean
  sourceKind?: string
  why?: {
    score: number | null
    longTermImportance: number | null
    interestingness: number | null
    vitriol: number | null
    weirdness: number | null
    affinity: number | null
    novelty: number | null
    followedTopic: string | null
    updateOfDate: string | null
    rationale: string | null
    reasons: string[]
    breakdown: Record<string, number>
  }
  feedback?: number
  feedbackComment?: string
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
  readAt?: string
  dismissedAt?: string
  emailedAt?: string
  readLaterAt?: string
  highlightCount: number
  lookedAt: boolean
  /** Must-read story: carries across editions until handled. */
  mustRead?: boolean
  handled?: boolean
  firstEditionDate?: string | null
  ageLabel?: string
  work?: string
  article?: string
}

export interface EditionPayload {
  edition: {
    date: string
    number: number
    feedCount: number
    storyCount: number
    failures: Array<{ feedTitle: string; error: string }>
    grouping?: string
    windowStart?: string
    windowEnd?: string
    weather?: { label: string } | null
    thinDay?: boolean
  } | null
  weather?: { label: string; condition: string; highF: number; lowF: number } | null
  thinDay?: boolean
  sundayLongRead?: EditionStory | null
  stillToRead?: EditionStory[]
  stillToReadCount?: number
  frontLead?: EditionStory | null
  frontSecondary?: EditionStory[]
  frontBriefs?: EditionStory[]
  sections?: Array<{
    section: string
    lead: EditionStory | null
    stories: EditionStory[]
  }>
  alsoInFeeds?: EditionStory[]
  alsoInFeedsCount?: number
  lookedAt?: number
  total?: number
  /** Today payload only: date key, whether today publishes, the
   *  next publish date, and (non-publish day) that the edition
   *  shown is the most recent one, plus the holiday if any.
   *  Dates only — no fetch/publish clock time is shown. */
  today?: string
  isPublishDay?: boolean
  showingLatest?: boolean
  nextEditionDate?: string | null
  holidayName?: string | null
  latestDate?: string | null
  feedCount?: number
}

export interface EditionFeed {
  _id: string
  title: string
  /** 'rss' fetched feed or 'intake' pseudo-feed (scheduled-job
   *  source, listed distinctly in Feeds). */
  type?: string
  xmlUrl: string
  sourceWeight: number
  mustRead: boolean
  /** Translate displayed title/dek to English. */
  translate?: boolean
  language?: string
  enabled: boolean
  lastFetchedAt?: string
  lastIntakeAt?: string
  lastError?: string
  health?: {
    lastSuccessAt: string | null
    contributed: number
    inPaper: number
    paperShare: number
  }
  /** All-time per-feed scoring (trim candidates suggest only). */
  stats?: {
    fetched: number
    placed: number
    alsoInFeeds: number
    clustered: number
    read: number
    saved: number
    dismissed: number
    thumbsUp: number
    thumbsDown: number
    emailed: number
    looseEnds: number
    editionsActive: number
    editionsSincePlaced: number | null
    lastPlacedDate: string | null
    lastSavedDate: string | null
    placementRate: number | null
    saveRate: number | null
    trimCandidate: boolean
    trimReasons: string[]
  }
}

const data = <T,>(p: Promise<{ data: { data: T } }>) =>
  p.then((r) => r.data.data)

/**
 * Result of saving a story to Read Later (POST .../read-later) or
 * opening it (POST .../read). The read endpoint is gaining the
 * save-to-Read-Later behaviour server-side; until it returns an
 * article id, callers fall back to the read-later endpoint, which
 * already returns { articleId, workId }. All id/route fields are
 * optional so older payloads keep working.
 */
export interface EditionReadResult {
  read?: boolean
  inReadLater?: boolean
  articleId?: string
  workId?: string
  article?: string | { _id?: string }
  route?: string
  path?: string
  readerRoute?: string
  readLaterRoute?: string
}

/**
 * Read Later reader route for a save/read result, or null when the
 * result carries nothing routable. The reader is /article/:id
 * (App.tsx); /articles is its queue list. Only internal article
 * routes are trusted from route-shaped fields — a story's original
 * external URL must never be mistaken for the reader.
 */
export function readLaterRoute(
  result: EditionReadResult | null | undefined,
  fallbackArticleId?: string
): string | null {
  const r = (result ?? {}) as Record<string, unknown>
  for (const key of ['readerPath', 'route', 'path', 'readerRoute', 'readLaterRoute']) {
    const v = r[key]
    if (
      typeof v === 'string' &&
      (v === '/articles' || /^\/article\/[^/?#]+([?#].*)?$/.test(v))
    ) {
      return v
    }
  }
  const article = r.article
  const id =
    (typeof r.articleId === 'string' && r.articleId) ||
    (typeof r.article_id === 'string' && r.article_id) ||
    (typeof article === 'string' && article) ||
    (article && typeof article === 'object'
      ? (article as { _id?: string })._id
      : undefined) ||
    fallbackArticleId
  return id ? '/article/' + encodeURIComponent(id) : null
}

export interface EditionSettings {
  fetchTime: string
  /** IANA zone edition dates are reckoned in. */
  timeZone?: string
  /** Weekday numbers (0 = Sunday .. 6 = Saturday) the scheduled
   *  fetch/publish runs on; default Mon-Fri. Optional so older
   *  payloads keep working (UI defaults them). */
  publishDays?: number[]
  /** Skip US federal holidays (observed dates); default true. */
  skipHolidays?: boolean
  sections: string[]
  sectionOrder: string[]
  weights: Record<string, number>
  /** Optional: per-section story cap, when the server supports it. */
  sectionCap?: number
  perSectionCap?: number
  sectionCaps?: Record<string, number>
  /** Optional: vitriol ranking weight (or weights.vitriol). */
  vitriolWeight?: number
  weatherLat?: number | null
  weatherLon?: number | null
  weatherPlace?: string
  weirdCap?: number
  weirdThreshold?: number
  followedTopics?: Array<{ topic: string; expiresAt: string }>
  feedbackSummary: {
    liked: Array<{ kind: string; label: string; value: number }>
    disliked: Array<{ kind: string; label: string; value: number }>
    recentComments?: Array<{
      value: number
      comment: string
      title: string
      feedbackAt: string
    }>
  }
  /** Publish window: next edition covers items published after
   *  nextWindowStart (last standard edition's generation). */
  window?: {
    lastEditionDate: string | null
    lastWindowStart: string | null
    lastWindowEnd: string | null
    nextWindowStart: string | null
  }
}

export const getToday = () =>
  data<EditionPayload>(axios.get(url_api + 'today'))
export const getEdition = (date: string) =>
  data<EditionPayload>(axios.get(url_api + date))
export const getArchive = () =>
  data<{ editions: Array<{ date: string; number: number; storyCount: number }> }>(
    axios.get(url_api + 'archive')
  )
export const getStory = (id: string) =>
  data<EditionStory>(axios.get(url_api + 'story/' + id))
export const markRead = (id: string) =>
  data<EditionReadResult>(axios.post(url_api + `story/${id}/read`, {}))
// Read = save to Read Later and open it there; same endpoint as
// markRead, named for the action. May return the article id/route.
export const readStory = (id: string) =>
  data<EditionReadResult>(axios.post(url_api + `story/${id}/read-now`, {}))
export const dismiss = (id: string, undo = false) =>
  data(axios.post(url_api + `story/${id}/dismiss`, { undo }))
// Record-only marker: email itself is a mailto: link (editionMailto.ts)
// sent from the user's mail app; this just records it was opened.
export const markEmailOpened = (id: string) =>
  data<{ emailOpened: boolean }>(axios.post(url_api + `story/${id}/email`, {}))
export const markLooseEnds = (id: string, undo = false) =>
  data(axios.post(url_api + `story/${id}/loose-ends`, { undo }))
export const readLater = (id: string) =>
  data<EditionReadResult & { inReadLater: boolean }>(
    axios.post(url_api + `story/${id}/read-later`, {})
  )
export const undoReadLater = (id: string) =>
  data(axios.delete(url_api + `story/${id}/read-later`))
export const highlight = (
  id: string,
  body: {
    text: string
    prefix?: string
    suffix?: string
    take?: string
    ideaIds?: string[]
    pileIds?: string[]
  }
) =>
  data<{ highlight: { _id: string; note: string }; existed: boolean }>(
    axios.post(url_api + `story/${id}/highlight`, body)
  )
export const deleteHighlight = (id: string, highlightId: string) =>
  data(
    axios.delete(url_api + `story/${id}/highlight/${highlightId}`, {
      params: { deleteNote: 1 },
    })
  )
export const reassignSection = (id: string, section: string) =>
  data(axios.post(url_api + `story/${id}/section`, { section }))
// Thumbs up/down with optional why-comment; 0 clears both.
// Applies from the next edition.
export const setFeedback = (
  id: string,
  value: 1 | -1 | 0,
  comment?: string
) =>
  data<{ feedback?: number; feedbackComment?: string }>(
    axios.post(url_api + `story/${id}/feedback`, {
      value,
      ...(comment !== undefined ? { comment } : {}),
    })
  )
export const resetFeedback = () =>
  data<{ cleared: number }>(axios.post(url_api + 'feedback/reset', {}))

export const listFeeds = () =>
  data<{ feeds: EditionFeed[] }>(axios.get(url_api + 'feeds'))
export const createFeed = (body: Record<string, unknown>) =>
  data(axios.post(url_api + 'feeds', body))
export const updateFeed = (id: string, body: Record<string, unknown>) =>
  data(axios.put(url_api + 'feeds/' + id, body))
export const deleteFeed = (id: string) =>
  data(axios.delete(url_api + 'feeds/' + id))
export const importOpml = (opml: string) =>
  data<{ added: number; existed: number; total: number }>(
    axios.post(url_api + 'feeds/opml', { opml })
  )
export const getSettings = () =>
  data<EditionSettings>(axios.get(url_api + 'settings'))
export const updateSettings = (body: Record<string, unknown>) =>
  data(axios.put(url_api + 'settings', body))
// No fetch-now/regenerate UI by design; POST /fetch is API-only
// and regenerate is the server CLI.
export const followTopic = (topic: string, days?: number) =>
  data(axios.post(url_api + 'topics/follow', { topic, days }))
export const unfollowTopic = (topic: string) =>
  data(axios.post(url_api + 'topics/unfollow', { topic }))
