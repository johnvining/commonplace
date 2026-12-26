import { describe, it, expect, beforeEach } from 'vitest'
import { clearStoredTheme } from '../theme'

// Appearance is OS-only: no toggle, no override. clearStoredTheme
// only removes what older builds stored.
describe('clearStoredTheme', () => {
  beforeEach(() => {
    localStorage.clear()
    delete document.documentElement.dataset.theme
  })

  it('removes the stored theme key', () => {
    localStorage.setItem('theme', 'dark')
    clearStoredTheme()
    expect(localStorage.getItem('theme')).toBeNull()
  })

  it('removes a forced data-theme attribute', () => {
    document.documentElement.dataset.theme = 'dark'
    clearStoredTheme()
    expect(document.documentElement.dataset.theme).toBeUndefined()
  })

  it('is a no-op when nothing was stored', () => {
    expect(() => clearStoredTheme()).not.toThrow()
    expect(localStorage.getItem('theme')).toBeNull()
  })
})
