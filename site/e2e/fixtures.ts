// Shared parity-spec helpers (U15): fixture ids, the corrected
// route list, shot naming, and screenshot masks.

import { test as base, expect, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'

// Playwright transpiles these specs to CommonJS (site/package.json
// has no "type": "module"), so `import.meta.url` is a SyntaxError
// at load; `__dirname` is the CJS equivalent here.
const here = __dirname
export const repoRoot = path.resolve(here, '..', '..')
export const shotsDir = path.join(repoRoot, 'parity', 'shots')

/// The seeded manifest. Re-read per call: `parity-seed --serve`
/// rewrites it at boot, so ids must come from disk, not memory.
export function fixtures(): any {
  return JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'parity', 'fixtures.json'), 'utf8'),
  )
}

export function entityId(key: string): string {
  const id = fixtures()?.entities?.[key]?.id
  if (!id) throw new Error(`parity fixture entity ${key} has no id`)
  return id
}

export function entityNick(key: string): string {
  const nick = fixtures()?.entities?.[key]?.nick
  if (!nick) throw new Error(`parity fixture entity ${key} has no nick`)
  return nick
}

/// The CORRECTED web surface list, straight from site/App.tsx
/// <Routes> (U15): `/file` singular; there is no web `/starred`
/// or `/settings` (native-only surfaces). Each entry is a shot
/// surface; native XCUITest uses the same surface names where
/// the surface exists natively.
export const surfaces: { name: string; path: () => string }[] = [
  { name: 'notes-home', path: () => '/' },
  { name: 'note-detail', path: () => `/note/${entityId('noteLong')}` },
  { name: 'note-edit', path: () => `/note/${entityId('noteLong')}/edit` },
  { name: 'author', path: () => `/auth/${entityId('authorAristotle')}` },
  { name: 'author-notes', path: () => `/auth/${entityId('authorAristotle')}/notes` },
  { name: 'file', path: () => '/file' },
  { name: 'flip', path: () => '/flip' },
  { name: 'load', path: () => '/load' },
  { name: 'maintenance', path: () => '/maintenance' },
  { name: 'filter', path: () => '/filter' },
  { name: 'find', path: () => '/find/Parity' },
  { name: 'find-category', path: () => '/find/Parity/work' },
  { name: 'idea', path: () => `/idea/${entityId('ideaMain')}` },
  { name: 'nick-retired', path: () => `/nick/${fixtures().retiredNick.key}` },
  { name: 'pile', path: () => `/pile/${entityId('pileMain')}` },
  { name: 'pile-notes', path: () => `/pile/${entityId('pileMain')}/notes` },
  { name: 'piles', path: () => '/piles' },
  { name: 'work', path: () => `/work/${entityId('workCredited')}` },
  { name: 'read', path: () => `/read/${entityId('workCredited')}` },
  { name: 'recent-works', path: () => '/recent/works' },
  { name: 'time', path: () => '/time' },
]

/// First vertical slice (plan §3 U15): run these first, everywhere.
export const firstSlice = ['notes-home', 'note-detail', 'quickbar']

/// Volatile regions that must never diff: the running-timer
/// readout (seeded timer, elapsed text ticks) and relative /
/// server-stamped dates (per-run timestamps like retiredAt).
export function maskLocators(page: Page) {
  return [
    page.locator('.topbar-timer'),
    page.locator('.topbar-timer-elapsed'),
    page.locator('time'),
    page.locator('[class*="date" i]'),
    page.locator('[class*="elapsed" i]'),
  ]
}

/// The app-shell witness: the authenticated top bar
/// (site/App.tsx), which the login page never renders. The
/// wordmark link itself is the wrong witness twice over: note
/// rows share its `.title-link` class (site/Note.tsx, so strict
/// mode fails), and `.title-bar` is display:none below the
/// tablet-plus breakpoint (site/style.scss), so it is hidden
/// at phone widths even when the app is fully up.
export function appShell(page: Page) {
  return page.locator('.top-bar')
}

/// One named parity shot: `<surface>-web-<theme>.png`.
export async function parityShot(page: Page, surface: string, theme: string) {
  fs.mkdirSync(shotsDir, { recursive: true })
  const file = path.join(shotsDir, `${surface}-web-${theme}.png`)
  await page.screenshot({ path: file, mask: maskLocators(page), animations: 'disabled' })
  return file
}

/// Pin the web theme (localStorage `theme`, site/theme.ts)
/// before app code runs, every navigation.
export const test = base.extend({
  page: async ({ page }, use, testInfo) => {
    const theme = (testInfo.project.metadata as any)?.parityTheme ?? 'light'
    await page.addInitScript((t: string) => {
      try {
        localStorage.setItem('theme', t)
      } catch {
        /* private mode: colorScheme still applies */
      }
    }, theme)
    await use(page)
  },
})

export { expect }

export function themeOf(testInfo: { project: { metadata: unknown } }): string {
  return ((testInfo.project.metadata as any)?.parityTheme as string) ?? 'light'
}
