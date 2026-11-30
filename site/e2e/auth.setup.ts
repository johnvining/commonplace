// Storage-state login against the U0 seed (U15): one real
// API login (commonplace/testpass from parity/fixtures.json),
// saved once, reused by every project. The X-Requested-With
// header is required on mutating calls outside vitest
// (requireXhr), exactly like every other real client.

import { test as setup, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'

const apiURL = process.env.PARITY_API_URL ?? 'http://localhost:3000/api'
// CommonJS under Playwright (see fixtures.ts): use __dirname,
// not import.meta.url.
const authFile = path.join(__dirname, '.auth', 'state.json')

setup('authenticate against the parity seed', async ({ request }) => {
  const login = await request.post(`${apiURL}/user/auth`, {
    data: { username: 'commonplace', password: 'testpass' },
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  })
  expect(login.ok(), `seed login failed: ${login.status()}`).toBeTruthy()
  const me = await request.get(`${apiURL}/user/me`)
  expect(me.ok(), 'session check after login').toBeTruthy()
  fs.mkdirSync(path.dirname(authFile), { recursive: true })
  await request.storageState({ path: authFile })
})
