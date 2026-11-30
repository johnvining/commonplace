// Workflow interaction specs (U15): the executable journeys
// native WorkflowTests mirror (WORKFLOWS.md numbers in names).
// Keep these behavioral — screenshots belong in parity.spec.ts.

import { test, expect, entityId, appShell } from './fixtures'

test.describe('workflows (first slice)', () => {
  test('1. browse recent-notes home and open a note', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByText('Parity Long Note').first()).toBeVisible({
      timeout: 15_000,
    })
    await page.getByText('Parity Long Note').first().click()
    await expect(page).toHaveURL(new RegExp(`/note/${entityId('noteLong')}`))
  })

  test('7. quick bar: plain text searches, Enter opens results', async ({ page }) => {
    await page.goto('/')
    await expect(appShell(page)).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press('Control+o')
    const box = page.locator('.search-overlay-content input').first()
    await expect(box).toBeVisible()
    await box.fill('Parity Long')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/find\/|\/note\//)
  })

  test('help overlay opens with ? and closes with Escape', async ({ page }) => {
    await page.goto('/')
    await expect(appShell(page)).toBeVisible({ timeout: 15_000 })
    // Playwright's press('?') sends key '?' with shiftKey false
    // (probed: {key:'?', code:'Slash', keyCode:191, shift:false}),
    // which the site's matcher reads as plain '/' and opens
    // Search instead (site/KeyboardContext.tsx requires Shift
    // for `help`). Send the physical chord a user presses.
    await page.keyboard.press('Shift+/')
    const help = page.locator('.help-overlay-content')
    await expect(help).toBeVisible()
    await expect(help).toContainText(/keyboard shortcuts/i)
    // Two Escapes from the notes home: the list starts with a
    // note selected, and NOTE_LIST outranks GLOBAL, claiming the
    // first Escape to clear the selection (site/NoteList.tsx
    // "Only claim Escape when there's a selection to clear").
    // The second falls through to GLOBAL and closes help
    // (site/App.tsx). Native scope priority must match this.
    await page.keyboard.press('Escape')
    await expect(help).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(help).toBeHidden()
  })

  test('19-23. time page shows the seeded running timer', async ({ page }) => {
    await page.goto('/time')
    await expect(appShell(page)).toBeVisible({ timeout: 15_000 })
    // The seed runs a writing timer on the main pile; the top
    // bar timer is the cross-surface witness (workflow 23).
    await expect(page.locator('.topbar-timer')).toBeVisible()
  })
})
