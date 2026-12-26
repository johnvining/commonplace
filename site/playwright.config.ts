// Parity harness — web half (U15). See parity/HARNESS.md.
//
// One seeded server, three renderers, one naming scheme
// (plan §4): shots are `<surface>-web-<theme>.png` in
// parity/shots/, identical to the names XCUITest produces for
// mac/ios/ipad-compact/ipad-regular.
//
// Servers (both reused when already running):
// - API: the U0 deterministic seed on :3000
//   (`server/scripts/parity-seed.mjs --serve`; build the server
//   first — the command below assumes `server/dist` exists).
//   Booting it rewrites parity/fixtures.json, so the ids the
//   specs read always match the running server.
// - Web: Parcel dev on :1234. In development the site calls
//   http://localhost:3000/api/ (site/Database.ts), same host
//   for cookies even though the port differs.
//
// Auth: e2e/auth.setup.ts logs in through the real API and
// saves a storage state; every project starts signed in.
// Theme: appearance follows the OS only; each project pins
// light|dark with Playwright's colorScheme below.

import { defineConfig, devices } from '@playwright/test'

const apiURL = process.env.PARITY_API_URL ?? 'http://localhost:3000/api'
const webURL = process.env.PARITY_WEB_URL ?? 'http://localhost:1234'

const widths = [
  { name: '1440', width: 1440, height: 900 },
  { name: '834', width: 834, height: 1112 },
  { name: '390', width: 390, height: 844 },
] as const
const themes = ['light', 'dark'] as const

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/parity',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: webURL,
    // Not top-level: the setup project must start with no stored
    // session (it creates the file); inheriting this path made
    // Playwright fail with ENOENT before the login ran.
    trace: 'retain-on-failure',
    locale: 'en-US',
    timezoneId: 'UTC',
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    ...widths.flatMap((w) =>
      themes.map((theme) => ({
        name: `chromium-${w.name}-${theme}`,
        dependencies: ['setup'],
        use: {
          ...devices['Desktop Chrome'],
          storageState: 'e2e/.auth/state.json',
          viewport: { width: w.width, height: w.height },
          colorScheme: theme as 'light' | 'dark',
        },
        metadata: { parityTheme: theme, parityWidth: w.name },
      })),
    ),
  ],
  webServer: [
    {
      command: 'node ../server/scripts/parity-seed.mjs --serve --port 3000',
      url: `${apiURL}/user/me`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: 'npm run dev',
      url: webURL,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
  ],
})
