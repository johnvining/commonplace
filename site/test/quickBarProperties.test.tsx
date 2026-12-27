import { describe, it, expect } from 'vitest'
import {
  QUICK_BAR_PROPERTIES,
  currentQuickBarProperty,
  filterQuickBarProperties,
  quickBarPropertyUrl,
} from '../quickBarProperties'
import { shortcuts } from '../KeyboardContext'

const loc = { protocol: 'https:', hostname: 'example.invalid' }

describe('quick bar properties', () => {
  it('lists the twelve properties in the shared order, no shoebox', () => {
    expect(QUICK_BAR_PROPERTIES.map((p) => p.name)).toEqual([
      'home',
      'handoff',
      'commonplace',
      'read later',
      'timer',
      'edition',
      'writing',
      'intention',
      'daily',
      'nutrition',
      'loose ends',
      'dashboard',
    ])
  })

  it('builds URLs from the runtime location', () => {
    const urls = QUICK_BAR_PROPERTIES.map((p) => quickBarPropertyUrl(p, loc))
    expect(urls).toEqual([
      'https://example.invalid:8449/home',
      'https://example.invalid:8449/handoff',
      'https://example.invalid/',
      'https://example.invalid/articles',
      'https://example.invalid/timer',
      'https://example.invalid/edition',
      'https://example.invalid/writing',
      'https://example.invalid:8443/',
      'https://example.invalid:8444/',
      'https://example.invalid:8445/',
      'https://example.invalid:8447/',
      'https://example.invalid:8449/',
    ])
  })

  it('filters by case-insensitive name substring', () => {
    expect(filterQuickBarProperties('').length).toBe(12)
    expect(filterQuickBarProperties('NUT').map((p) => p.name)).toEqual([
      'nutrition',
    ])
    expect(filterQuickBarProperties('e').map((p) => p.name)).toContain(
      'edition'
    )
    expect(filterQuickBarProperties('zzz')).toEqual([])
  })

  it('marks the current surface from the path', () => {
    expect(currentQuickBarProperty('/')).toBe('commonplace')
    expect(currentQuickBarProperty('/note/abc')).toBe('commonplace')
    expect(currentQuickBarProperty('/articles')).toBe('read later')
    expect(currentQuickBarProperty('/article/abc')).toBe('read later')
    expect(currentQuickBarProperty('/timer')).toBe('timer')
    expect(currentQuickBarProperty('/time')).toBe('timer')
    expect(currentQuickBarProperty('/edition')).toBe('edition')
    expect(currentQuickBarProperty('/edition/2026-12-22')).toBe('edition')
    expect(currentQuickBarProperty('/writing')).toBe('writing')
  })
})

describe('Ctrl+O / Ctrl+Shift+O handlers', () => {
  const key = (init: KeyboardEventInit) =>
    new KeyboardEvent('keydown', { key: 'o', keyCode: 79, ...init } as any)

  it('toggles on Ctrl+O only, never Cmd+O', () => {
    expect(shortcuts.global.toggleSearchBar(key({ ctrlKey: true }))).toBe(true)
    expect(shortcuts.global.toggleSearchBar(key({ metaKey: true }))).toBe(false)
    expect(
      shortcuts.global.toggleSearchBar(key({ ctrlKey: true, metaKey: true }))
    ).toBe(false)
    expect(shortcuts.global.toggleSearchBar(key({}))).toBe(false)
    expect(
      shortcuts.global.toggleSearchBar(key({ ctrlKey: true, shiftKey: true }))
    ).toBe(false)
  })

  it('app navigation toggles on Ctrl+Shift+O only, never Cmd+Shift+O', () => {
    expect(
      shortcuts.global.toggleAppNav(key({ ctrlKey: true, shiftKey: true }))
    ).toBe(true)
    expect(shortcuts.global.toggleAppNav(key({ ctrlKey: true }))).toBe(false)
    expect(
      shortcuts.global.toggleAppNav(key({ metaKey: true, shiftKey: true }))
    ).toBe(false)
    expect(shortcuts.global.toggleAppNav(key({ shiftKey: true }))).toBe(false)
  })
})
