// Workflow interaction specs (U15): the executable journeys
// native WorkflowTests mirror (WORKFLOWS.md numbers in names).
// Keep these behavioral — screenshots belong in parity.spec.ts.

import { test, expect, entityId } from './fixtures'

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
    await expect(page.locator('.title-link')).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press('Control+o')
    const box = page.locator('.search-overlay-content input').first()
    await expect(box).toBeVisible()
    await box.fill('Parity Long')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/find\/|\/note\//)
  })

  test('help overlay opens with ? and closes with Escape', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('.title-link')).toBeVisible({ timeout: 15_000 })
    await page.locator('body').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('?')
    await expect(page.getByText(/keyboard shortcuts/i).first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByText(/keyboard shortcuts/i).first()).toBeHidden()
  })

  test('19-23. time page shows the seeded running timer', async ({ page }) => {
    await page.goto('/time')
    await expect(page.locator('.title-link')).toBeVisible({ timeout: 15_000 })
    // The seed runs a writing timer on the main pile; the top
    // bar timer is the cross-surface witness (workflow 23).
    await expect(page.locator('.topbar-timer')).toBeVisible()
  })
})
