// Bare tweet links become notes with the tweet in them (#344).
//
// X's own API needs a paid key; FxTwitter's public JSON API (the
// embed service behind fxtwitter.com links) needs no auth and
// returns the tweet text, author, and date for a status URL. If it
// is unreachable or the tweet is gone, callers get null and the
// note keeps just its link — fetching must never block a save.
import Note from '../resources/note/note.model.js'

export interface TweetRef {
  user: string
  id: string
}

export interface FetchedTweet {
  text: string
  authorName: string | null
  authorScreenName: string | null
  year: number | null
  url: string
}

const TWEET_HOSTS = new Set([
  'twitter.com', 'www.twitter.com', 'mobile.twitter.com',
  'x.com', 'www.x.com',
])

export function parseTweetStatusUrl(raw: string | null | undefined): TweetRef | null {
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (!TWEET_HOSTS.has(url.hostname.toLowerCase())) return null
  const segments = url.pathname.split('/').filter(Boolean)
  // /<user>/status/<id> and the user-less /i/web/status/<id>
  if (segments.length >= 3 && segments[1] === 'status' && /^\d+$/.test(segments[2])) {
    return { user: segments[0], id: segments[2] }
  }
  if (
    segments.length >= 4 && segments[0] === 'i' && segments[1] === 'web' &&
    segments[2] === 'status' && /^\d+$/.test(segments[3])
  ) {
    return { user: 'i', id: segments[3] }
  }
  return null
}

export const isTweetStatusUrl = (raw: string | null | undefined) =>
  parseTweetStatusUrl(raw) !== null

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean
  json: () => Promise<unknown>
}>

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : null
const asString = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null

export function normalizeTweet(raw: unknown): FetchedTweet | null {
  const root = asRecord(raw)
  const tweet = asRecord(root?.tweet)
  if (!tweet) return null
  const text = asString(tweet.text)
  if (!text) return null
  const author = asRecord(tweet.author)

  // A quote tweet's quoted text is part of what was saved; keep it
  // attached, attributed, instead of losing it behind the link.
  let body = text
  const quote = asRecord(tweet.quote)
  const quoteText = asString(quote?.text)
  if (quoteText) {
    const quoteAuthor = asRecord(quote?.author)
    const who = asString(quoteAuthor?.name) ?? asString(quoteAuthor?.screen_name)
    body += `\n\nQuoting ${who ? `${who}: ` : ''}${quoteText}`
  }

  const timestamp = typeof tweet.created_timestamp === 'number'
    ? tweet.created_timestamp
    : null
  const created = timestamp
    ? new Date(timestamp * 1000)
    : tweet.created_at
      ? new Date(String(tweet.created_at))
      : null
  return {
    text: body,
    authorName: asString(author?.name),
    authorScreenName: asString(author?.screen_name),
    year: created && !Number.isNaN(created.getTime()) ? created.getUTCFullYear() : null,
    url: asString(tweet.url) ?? '',
  }
}

export type TweetFetcher = (url: string) => Promise<FetchedTweet | null>

export const fetchTweet: TweetFetcher = async (url) => {
  const ref = parseTweetStatusUrl(url)
  if (!ref) return null
  try {
    const doFetch = globalThis.fetch as unknown as FetchLike
    const response = await doFetch(
      `https://api.fxtwitter.com/${encodeURIComponent(ref.user)}/status/${ref.id}`,
      { signal: AbortSignal.timeout(10_000) }
    )
    if (!response.ok) return null
    return normalizeTweet(await response.json())
  } catch {
    return null
  }
}

// Fill text (and a missing year) for notes whose only content is a
// tweet link. Sequential and failure-tolerant: a deleted or
// private tweet is a skip with its reason in the log, never a
// failed run. Used by the maintenance task (#344).
export async function runTweetBacklog({
  dryRun,
  log,
  fetcher = fetchTweet,
}: {
  dryRun: boolean
  log: (line: string) => void
  fetcher?: TweetFetcher
}) {
  const candidates = await Note.find(
    {
      $or: [{ text: { $exists: false } }, { text: null }, { text: /^\s*$/ }],
      url: { $regex: /(twitter\.com|x\.com)\/[^/]+\/status\/\d+|(twitter\.com|x\.com)\/i\/web\/status\/\d+/i },
    },
    { url: 1, year: 1 }
  )
    .sort({ createdAt: -1 })
    .lean()

  log(
    `${candidates.length} bare tweet-link notes without text; ` +
      `${dryRun ? 'would fetch' : 'fetching'} their tweets`
  )
  if (dryRun) return { filled: 0, skipped: 0 }

  let filled = 0
  let skipped = 0
  for (const [i, note] of candidates.entries()) {
    const label = `[${i + 1}/${candidates.length}] ${note._id}`
    const tweet = note.url ? await fetcher(note.url) : null
    if (!tweet) {
      skipped++
      log(`${label} skipped (tweet unavailable)`)
      continue
    }
    const set: Record<string, unknown> = { text: tweet.text }
    if ((note.year === undefined || note.year === null) && tweet.year) set.year = tweet.year
    // Only ever fill a still-blank note: text typed since the
    // query above wins.
    const updated = await Note.findOneAndUpdate(
      {
        _id: note._id,
        $or: [{ text: { $exists: false } }, { text: null }, { text: /^\s*$/ }],
      },
      { $set: set },
      { new: true }
    ).lean()
    if (!updated) {
      skipped++
      log(`${label} skipped (text changed)`)
      continue
    }
    filled++
    log(`${label} filled (${tweet.text.length} chars)`)
  }
  log(`Done: ${filled} filled, ${skipped} skipped`)
  return { filled, skipped }
}
