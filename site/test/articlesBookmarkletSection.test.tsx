import { describe, it, expect } from 'vitest'
import {
  bookmarkletSectionMode,
  bookmarkletStatusLine,
} from '../articlesBookmarkletSection'

describe('bookmarkletSectionMode', () => {
  const base = {
    statusLoaded: true,
    tokenExists: true,
    newToken: '',
    managing: false,
  }

  it('is compact once a token exists and nothing is happening', () => {
    expect(bookmarkletSectionMode(base)).toBe('compact')
  })

  it('is expanded with no token, right after creation, or managing', () => {
    expect(bookmarkletSectionMode({ ...base, tokenExists: false })).toBe('expanded')
    expect(bookmarkletSectionMode({ ...base, newToken: 'cpsave_x' })).toBe('expanded')
    expect(bookmarkletSectionMode({ ...base, managing: true })).toBe('expanded')
  })

  it('shows nothing while status loads', () => {
    expect(bookmarkletSectionMode({ ...base, statusLoaded: false })).toBe('loading')
  })
})

describe('bookmarkletStatusLine', () => {
  it('names created and last-used dates', () => {
    const line = bookmarkletStatusLine({
      createdAt: '2026-12-14T12:00:00Z',
      lastUsedAt: '2026-12-15T12:00:00Z',
    })
    expect(line).toContain('Bookmarklet ready')
    expect(line).toContain('created')
    expect(line).toContain('last used')
  })

  it('says not used yet without a last use', () => {
    expect(bookmarkletStatusLine({ createdAt: null, lastUsedAt: null })).toBe(
      'Bookmarklet ready · not used yet',
    )
  })
})
