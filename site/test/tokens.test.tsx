import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// #587: the web token pin must stay at the design-system version
// recorded here, OS-only (no data-theme override), with the legacy
// aliases the stylesheets still use kept below the canonical block.
const tokens = readFileSync(join(__dirname, '..', 'tokens.css'), 'utf8')

describe('vendored design tokens (#587)', () => {
  it('pins v0.40.0 in tokens.css, with no stale pin', () => {
    expect(tokens).toContain('Pinned version: v0.40.0')
    expect(tokens).not.toContain('v0.14.0')
  })

  it('is OS-only: dark comes from prefers-color-scheme, never data-theme', () => {
    expect(tokens).not.toContain('[data-theme')
    expect(tokens).toContain('@media (prefers-color-scheme: dark)')
    expect(tokens).toContain('color-scheme: light dark;')
  })

  it('carries the current canonical tokens and the legacy aliases', () => {
    for (const name of ['--selection-circle-size', '--opacity-icon', '--opacity-selection-circle']) {
      expect(tokens).toContain(name)
    }
    for (const alias of ['--font-size-xs', '--background-color', '--icon-filter']) {
      expect(tokens).toContain(alias)
    }
    expect(tokens).toContain('--icon-filter: invert(1);')
  })
})
