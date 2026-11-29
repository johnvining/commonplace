// Seed the deterministic parity dataset (U0) — test harness only.
//
// Usage (from server/, after `npm run build`):
//   node scripts/parity-seed.mjs [--out DIR]   seed an in-memory DB, write
//                                              parity/fixtures.json + golden
//   node scripts/parity-seed.mjs --serve [--port 3000]
//                                              same, then keep the API
//                                              listening for manual testing
//
// Login for the served instance: commonplace / testpass (see fixtures.json).
// The database is in-memory and vanishes when the process exits; nothing
// here touches a real Mongo or server/src.

import path from 'path'
import { bootParityHarness, writeParityArtifacts, parseOutArg, repoRoot } from './parity-harness.mjs'
import { seedParity, collectGolden } from './parity-seed-core.mjs'

const argv = process.argv.slice(2)
const outDir = parseOutArg(argv, path.join(repoRoot, 'parity'))
const serve = argv.includes('--serve')
const portFlag = argv.indexOf('--port')
const port = portFlag >= 0 ? Number(argv[portFlag + 1]) : 3000

const harness = await bootParityHarness()
try {
  const manifest = await seedParity(harness.agent, harness.mongoose)
  const golden = await collectGolden(harness.agent, manifest)
  await writeParityArtifacts(outDir, manifest, golden)
  console.log(`parity seed written to ${outDir} (${Object.keys(manifest.entities).length} manifest entries, ${Object.keys(golden).length} golden files)`)
  if (serve) {
    await new Promise((resolve, reject) => {
      const server = harness.app.listen(port, () => {
        console.log(`parity API listening on http://localhost:${port}/api — login commonplace/testpass; Ctrl+C to stop`)
      })
      server.on('error', (err) => {
        reject(new Error(err.code === 'EADDRINUSE'
          ? `port ${port} is already in use (is the dev server running?) — pass --port <n>`
          : err.message))
      })
      process.on('SIGINT', () => server.close(resolve))
      process.on('SIGTERM', () => server.close(resolve))
    })
  }
} finally {
  await harness.close()
}
