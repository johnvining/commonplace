import { describe, expect, it, vi } from 'vitest'
import { authedAgent, createNote } from './setup.js'
import {
  normalizeTweet,
  parseTweetStatusUrl,
  runTweetBacklog,
} from '../src/utils/tweetFetch.js'
import { fillFromUrl } from '../src/utils/inference.js'

let fetchedUrls = []
vi.mock('../src/utils/tweetFetch.js', async (orig) => {
  const actual = await orig()
  return {
    ...actual,
    fetchTweet: vi.fn(async (url) => {
      fetchedUrls.push(url)
      return {
        text: 'just setting up my twttr',
        authorName: 'jack',
        authorScreenName: 'jack',
        year: 2006,
        url,
      }
    }),
  }
})

describe('parseTweetStatusUrl (#344)', () => {
  it('accepts twitter and x status URLs in their common forms', () => {
    expect(parseTweetStatusUrl('https://twitter.com/jack/status/20')).toEqual({ user: 'jack', id: '20' })
    expect(parseTweetStatusUrl('https://x.com/jack/status/20?s=46&t=xyz')).toEqual({ user: 'jack', id: '20' })
    expect(parseTweetStatusUrl('https://mobile.twitter.com/a_b1/status/123/photo/1')).toEqual({ user: 'a_b1', id: '123' })
    expect(parseTweetStatusUrl('https://x.com/i/web/status/20')).toEqual({ user: 'i', id: '20' })
  })

  it('rejects profiles, other hosts, and host lookalikes', () => {
    expect(parseTweetStatusUrl('https://x.com/jack')).toBeNull()
    expect(parseTweetStatusUrl('https://x.com/jack/status/abc')).toBeNull()
    expect(parseTweetStatusUrl('https://example.com/jack/status/20')).toBeNull()
    expect(parseTweetStatusUrl('https://x.com.evil.example/jack/status/20')).toBeNull()
    expect(parseTweetStatusUrl('not a url')).toBeNull()
    expect(parseTweetStatusUrl(null)).toBeNull()
  })
})

describe('normalizeTweet', () => {
  it('keeps quoted text attributed and derives the year', () => {
    const out = normalizeTweet({
      tweet: {
        text: 'worth reading',
        created_timestamp: 1142974214,
        url: 'https://x.com/a/status/1',
        author: { name: 'Ann', screen_name: 'ann' },
        quote: { text: 'the original', author: { name: 'Bob', screen_name: 'bob' } },
      },
    })
    expect(out.text).toBe('worth reading\n\nQuoting Bob: the original')
    expect(out.year).toBe(2006)
    expect(out.authorScreenName).toBe('ann')
  })

  it('returns null without tweet text', () => {
    expect(normalizeTweet({ code: 404 })).toBeNull()
    expect(normalizeTweet({ tweet: { text: '  ' } })).toBeNull()
    expect(normalizeTweet(null)).toBeNull()
  })
})

describe('fillFromUrl with tweet text', () => {
  it('fills empty text and year, never overwrites, and only for notes', async () => {
    let calls = 0
    const fetcher = async () => {
      calls++
      return { text: 'tweet body', authorName: null, authorScreenName: null, year: 2011, url: '' }
    }
    const filled = await fillFromUrl(
      { text: '', year: null, authors: [] },
      { url: 'https://x.com/a/status/9' },
      { tweetText: true, tweetFetcher: fetcher }
    )
    expect(filled).toMatchObject({ text: 'tweet body', year: 2011 })

    const kept = await fillFromUrl(
      { text: 'mine', year: 1999, authors: [] },
      { url: 'https://x.com/a/status/9' },
      { tweetText: true, tweetFetcher: fetcher }
    )
    expect(kept).not.toHaveProperty('text')
    expect(calls).toBe(1)

    const workStyle = await fillFromUrl(
      { year: null, authors: [] },
      { url: 'https://x.com/a/status/9' },
      { tweetFetcher: fetcher }
    )
    expect(workStyle).not.toHaveProperty('text')
    expect(calls).toBe(1)
  })
})

describe('note update with a tweet URL', () => {
  it('fills the tweet into a blank note when its URL is set', async () => {
    fetchedUrls = []
    const agent = await authedAgent()
    const note = await createNote(agent, { title: 'bare link' })
    const res = await agent
      .put(`/api/note/${note._id}`)
      .send({ url: 'https://twitter.com/jack/status/20' })
      .expect(200)
    expect(res.body.data.text).toBe('just setting up my twttr')
    expect(res.body.data.year).toBe(2006)
    expect(fetchedUrls).toEqual(['https://twitter.com/jack/status/20'])
  })
})

describe('tweet backlog', () => {
  it('fills bare links, skips unavailable tweets, and leaves text alone', async () => {
    const agent = await authedAgent()
    const Note = (await import('../src/resources/note/note.model.js')).default
    const bare = await Note.create({ url: 'https://x.com/a/status/1' })
    const gone = await Note.create({ url: 'https://x.com/a/status/2' })
    const written = await createNote(agent, { title: 'kept', text: 'already words' })
    await Note.updateOne({ _id: written._id }, { url: 'https://x.com/a/status/3' })
    await Note.create({ url: 'https://example.com/post' })

    let calls = 0
    const fetcher = async (url) => {
      calls++
      return url.endsWith('/1')
        ? { text: 'fetched words', authorName: 'A', authorScreenName: 'a', year: 2020, url }
        : null
    }
    const lines = []
    const dry = await runTweetBacklog({ dryRun: true, log: (l) => lines.push(l), fetcher })
    expect(dry).toEqual({ filled: 0, skipped: 0 })
    expect(calls).toBe(0)

    const result = await runTweetBacklog({ dryRun: false, log: (l) => lines.push(l), fetcher })
    expect(result).toEqual({ filled: 1, skipped: 1 })
    expect((await Note.findById(bare._id).lean()).text).toBe('fetched words')
    expect((await Note.findById(bare._id).lean()).year).toBe(2020)
    expect((await Note.findById(gone._id).lean()).text).toBeUndefined()
    expect((await Note.findById(written._id).lean()).text).toBe('already words')
  })
})
