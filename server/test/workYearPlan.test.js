import { describe, expect, it } from 'vitest'
import { guessYearFromUrl } from '../src/utils/urls.js'
import { planWorkYear } from '../src/utils/workYearPlan.js'

// Pure tests only: no DB, no setup.js (mongodb-memory-server ban).

describe('guessYearFromUrl', () => {
  it('parses dated URL shapes', () => {
    expect(guessYearFromUrl('https://www.nytimes.com/2026/12/06/world/story.html')).toBe(2026)
    expect(guessYearFromUrl('https://example.com/2018/04/post')).toBe(2018)
    expect(guessYearFromUrl('https://example.com/2026-12-06-story')).toBe(2026)
    expect(guessYearFromUrl('https://example.com/2026-12/story')).toBe(2026)
    expect(guessYearFromUrl('https://example.com/20261206/story')).toBe(2026)
    expect(guessYearFromUrl('https://stratechery.com/2024/metas-ai-abundance/')).toBe(2024)
    expect(guessYearFromUrl('https://arxiv.org/abs/2612.01234')).toBe(2026)
    expect(guessYearFromUrl('https://arxiv.org/abs/1706.03762v7')).toBe(2017)
  })

  it('a full date beats a bare year elsewhere in the path', () => {
    expect(guessYearFromUrl('https://example.com/2026/12/06/best-of/2025')).toBe(2026)
  })

  it('rejects topic years, query years, and ambiguity', () => {
    // The WSJ shape that started this: no date in the URL at all.
    expect(guessYearFromUrl('https://www.wsj.com/tech/ai/eager-latin-america-d2f50308?mod=hp')).toBeNull()
    expect(guessYearFromUrl('https://example.com/posts/best-books-of-2023')).toBeNull()
    expect(guessYearFromUrl('https://example.com/post?date=/2020/01/01')).toBeNull()
    expect(guessYearFromUrl('https://example.com/2023/2024/report')).toBeNull()
    expect(guessYearFromUrl('https://example.com/2026/13/40/story')).toBeNull()
    expect(guessYearFromUrl('https://example.com/1899/01/01/story')).toBeNull()
    expect(guessYearFromUrl('not a url')).toBeNull()
    expect(guessYearFromUrl('file:///Users/john/Desktop/paper-2020.pdf')).toBeNull()
  })
})

describe('planWorkYear', () => {
  const wsj = {
    url: 'https://www.wsj.com/tech/ai/eager-latin-america-d2f50308',
    outlet: 'WSJ',
    creditedNames: [],
  }

  it('publishedAt fills, whatever else is true', () => {
    expect(planWorkYear({
      ...wsj,
      article: { publishedAt: new Date('2026-12-06T18:00:00Z'), url: wsj.url },
    })).toMatchObject({ action: 'fill', year: 2026, source: 'publishedAt' })
  })

  it('a date in the URL fills', () => {
    expect(planWorkYear({
      url: 'https://www.nytimes.com/2026/12/06/world/story.html',
      outlet: 'NYT',
      creditedNames: [],
      article: { url: 'https://www.nytimes.com/2026/12/06/world/story.html' },
    })).toMatchObject({ action: 'fill', year: 2026, source: 'url' })
  })

  it('an article with no dated source is never AI-guessed', () => {
    expect(planWorkYear({ ...wsj, article: { url: wsj.url } }))
      .toMatchObject({ action: 'skip', reason: 'article without a dated source' })
    expect(planWorkYear({ ...wsj, creditedNames: ['Samantha Pearson'] }))
      .toMatchObject({ action: 'skip', reason: 'outlet piece without a dated source' })
  })

  it('a URL with no date is never AI-guessed, author or not', () => {
    expect(planWorkYear({
      url: 'https://example.com/some-post',
      creditedNames: ['A Blogger'],
    })).toMatchObject({ action: 'skip', reason: 'URL carries no date' })
  })

  it('a bare title is never AI-guessed', () => {
    expect(planWorkYear({ creditedNames: [] }))
      .toMatchObject({ action: 'skip', reason: 'no credited author' })
  })

  it('book-shaped works may go to the AI', () => {
    expect(planWorkYear({ creditedNames: ['Alfred Marshall'] }))
      .toEqual({ action: 'ai' })
  })
})
