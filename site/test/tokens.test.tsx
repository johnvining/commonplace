import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

// #625: adopt the design-system vendoring contract
// (design-system docs/vendoring.md). site/tokens.css and
// site/scripts/design-system-sync.mjs are verbatim vendored copies
// pinned by site/design-system.json; site/token-aliases.css is the
// local (not vendored) legacy-alias layer loaded after tokens.css.
// Pure file tests only: no network, no design-system checkout.
const siteRoot = join(__dirname, '..')
const tokens = readFileSync(join(siteRoot, 'tokens.css'), 'utf8')
const aliases = readFileSync(join(siteRoot, 'token-aliases.css'), 'utf8')
const pin = JSON.parse(readFileSync(join(siteRoot, 'design-system.json'), 'utf8'))
const indexHtml = readFileSync(join(siteRoot, 'index.html'), 'utf8')

const sha256 = (rel: string) =>
  createHash('sha256').update(readFileSync(join(siteRoot, rel), 'utf8')).digest('hex')

function rootBlock(css: string, dark: boolean): Record<string, string> {
  const scope = dark
    ? css.match(/@media \(prefers-color-scheme: dark\) \{\s*:root \{([\s\S]*?)\n {2}\}\n\}/)?.[1] ?? ''
    : css.match(/(?:^|\n):root \{([\s\S]*?)\n\}/)?.[1] ?? ''
  const out: Record<string, string> = {}
  for (const m of scope.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim()
  return out
}

function resolve(name: string, theme: Record<string, string>, seen = new Set<string>()): string {
  if (seen.has(name)) throw new Error(`alias cycle at --${name}`)
  seen.add(name)
  const raw = theme[name]
  if (raw === undefined) throw new Error(`unresolved token --${name}`)
  return raw.replace(/var\(--([\w-]+)\)/g, (_m, ref) => resolve(ref, theme, seen))
}

// The values a render actually uses, per theme: dark overrides the
// light canonical tokens, then the local aliases resolve on top.
function themeTokens(dark: boolean) {
  const canonical = { ...rootBlock(tokens, false), ...(dark ? rootBlock(tokens, true) : {}) }
  const alias = { ...rootBlock(aliases, false), ...(dark ? rootBlock(aliases, true) : {}) }
  const merged = { ...canonical, ...alias }
  const resolved: Record<string, string> = {}
  for (const name of Object.keys(merged)) resolved[name] = resolve(name, merged)
  return { canonical, alias, resolved }
}

describe('vendored design tokens (#625)', () => {
  it('pins 0.46.0 in design-system.json, mapping the vendored files', () => {
    expect(pin.version).toBe('0.46.0')
    expect(pin.files).toEqual({
      'tokens.css': 'tokens/tokens.css',
      'scripts/design-system-sync.mjs': 'scripts/design-system-sync.mjs',
    })
    expect(tokens).toContain('design-system v0.46.0 tokens')
    expect(tokens).not.toContain('v0.40.0')
  })

  it('vendored files are byte-identical to the pinned sync (drift hash)', () => {
    // Re-pin with `node scripts/design-system-sync.mjs`, then update
    // these hashes: any hand edit to a vendored file fails here even
    // where no design-system checkout is available to --check against.
    expect(sha256('tokens.css')).toBe('8fadf5f0842ef605c16c20a1cc10838a0a6ba405c7b458396ce1007290a3bd28')
    expect(sha256('scripts/design-system-sync.mjs')).toBe(
      '8c277379a222224c75450e8a665e8a98c61cb14f1504104945e249c865b070e9',
    )
  })

  it('is OS-only: dark comes from prefers-color-scheme, never data-theme', () => {
    expect(tokens).not.toContain('[data-theme')
    expect(tokens).toContain('@media (prefers-color-scheme: dark)')
    expect(tokens).toContain('color-scheme: light dark;')
  })

  it('keeps legacy aliases out of the vendored file, in token-aliases.css', () => {
    for (const alias of ['--font-size-xs', '--background-color', '--icon-filter']) {
      expect(tokens).not.toContain(alias)
      expect(aliases).toContain(alias)
    }
    expect(aliases).toContain('--icon-filter: invert(1);')
    // Render order: canonical tokens, then aliases, then app styles.
    const order = ['./tokens.css', './token-aliases.css', './style.css'].map((h) => indexHtml.indexOf(h))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('resolves every token and alias to a concrete value in both themes', () => {
    for (const dark of [false, true]) {
      const { canonical, resolved } = themeTokens(dark)
      for (const name of ['selection-circle-size', 'opacity-icon', 'opacity-selection-circle']) {
        expect(canonical[name], `--${name}`).toBeTruthy()
      }
      for (const [name, value] of Object.entries(resolved)) {
        expect(value, `--${name}`).not.toContain('var(--')
        expect(value.length, `--${name}`).toBeGreaterThan(0)
      }
    }
  })

  it('renders different light and dark values for the themed colors', () => {
    const light = themeTokens(false).resolved
    const dark = themeTokens(true).resolved
    for (const name of ['ink', 'surface', 'background', 'hairline', 'accent', 'icon-filter']) {
      expect(dark[name], `--${name}`).not.toBe(light[name])
    }
    expect(light['surface']).toBe('#ffffff')
    expect(dark['surface']).toBe('#17181b')
    expect(light['background-color']).toBe('#fbfbfa')
    expect(dark['background-color']).toBe('#111214')
    // A probe element rendered with themed tokens picks up each theme.
    for (const [theme, bg] of [[light, '#ffffff'], [dark, '#17181b']] as const) {
      const el = document.createElement('div')
      el.style.background = theme['surface']
      el.style.color = theme['ink']
      document.body.appendChild(el)
      expect(el.style.background).toBeTruthy()
      expect(theme['surface']).toBe(bg)
      el.remove()
    }
  })
})
