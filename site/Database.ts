import axios from 'axios'
import { showToast } from './Toast'
import type { ArticlePosition } from './articlePosition'

export type { ArticlePosition }
import { ENTITY_NOTES_PAGE_SIZE } from './constants'

axios.defaults.withCredentials = true
// CSRF defence-in-depth: server rejects state-changing requests without
// this header (set automatically only by same-origin JS, never by a CSRF
// form post).
axios.defaults.headers.common['X-Requested-With'] = 'XMLHttpRequest'

// Surface server errors as toasts. 401s are handled separately by the
// validateAuth flow (which routes back to /login), so suppress them here
// to avoid a "Not authorized" toast on every page load before login.
// Aborted requests (StrictMode, route changes) are also silent.
// Identical error toasts are coalesced: background polls failing
// with the same 502 during a deploy toast once, not every poll.
const recentErrorToasts = new Map<string, number>()
function errorToast(message: string) {
  const now = Date.now()
  if (now - (recentErrorToasts.get(message) || 0) < 30000) return
  recentErrorToasts.set(message, now)
  showToast({ kind: 'error', message })
}

axios.interceptors.response.use(
  r => r,
  error => {
    if (axios.isCancel(error) || error?.code === 'ERR_CANCELED') {
      return Promise.reject(error)
    }
    // Background syncs (reading position) fail quietly: the local
    // copy stands and the next save retries.
    if ((error?.config as any)?.silent) return Promise.reject(error)
    const status = error?.response?.status
    if (status && status !== 401) {
      const message =
        error?.response?.data?.message ||
        error?.message ||
        `Request failed (${status})`
      errorToast(message)
    } else if (!status && error?.message && error?.code !== 'ERR_CANCELED') {
      errorToast(error.message)
    }
    return Promise.reject(error)
  },
)

export const types = {
  auth: 'auth',
  note: 'note',
  work: 'work',
  idea: 'idea',
  pile: 'pile',
  time: 'time',
}

// Parcel reliably inlines NODE_ENV but not arbitrary env vars in this
// project, so the API URL is switched in-code rather than read from .env.
// Prod traffic is served same-origin by nginx (location /api → server:3000),
// so a relative URL works there and avoids hardcoding the Pi's LAN address.
const url_api =
  process.env.NODE_ENV === 'production'
    ? '/api/'
    : 'http://localhost:3000/api/'

// Supported types: idea, auth, work, pile
export async function getSuggestions(type: string, search: string, withCounts = false, signal?: AbortSignal) {
  const data = { string: search }
  const opts = signal ? { signal } : {}

  if (!withCounts) {
    return axios.post(url_api + type + `/autocomplete`, data, opts)
  } else {
    return axios.post(url_api + type + `/autocomplete/with-counts`, data, opts)
  }
}

// Supported types: idea, auth, work, pile, note
export async function getInfo(type: string, Id: string) {
  return axios.get(url_api + type + `/${Id}`)
}

// Get note by nick in a single request
export async function getNoteByNick(nick: string) {
  return axios.get(url_api + 'note/nick/' + nick)
}

// Supported types: idea, auth, work, pile
export async function createRecord(type: string, name: string) {
  const data = { name: name }
  return axios.post(url_api + type, data)
}

// Supported types: note, work, idea, pile, auth
export async function updateRecord(type: string, id: string, params: object) {
  return axios.put(url_api + type + `/${id}`, params)
}

// Supported types: note, work, auth, idea, pile
export async function deleteRecord(type: string, id: string) {
  return axios.delete(url_api + type + `/${id}`)
}

// Supported combinations:
//   - idea from note
//   - pile from note
//   - pile from work
export async function removeFromRecord(removeType: string, removeId: string, fromType: string, fromId: string) {
  return axios.delete(
    url_api + fromType + '/' + fromId + '/' + removeType + '/' + removeId
  )
}

// Supported combinations:
//   - notes filtered by auth
//   - notes filtered by pile
//   - notes filtered by idea
//   - notes filtered by work
//   - works filtered by auth
//   - works filtered by pile
export async function getRecordsWithFilter(recordType: string, filterType: string, filterId: string) {
  return axios.get(
    url_api + filterType + '/' + filterId + '/' + recordType + 's'
  )
}

// One page of an entity's notes. The response's X-Total-Count header holds
// the full count; see notePageTotal.
export async function getNotesPageForEntity(
  filterType: string,
  filterId: string,
  page: number = 1,
  { reverse = false, pdf }: { reverse?: boolean; pdf?: 'linked' | 'unlinked' } = {}
) {
  return axios.get(url_api + filterType + '/' + filterId + '/notes', {
    params: { ...entityPageParams(page, reverse), ...(pdf ? { pdf } : {}) },
  })
}

// Notes about a person (an author), as opposed to notes by them.
export async function getNotesAboutAuthor(authorId: string) {
  return axios.get(url_api + 'auth/' + authorId + '/notes-about')
}

// Works this person edited or translated: { edited, translated } (#358).
export async function getAuthorCredits(authorId: string) {
  return axios.get(url_api + 'auth/' + authorId + '/credits')
}

// Notes in every given pile and with every given idea (#279), one page.
export async function getFilteredNotes(pileIds: string[], ideaIds: string[], page: number = 1) {
  return axios.get(url_api + 'note/filter', {
    params: {
      ...(pileIds.length ? { piles: pileIds.join(',') } : {}),
      ...(ideaIds.length ? { ideas: ideaIds.join(',') } : {}),
      ...entityPageParams(page),
    },
  })
}

// All notes for an author, including notes on their works
export async function getAllNotesForAuthor(authorId: string, page: number = 1) {
  return axios.get(url_api + 'auth/' + authorId + '/all-notes', {
    params: entityPageParams(page),
  })
}

function entityPageParams(page: number, reverse = false) {
  const p = Math.max(1, Number(page) || 1)
  return {
    skip: (p - 1) * ENTITY_NOTES_PAGE_SIZE,
    limit: ENTITY_NOTES_PAGE_SIZE,
    ...(reverse ? { reverse: 1 } : {}),
  }
}

// Total match count from a paged entity-notes response, or null if the
// endpoint doesn't report one.
export function notePageTotal(response: any): number | null {
  const raw = response?.headers?.['x-total-count']
  if (raw == null) return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

// Supported combinations:
//   - create auth and add to work
//   - create pile and add to work
//   - create idea and add to note
//   - create pile and add to note
export async function createAndLinkToRecord(
  createType: string,
  createName: string,
  recordType: string,
  recordId: string
) {
  const data = { name: createName }
  return axios.put(
    url_api + recordType + '/' + recordId + '/' + createType + '/create',
    data
  )
}

// See appendLinkToRecord and setLinkOnRecord for supported combinations
export async function addLinkToRecord(linkType: string, linkId: string, recordType: string, recordId: string) {
  if (linkType == types.idea || linkType == types.pile) {
    return appendLinkToRecord(linkType, linkId, recordType, recordId)
  } else if (linkType == types.work || linkType == types.auth) {
    return setLinkOnRecord(linkType, linkId, recordType, recordId)
  }
  return null
}

// Supported combinations:
//   - add idea to note
//   - add pile to note
//   - add pile to work
async function appendLinkToRecord(
  appendType: string,
  appendId: string,
  recordType: string,
  recordId: string
) {
  const data = { id: appendId }
  return axios.put(
    url_api + recordType + '/' + recordId + '/' + appendType,
    data
  )
}

// Supported combinations:
//   - set work on note
//   - set auth on note
//   - set auth on work
async function setLinkOnRecord(linkType: string, linkId: string, recordType: string, recordId: string) {
  var data = {}
  if (linkType == types.auth) {
    data = { author: linkId }
  } else if (linkType == types.work) {
    data = { work: linkId }
  }
  return axios.put(url_api + recordType + '/' + recordId, data)
}

// Image handling
export async function addImageToNote(
  noteId: string,
  image: File | Blob,
  filename?: string,
) {
  const data = new FormData()
  if (filename) data.append('image', image, filename)
  else data.append('image', image)
  return axios.put(url_api + 'note/' + noteId + '/image', data)
}

// Re-run OCR on a note's images (bulk endpoint, one note). Returns
// the OCR text, or '' when nothing was read.
export async function retryNoteOcr(noteId: string): Promise<string> {
  const response = await axios.post(url_api + 'note/bulk-ocr', {
    noteIds: [noteId],
  })
  const results = response.data?.data ?? response.data
  const first = Array.isArray(results) ? results[0] : null
  return first?.ocrText || ''
}

export async function deleteImage(noteId: string, imagePath: string) {
  const data = { filename: imagePath }
  return axios.delete(url_api + `note/${noteId}/image/`, { data: data })
}

export async function getImagesForNote(noteId: string, imageN: number) {
  return axios.get(url_api + 'note/' + noteId + '/images/' + imageN, {
    responseType: 'blob',
  })
}

// Page scans: photographed pages of a work → draft notes for review
export async function createScanBatch(workId: string) {
  return axios.post(url_api + 'scan', { work: workId })
}

export async function addPageToScan(batchId: string, image: File | Blob) {
  const data = new FormData()
  data.append('image', image)
  return axios.put(url_api + 'scan/' + batchId + '/pages', data)
}

export async function getScan(batchId: string) {
  return axios.get(url_api + 'scan/' + batchId)
}

export async function getScansForWork(workId: string) {
  return axios.get(url_api + 'scan/work/' + workId)
}

export async function deleteScan(batchId: string) {
  return axios.delete(url_api + 'scan/' + batchId)
}

export async function extractScan(batchId: string, rerun = false) {
  return axios.post(url_api + 'scan/' + batchId + '/extract', { rerun })
}

export async function getScanPageImage(batchId: string, pageId: string) {
  return axios.get(url_api + `scan/${batchId}/pages/${pageId}/image`, {
    responseType: 'blob',
  })
}

export async function updateScanDraft(
  draftId: string,
  fields: { text?: string; take?: string; pageLabel?: string }
) {
  return axios.put(url_api + 'scan/drafts/' + draftId, fields)
}

export async function splitScanDraft(draftId: string, at: number) {
  return axios.post(url_api + `scan/drafts/${draftId}/split`, { at })
}

export async function mergeScanDraftWithNext(draftId: string) {
  return axios.post(url_api + `scan/drafts/${draftId}/merge-next`, {})
}

export async function discardScanDraft(draftId: string) {
  return axios.delete(url_api + 'scan/drafts/' + draftId)
}

export async function approveScanDraft(draftId: string, allowNoPage = false) {
  return axios.post(url_api + `scan/drafts/${draftId}/approve`, { allowNoPage })
}

export async function approveAllScanDrafts(batchId: string, allowNoPage = false) {
  return axios.post(url_api + `scan/${batchId}/approve-all`, { allowNoPage })
}

// Generic Note Functions
export async function createNewNoteFromTitle(title: string) {
  const data = { title: title }
  return axios.post(url_api + 'note', data)
}

export async function createNewNoteForWork(workId: string) {
  const data = { work: workId }
  return axios.post(url_api + 'note', data)
}

// TODO: Create a one-request version of this
export async function createNewNoteWithImageForWork(workId: string, image: File | Blob, title: string) {
  const data = { title: title, work: workId }
  const createdNote = await axios.post(url_api + 'note', data)
  return addImageToNote(createdNote.data._id, image)
}

export async function unifiedSearch(query: string, limit = 50, signal?: AbortSignal) {
  const opts = signal ? { signal } : {}
  return axios.post(url_api + 'note/unified-search', { query, limit }, opts)
}

export async function getRecentNotes(page: number | string) {
  return axios.get(url_api + `note/all/` + page)
}

export async function getAllPiles() {
  return axios.get(url_api + `pile/all`)
}

export async function getEarliestNotesToFile(page: number | string) {
  return axios.get(url_api + `note/file/` + page)
}

// A review deck for flip: due cards plus some never reviewed.
// The deck is what's left of the day's quota, counted from local midnight.
export async function getRandomNotes() {
  const since = new Date()
  since.setHours(0, 0, 0, 0)
  return axios.get(url_api + `note/flip`, { params: { since: since.toISOString() } })
}

export async function reviewNote(id: string, rating: 'fast' | 'med' | 'slow') {
  return axios.post(url_api + `note/` + id + `/review`, { rating })
}

export async function getTitleSuggestion(noteID: string) {
  return axios.get(url_api + `note/` + noteID + `/title/suggest`)
}

export async function getIdeaSuggestions(noteID: string) {
  return axios.get(url_api + `note/` + noteID + `/ideas/suggest`)
}

export async function getNoteTextOCR(noteID: string) {
  return axios.get(url_api + `note/` + noteID + `/ocr`)
}

export async function bulkOcrForNotes(noteIds: string[]) {
  const data = { noteIds: noteIds }
  return axios.post(url_api + 'note/bulk-ocr', data)
}

export async function getMaintenanceTasks() {
  return axios.get(url_api + 'maintenance/')
}

export async function startMaintenanceTask(taskId: string, dryRun: boolean) {
  return axios.post(url_api + 'maintenance/' + taskId + '/run', { dryRun })
}

export async function getMaintenanceJob(jobId: string) {
  return axios.get(url_api + 'maintenance/jobs/' + jobId)
}

// Count one opening of a note's or work's page (#333). Best effort: a
// failed count shouldn't get in the way of reading.
export function recordOpened(type: string, id: string) {
  return axios.post(url_api + type + '/' + id + '/opened').catch(() => null)
}

export async function getStats() {
  return axios.get(url_api + 'stats')
}

export async function getTimeline(pileId?: string) {
  return axios.get(url_api + 'stats/timeline', {
    params: pileId ? { pile: pileId } : undefined,
  })
}

export async function getRecentItems(type: string) {
  return axios.get(url_api + 'stats/recent/' + type)
}

export async function bulkSuggestTitlesForNotes(noteIds: string[]) {
  const data = { noteIds: noteIds }
  return axios.post(url_api + 'note/bulk-suggest-titles', data)
}

export async function bulkGetNotesForMarkdown(noteIds: string[]) {
  const data = { noteIds: noteIds }
  return axios.post(url_api + 'note/bulk-markdown', data)
}

export async function getNoteNick(noteID: string) {
  return axios.put(url_api + `nick/note/` + noteID)
}

// What became of a deleted or merged record, by its old id (#384)
export async function getFormer(type: string, id: string) {
  return axios.get(url_api + `nick/former/${type}/${id}`)
}

export async function getWorkNick(workID: string) {
  return axios.put(url_api + `nick/work/` + workID)
}

export async function getIdeaNick(ideaID: string) {
  return axios.put(url_api + `nick/idea/` + ideaID)
}

export async function getAuthNick(authorID: string) {
  return axios.put(url_api + `nick/auth/` + authorID)
}

export async function getPileNick(pileID: string) {
  return axios.put(url_api + `nick/pile/` + pileID)
}

// Starred items (pins), stored on the server so they sync (see pinned.ts).
export async function getPins() {
  return (await axios.get(url_api + 'pin/')).data.data
}

// Send queued star and unstar changes; returns the starred list (#381)
export async function syncPins(changes: unknown[]) {
  return (await axios.post(url_api + 'pin/sync', { ops: changes })).data.data
}

// Nick lookups are cached for the session: a nick always names the same
// record, and caching lets a hover prefetch make the click instant. Failed
// lookups aren't kept.
const nickCache = new Map<string, Promise<any>>()
export async function getNick(nick: string) {
  let lookup = nickCache.get(nick)
  if (!lookup) {
    lookup = axios.get(url_api + `nick/` + nick)
    lookup.catch(() => nickCache.delete(nick))
    nickCache.set(nick, lookup)
  }
  return lookup
}

export async function getAuthentication(password: string) {
  const data = { username: 'commonplace', password: password }
  return axios.post(url_api + `user/auth`, data)
}

export async function getAuthStatus() {
  return axios.get(url_api + `user/me`)
}

export async function logout() {
  return axios.post(url_api + `user/logout`)
}

export async function importNotesForWork(notesText: string, workID: string) {
  const data = { notesText: notesText }
  return axios.put(url_api + 'note/import/work/' + workID, data)
}

export async function importNotesCsv(importList: string) {
  const data = { importList: importList }
  return axios.put(url_api + 'note/import/csv', data)
}

export async function importNotesInstapaper(importList: string) {
  const data = { importList: importList }
  return axios.put(url_api + 'note/import/instapaper', data)
}

export async function importNotesKindle(importList: string) {
  const data = { importList: importList }
  return axios.put(url_api + 'note/import/kindle', data)
}


export async function addNoteLinkToNote(leftNick: string, rightNick: string) {
  const data = { leftNoteNick: leftNick, rightNoteNick: rightNick }
  return axios.put(url_api + 'link/', data)
}

export async function getLinkedNotes(noteId: string) {
  return axios.get(url_api + 'link/note/' + noteId)
}

// Notes nearest this note by stored-embedding cosine similarity,
// best first. Ask for more than will be shown so dropping linked
// duplicates still leaves a full list.
export async function getRelatedNotes(noteId: string, limit = 30, signal?: AbortSignal) {
  const opts = signal ? { signal, params: { limit } } : { params: { limit } }
  return axios.get(url_api + 'note/' + noteId + '/related', opts)
}

// Remove the link between two notes, in either order (#371)
export async function unlinkNotes(noteId: string, otherId: string) {
  return axios.delete(url_api + 'link/between/' + noteId + '/' + otherId)
}

// Time logging: minutes spent reading or writing, labelled with a title,
// a pile, or both. Summaries come from /time/summary for a reference day.
export async function getTimeEntries(params: {
  from?: string
  to?: string
  kind?: string
  pile?: string
  limit?: number
} = {}) {
  return axios.get(url_api + 'time/', { params })
}

export async function getTimeSummary(date?: string) {
  return axios.get(url_api + 'time/summary', { params: date ? { date } : {} })
}

export async function getRecentSubjects(limit = 20) {
  return axios.get(url_api + 'time/recent-subjects', { params: { limit } })
}

export async function createTimeEntry(body: {
  title?: string
  pile?: string | null
  work?: string | null
  kind: string
  minutes: number | string
  date?: string
  startedAt?: string
  endedAt?: string
  startedBy?: string | null
  endedBy?: string | null
  notes?: string
}, trigger = 'unknown') {
  return axios.post(url_api + 'time/', body, {
    headers: { 'X-Client-App': 'commonplace-web', 'X-Timer-Trigger': trigger },
  })
}

export async function getTimeEntry(id: string) {
  return axios.get(url_api + 'time/' + id)
}

// The shared running timer: server state so every client (web, iOS,
// Mac) sees the same timer running, not per-device local copies.
export async function getRunningTimer() {
  // Polled every 5s in the top bar: silent, or a deploy's 502s
  // toast on every poll.
  return axios.get(url_api + 'time/timer', { silent: true } as any)
}

export async function setRunningTimer(
  timer: { key: string; kind: string; label?: string; startedAt: string; startedBy?: string },
  trigger = 'explicit-start'
) {
  // Explicit intent + expected state: the server rejects a start
  // that would silently replace or resurrect a timer (local state
  // never authorizes a start).
  return axios.put(
    url_api + 'time/timer',
    { ...timer, intent: 'explicit-start', expectedStartedAt: null },
    { headers: { 'X-Client-App': 'commonplace-web', 'X-Timer-Trigger': trigger } }
  )
}

export async function clearRunningTimer(expectedStartedAt?: string, trigger = 'discard') {
  return axios.delete(url_api + 'time/timer', {
    headers: {
      'X-Client-App': 'commonplace-web',
      'X-Timer-Trigger': trigger,
      ...(expectedStartedAt
        ? { 'X-Timer-Expected-Started-At': expectedStartedAt }
        : {}),
    },
  })
}

// The timer audit trail: every start/stop/discard/rejection with
// which application did it, newest first.
export async function getTimerAudit(limit = 30) {
  return axios.get(url_api + 'time/timer-audit', { params: { limit } })
}

// Read later: saved articles (the Instapaper-style queue at /articles).
// Saving a URL fetches and extracts it server-side and creates the
// article's Work; highlighting a passage creates a Note on that Work.
// Queue state is pile-derived server-side: the Work sits in the
// "Read Later" pile (unread), the "Read Later: Archive" pile
// (archived), or neither (none). PUT {state} moves it between piles;
// there is no 'reading' state, only progress.
export type ArticleState = 'unread' | 'archived' | 'none'
export type ArticleFetchStatus = 'ok' | 'partial' | 'failed' | string

export interface ArticleHighlight {
  _id: string
  // The note this highlight created: an id, or a populated note object.
  note?: string | { _id: string } | null
  text: string
  prefix?: string | null
  suffix?: string | null
  createdAt?: string
}

export interface Article {
  _id: string
  title?: string | null
  byline?: string | null
  siteName?: string | null
  url: string
  // The article's Work: an id, or a populated work object.
  work?: string | { _id: string; name?: string } | null
  markdown?: string | null
  readingMinutes?: number | null
  wordCount?: number | null
  savedAt?: string | null
  createdAt?: string | null
  progress?: number | null
  // Unified reading/listening position (full payload only).
  position?: ArticlePosition | null
  state?: ArticleState | string | null
  fetchStatus?: ArticleFetchStatus | null
  fetchError?: string | null
  highlightCount?: number | null
  highlights?: ArticleHighlight[]
  // The Work's piles/ideas, when the server includes them (reader header).
  workPiles?: Array<{ _id: string; name: string }>
  workIdeas?: Array<{ _id: string; name: string }>
  workAuthors?: Array<{ _id: string; name: string }>
  workYear?: number | null
  workOutlet?: string | null
  publishedAt?: string | null
  // Set on the save response when the URL was already in the queue.
  existed?: boolean
  upgraded?: boolean
  outcome?: 'created' | 'upgraded' | 'already-saved'
  // Listening render summary (full contract: getArticleTts).
  tts?: {
    status: ArticleTtsStatus | string
    mock: boolean
    voiceId?: string | null
    voiceName?: string | null
    voiceAge?: number | null
    authorGender?: string | null
    authorAge?: number | null
    ageBasis?: string | null
    introText?: string | null
    durationSeconds?: number | null
    positionSeconds: number
    error?: string | null
    chunksReady?: number
    chunksTotal?: number | null
  } | null
}

// The article endpoints may return the record bare, wrapped in the
// usual { data } envelope, or (for save/highlight) alongside flags like
// `existed`. Unwrap all three shapes the same way.
export function articleFromResponse(data: any): Article | null {
  if (!data || typeof data !== 'object') return null
  if (data.article) return { ...data.article, existed: data.existed, upgraded: data.upgraded, outcome: data.outcome }
  if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) {
    const inner = articleFromResponse(data.data)
    if (inner) return { ...inner, existed: inner.existed ?? data.existed, upgraded: inner.upgraded ?? data.upgraded, outcome: inner.outcome ?? data.outcome }
  }
  return data._id ? data : null
}

export function articlesFromResponse(data: any): Article[] {
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.data)) return data.data
  if (Array.isArray(data?.articles)) return data.articles
  return []
}

// A highlight creation returns { highlight, note, existed? } in some
// wrapping; normalize to the highlight with its note id attached.
export function highlightFromResponse(
  data: any,
): { highlight: ArticleHighlight | null; existed: boolean } {
  const body = data?.data && typeof data.data === 'object' ? data.data : data
  const highlight = body?.highlight || (body?._id && body?.text ? body : null)
  if (!highlight) return { highlight: null, existed: !!body?.existed }
  const note = highlight.note ?? body.note ?? body.noteId ?? null
  return {
    highlight: { ...highlight, note },
    existed: !!(body.existed ?? highlight.existed),
  }
}

export function articleWorkId(article: Article | null | undefined): string | null {
  const work = article?.work
  if (!work) return null
  return typeof work === 'string' ? work : work._id || null
}

export function highlightNoteId(
  highlight: ArticleHighlight | null | undefined,
): string | null {
  const note: any = highlight?.note ?? (highlight as any)?.noteId
  if (!note) return null
  return typeof note === 'string' ? note : note._id || null
}

export async function createArticle(url: string) {
  return axios.post(url_api + 'article', { url })
}

export async function getArticles(
  state: 'unread' | 'archived' | 'all' = 'unread',
  audio?: 'ready',
) {
  return axios.get(url_api + 'article', {
    params: audio ? { state, audio } : { state },
  })
}

export async function getArticle(id: string) {
  return axios.get(url_api + 'article/' + id)
}

// The article for a work, or null. The endpoint answers 200
// {data:null} when there is none, so checking never toasts.
export async function getArticleByWork(workId: string): Promise<Article | null> {
  const response = await axios.get(url_api + 'article/by-work/' + workId)
  return articleFromResponse(response.data)
}

export async function updateArticle(
  id: string,
  fields: {
    state?: 'unread' | 'archived'
    progress?: number
    markdown?: string
    title?: string
  },
) {
  return axios.put(url_api + 'article/' + id, fields)
}

export async function refetchArticle(id: string) {
  return axios.post(url_api + 'article/' + id + '/refetch')
}

export async function deleteArticle(id: string) {
  return axios.delete(url_api + 'article/' + id)
}

export async function createArticleHighlight(
  id: string,
  highlight: {
    text: string
    prefix?: string
    suffix?: string
    take?: string
    ideaIds?: string[]
    newIdeaNames?: string[]
    pileIds?: string[]
    newPileNames?: string[]
  },
) {
  return axios.post(url_api + 'article/' + id + '/highlight', highlight)
}

// Default removes the mark only, keeping the note. deleteNote is the
// undo path for a just-made highlight: mark and note both go.
export async function deleteArticleHighlight(
  id: string,
  highlightId: string,
  { deleteNote = false }: { deleteNote?: boolean } = {},
) {
  return axios.delete(url_api + 'article/' + id + '/highlight/' + highlightId, {
    params: deleteNote ? { deleteNote: 1 } : undefined,
  })
}

// PDFs attached to Works. Bytes live on the server, content-addressed;
// highlights are Note anchors (page + normalized line rects) drawn as
// an overlay by the viewer — never written into the PDF.
export interface PdfRect {
  x: number
  y: number
  w: number
  h: number
}

// One freehand stroke on a PDF page: normalized points (0-1,
// origin top-left), width as a fraction of page width.
export interface PdfPoint {
  x: number
  y: number
}

export interface PdfStroke {
  points: PdfPoint[]
  width: number
}

export interface PdfHighlight {
  _id: string
  note: string
  work?: string
  page: number
  rects: PdfRect[]
  quote: string
  color?: string
  kind?: 'text' | 'ocr' | 'ink'
  // Ink only; rects holds the strokes' bounding box.
  strokes?: PdfStroke[]
  piece?: number
  createdAt?: string
  // From the Note, for the reader bar.
  take?: string
  ideas?: Array<{ _id: string; name: string }>
  piles?: Array<{ _id: string; name: string }>
}

export interface PdfFileRecord {
  _id: string
  sha256: string
  filename: string
  size: number
  pageCount?: number | null
  works?: string[]
  workRecords?: Array<{ _id: string; name?: string }>
  highlightCount?: number
  // Where reading stopped, synced across devices; updatedAt is the
  // saving client's stamp (ISO). Latest stamp wins server-side.
  readingPosition?: { page: number; updatedAt: string } | null
  createdAt?: string
}

function pdfFromResponse(data: any): PdfFileRecord | null {
  const body = data?.data && typeof data.data === 'object' ? data.data : data
  const pdf = body?.pdf ?? body
  return pdf && pdf._id ? pdf : null
}

export async function listPdfsForWork(workId: string): Promise<PdfFileRecord[]> {
  const response = await axios.get(url_api + 'pdf/by-work/' + workId)
  const body = response.data?.data ?? response.data
  return Array.isArray(body) ? body : []
}

export async function getPdf(id: string): Promise<PdfFileRecord | null> {
  const response = await axios.get(url_api + 'pdf/' + id)
  return pdfFromResponse(response.data)
}

export async function uploadPdf(
  workId: string,
  file: File,
): Promise<{ pdf: PdfFileRecord | null; existed: boolean }> {
  const form = new FormData()
  form.append('pdf', file)
  form.append('workId', workId)
  const response = await axios.post(url_api + 'pdf', form)
  return {
    pdf: pdfFromResponse(response.data),
    existed: !!(response.data?.data?.existed ?? response.data?.existed),
  }
}

export async function deletePdf(id: string) {
  return axios.delete(url_api + 'pdf/' + id)
}

export function pdfFileUrl(id: string): string {
  return url_api + 'pdf/' + id + '/file'
}

export async function updatePdfPageCount(id: string, pageCount: number) {
  return axios.put(url_api + 'pdf/' + id, { pageCount })
}

// Report where reading stopped. updatedAt is this client's stamp
// in epoch ms (0 = age unknown, a pre-sync local position being
// seeded). A stale stamp comes back applied:false with the
// winning position; failures are silent — localStorage holds the
// position and the next save retries.
export async function updatePdfReadingPosition(
  id: string,
  page: number,
  updatedAt: number,
): Promise<{
  position: { page: number; updatedAt: string } | null
  applied: boolean
}> {
  const response = await axios.put(
    url_api + 'pdf/' + id + '/position',
    { page, updatedAt },
    { silent: true } as any,
  )
  const body = response.data?.data ?? response.data
  return {
    position: body?.position ?? null,
    applied: !!body?.applied,
  }
}

// Same write on page hide/unload, where axios cannot promise
// delivery: fetch keepalive lets the request outlive the page.
export function flushPdfReadingPosition(
  id: string,
  page: number,
  updatedAt: number,
) {
  try {
    void fetch(url_api + 'pdf/' + id + '/position', {
      method: 'PUT',
      credentials: 'include',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ page, updatedAt }),
    }).catch(() => {})
  } catch {}
}

export async function listPdfHighlights(id: string): Promise<PdfHighlight[]> {
  const response = await axios.get(url_api + 'pdf/' + id + '/highlights')
  const body = response.data?.data ?? response.data
  return Array.isArray(body) ? body : []
}

export async function createPdfHighlight(
  id: string,
  highlight: {
    page: number
    rects: PdfRect[]
    quote: string
    workId?: string
    kind?: 'text' | 'ocr' | 'ink'
    strokes?: PdfStroke[]
    noteId?: string
    piece?: number
  },
): Promise<{ highlight: PdfHighlight | null; existed: boolean }> {
  const response = await axios.post(url_api + 'pdf/' + id + '/highlight', highlight)
  const body = response.data?.data ?? response.data
  return {
    highlight: body?.highlight ?? null,
    existed: !!body?.existed,
  }
}

// Grow an ink mark: send the full stroke list; the server
// re-derives the bounding rect.
export async function updatePdfHighlightStrokes(
  id: string,
  highlightId: string,
  strokes: PdfStroke[],
) {
  return axios.put(url_api + 'pdf/' + id + '/highlight/' + highlightId, {
    strokes,
  })
}

export async function updatePdfHighlightQuote(
  id: string,
  highlightId: string,
  quote: string,
) {
  return axios.put(url_api + 'pdf/' + id + '/highlight/' + highlightId, {
    quote,
  })
}

// Deletes the anchor and, by default, the Note it created (undo /
// delete). keepNote removes only the mark (pin-to-append undo of one
// piece of a multi-mark note).
export async function deletePdfHighlight(
  id: string,
  highlightId: string,
  { keepNote = false }: { keepNote?: boolean } = {},
) {
  return axios.delete(url_api + 'pdf/' + id + '/highlight/' + highlightId, {
    params: keepNote ? { deleteNote: 0 } : undefined,
  })
}

// OCR text of a note's images without writing it (used when the
// note already has text auto-OCR may not overwrite, e.g. pinned).
export async function ocrNoteText(noteId: string): Promise<string> {
  const response = await axios.get(url_api + 'note/' + noteId + '/ocr')
  const body = response.data?.data ?? response.data
  return typeof body === 'string' ? body : ''
}

// A plain Note on a PDF page: same Note create as elsewhere, with
// the Work and the page recorded (Note.page is a string field).
export async function createNoteForWorkPage(workId: string, page: number) {
  const response = await axios.post(url_api + 'note', {
    work: workId,
    page: String(page),
  })
  return response.data?._id ? response.data : response.data?.data
}

// Scoped bookmarklet save token: can save articles via
// POST /api/article/save and nothing else. Plaintext comes back once,
// on create/rotate; status never includes it.
export interface ArticleSaveTokenStatus {
  exists: boolean
  label?: string
  createdAt?: string | null
  lastUsedAt?: string | null
  // Only on the create/rotate response.
  token?: string
}

function saveTokenFromResponse(data: any): ArticleSaveTokenStatus {
  const body = data?.data && typeof data.data === 'object' ? data.data : data
  return body && typeof body === 'object' ? body : { exists: false }
}

export async function getArticleSaveTokenStatus(): Promise<ArticleSaveTokenStatus> {
  const response = await axios.get(url_api + 'article/save-token')
  return saveTokenFromResponse(response.data)
}

export async function createArticleSaveToken(): Promise<ArticleSaveTokenStatus> {
  const response = await axios.post(url_api + 'article/save-token')
  return saveTokenFromResponse(response.data)
}

export async function deleteArticleSaveToken(): Promise<ArticleSaveTokenStatus> {
  const response = await axios.delete(url_api + 'article/save-token')
  return saveTokenFromResponse(response.data)
}

// Listening (TTS): server-rendered audio for an article, cached
// server-side. POST starts a render (idempotent — a ready render of
// the same text/voice/model returns at once and never re-bills);
// poll GET until status is ready/failed. Without a server API key
// the audio is mock placeholder tones and `mock` says so.
export type ArticleTtsStatus = 'none' | 'queued' | 'rendering' | 'ready' | 'failed'

export interface ArticleTtsChunk {
  index: number
  chars: number
  charStart: number
  startSeconds: number
  durationSeconds: number
  audioUrl: string
}

export interface ArticleTts {
  articleId: string
  status: ArticleTtsStatus
  mode: 'mock' | 'live'
  mock: boolean
  modelId?: string | null
  voiceId?: string | null
  voiceName?: string | null
  voiceAge?: number | null
  authorGender?: string | null
  voiceBasis?: string | null
  authorAge?: number | null
  ageBasis?: string | null
  introText?: string | null
  chars?: number | null
  chunks?: number | null
  // Progressive playback: chunks synthesized so far (empty on legacy
  // ready renders, which play via audioUrl), the playable frontier,
  // and the estimated full duration while rendering.
  chunksTotal?: number | null
  chunksReady?: number
  chunkList?: ArticleTtsChunk[]
  renderedSeconds?: number | null
  estDurationSeconds?: number | null
  durationSeconds?: number | null
  estCostUsd?: number | null
  error?: string | null
  positionSeconds: number
  audioUrl?: string | null
  alignmentUrl?: string | null
}

export interface ArticleTtsWord {
  w: string
  start: number
  end: number
  charStart: number
  charEnd: number
  // TTS alignment v2 (#600): true when the word came from a
  // vision-LLM image description, which is not in the article
  // body. Absent on body words and on pre-v2 cached payloads.
  imageDescription?: boolean
}

export interface ArticleTtsAlignment {
  duration: number
  mock: boolean
  words: ArticleTtsWord[]
  // False while rendering: words cover only the chunks ready so far.
  complete?: boolean
  chunksReady?: number | null
  chunksTotal?: number | null
}

function ttsFromResponse(data: any): ArticleTts {
  const body = data?.data && typeof data.data === 'object' ? data.data : data
  return body as ArticleTts
}

export async function getArticleTts(id: string): Promise<ArticleTts> {
  const response = await axios.get(url_api + 'article/' + id + '/tts')
  return ttsFromResponse(response.data)
}

export async function startArticleTts(id: string): Promise<ArticleTts> {
  const response = await axios.post(url_api + 'article/' + id + '/tts', {})
  return ttsFromResponse(response.data)
}

export async function getArticleTtsAlignment(
  id: string,
): Promise<ArticleTtsAlignment> {
  const response = await axios.get(url_api + 'article/' + id + '/tts/alignment')
  return response.data as ArticleTtsAlignment
}

export async function putArticleTtsPosition(
  id: string,
  positionSeconds: number,
): Promise<ArticleTts> {
  const response = await axios.put(url_api + 'article/' + id + '/tts/position', {
    positionSeconds,
  })
  return ttsFromResponse(response.data)
}

// Unified reading/listening position: one canonical spot per
// article, latest activity wins (see site/articlePosition.ts).
// Report whichever the client knows — reading anchor + scroll
// fraction, or listening seconds — with the activity stamp in
// epoch ms. A stale stamp comes back applied:false with the
// winning position; failures are silent, the local copy stands.
export interface ArticlePositionReport {
  source: 'read' | 'listen'
  updatedAt: number
  anchorText?: string
  progress?: number
  positionSeconds?: number
  charOffset?: number
}

export async function getArticlePosition(
  id: string,
): Promise<ArticlePosition | null> {
  const response = await axios.get(url_api + 'article/' + id + '/position', {
    silent: true,
  } as any)
  const body = response.data?.data ?? response.data
  return body?.position ?? null
}

export async function putArticlePosition(
  id: string,
  report: ArticlePositionReport,
): Promise<{ position: ArticlePosition | null; applied: boolean }> {
  const response = await axios.put(
    url_api + 'article/' + id + '/position',
    report,
    { silent: true } as any,
  )
  const body = response.data?.data ?? response.data
  return { position: body?.position ?? null, applied: !!body?.applied }
}

// Same write on page hide/unload, where axios cannot promise
// delivery: fetch keepalive lets the request outlive the page.
export function flushArticlePosition(id: string, report: ArticlePositionReport) {
  try {
    void fetch(url_api + 'article/' + id + '/position', {
      method: 'PUT',
      credentials: 'include',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify(report),
    }).catch(() => {})
  } catch {}
}

// Same-origin audio URL for <audio>: the session cookie rides along
// automatically. (iOS cannot do this with a bare AVPlayer URL — it
// passes the cookies explicitly; see ArticleListenPlayer.swift.)
export function articleTtsAudioUrl(id: string): string {
  return url_api + 'article/' + id + '/tts/audio'
}

export function articleTtsChunkAudioUrl(id: string, index: number): string {
  return url_api + 'article/' + id + '/tts/chunks/' + index + '/audio'
}


// Writing pieces (server persistence)
export async function uploadWritingImage(image: File | Blob, filename?: string) {
  const data = new FormData()
  if (filename) data.append('image', image, filename)
  else data.append('image', image)
  return axios.post(url_api + 'writing/image', data)
}
export async function getWritingPieces() {
  return axios.get(url_api + 'writing', { silent: true } as any)
}
export async function saveWritingPiece(piece: any) {
  return axios.put(url_api + 'writing/' + encodeURIComponent(piece.id), piece, { silent: true } as any)
}
export async function importWritingPieces(pieces: any[]) {
  return axios.post(url_api + 'writing/import', { pieces }, { silent: true } as any)
}
export async function getWritingConfig() {
  return axios.get(url_api + 'writing/config', { silent: true } as any)
}
export async function saveWritingConfig(dislikedPhrases: string[]) {
  return axios.put(url_api + 'writing/config', { dislikedPhrases }, { silent: true } as any)
}

export async function getWritingRelated(text: string) {
  return axios.post(url_api + 'writing/related', { text })
}
