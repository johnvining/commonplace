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

  test('8. quick bar: options are full-width rows under a fixed input', async ({ page }) => {
    await page.goto('/')
    await expect(appShell(page)).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press('Control+o')
    const panel = page.locator('.search-overlay-content')
    const box = panel.locator('input').first()
    await expect(box).toBeVisible()
    const panelBefore = await panel.boundingBox()
    const boxBefore = await box.boundingBox()
    const viewport = page.viewportSize()
    // Top-anchored: the panel's top edge sits 30% down the viewport.
    expect(Math.abs(panelBefore!.y - 0.3 * viewport!.height)).toBeLessThan(2)

    await box.fill('auth')
    const entityBox = page.locator('#searchBar')
    await expect(entityBox).toBeVisible()
    await entityBox.fill('par')
    const options = panel.locator('button.option')
    // The create row renders at once; seeded author rows land
    // after the debounced fetch. Wait for one before measuring.
    await expect(panel.getByText('Parity Editor')).toBeVisible({ timeout: 10_000 })
    await expect(panel.locator('.group-label')).toHaveText('Authors')
    await expect(panel.getByText("Create author 'par'")).toBeVisible()

    // Loading options must not move the panel or the input.
    const panelAfter = await panel.boundingBox()
    const boxAfter = await entityBox.boundingBox()
    expect(Math.abs(panelAfter!.y - panelBefore!.y)).toBeLessThan(1)
    expect(Math.abs(boxAfter!.y - boxBefore!.y)).toBeLessThan(1)

    // Rows, not chips: stacked full-width, one per line.
    const rows = await options.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      })
    )
    expect(rows.length).toBeGreaterThanOrEqual(3)
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].y).toBeGreaterThanOrEqual(rows[i - 1].y + rows[i - 1].height - 1)
      expect(Math.abs(rows[i].x - rows[0].x)).toBeLessThan(1)
    }
    expect(rows[0].width).toBeGreaterThan(panelBefore!.width * 0.9)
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
