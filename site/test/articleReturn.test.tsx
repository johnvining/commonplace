import { describe, expect, it } from 'vitest'
import { articleReturnLabel, articleReturnTo } from '../articleReturn'

describe('articleReturnTo', () => {
  it('returns to edition when opened from edition', () => {
    expect(articleReturnTo({ returnTo: '/edition', fromEdition: true })).toBe(
      '/edition',
    )
    expect(articleReturnTo({ returnTo: '/edition/archive' })).toBe(
      '/edition/archive',
    )
    expect(articleReturnLabel('/edition')).toBe('Back to edition')
  })

  it('returns to the list when opened from the list', () => {
    expect(articleReturnTo({ returnTo: '/articles' })).toBe('/articles')
    expect(articleReturnLabel('/articles')).toBe('Read later')
  })

  it('falls back to the list without valid origin state', () => {
    expect(articleReturnTo(null)).toBe('/articles')
    expect(articleReturnTo(undefined)).toBe('/articles')
    expect(articleReturnTo({})).toBe('/articles')
    expect(articleReturnTo({ returnTo: 'https://example.invalid/' })).toBe(
      '/articles',
    )
    expect(articleReturnTo({ returnTo: '/editionary' })).toBe('/articles')
  })
})
