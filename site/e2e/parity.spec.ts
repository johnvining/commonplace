// Web parity screenshots (U15, plan §4 layer 2): every
// corrected App.tsx surface, light + dark, at 1440/834/390
// (projects in playwright.config.ts). Native XCUITest shoots
// the same surface names; parity/diff.mjs compares pairs.

import { test, expect, surfaces, firstSlice, parityShot, themeOf } from './fixtures'

test.describe('parity surfaces', () => {
  for (const surface of surfaces) {
    test(surface.name, async ({ page }, testInfo) => {
      await page.goto(surface.path())
      // App shell up (wordmark) — fails loudly if auth/seed broke
      // instead of screenshotting a login page as "parity".
      await expect(page.locator('.title-link')).toBeVisible({ timeout: 15_000 })
      await page.waitForLoadState('networkidle').catch(() => {})
      await parityShot(page, surface.name, themeOf(testInfo))
    })
  }

  test('quickbar', async ({ page }, testInfo) => {
    await page.goto('/')
    await expect(page.locator('.title-link')).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press('Control+o')
    await expect(page.locator('.search-overlay-content')).toBeVisible()
    await parityShot(page, 'quickbar', themeOf(testInfo))
  })
})

// The first slice gets its own tag so CI can gate on it before
// the full matrix is calibrated: `npx playwright test -g @slice`.
test.describe('@slice first vertical slice', () => {
  test('@slice notes home + note detail + quickbar', async ({ page }, testInfo) => {
    for (const name of firstSlice) {
      if (name === 'quickbar') {
        await page.goto('/')
        await page.keyboard.press('Control+o')
        await expect(page.locator('.search-overlay-content')).toBeVisible()
      } else {
        const surface = surfaces.find((s) => s.name === name)!
        await page.goto(surface.path())
        await expect(page.locator('.title-link')).toBeVisible({ timeout: 15_000 })
      }
      await page.waitForLoadState('networkidle').catch(() => {})
      await parityShot(page, name, themeOf(testInfo))
    }
  })
})
