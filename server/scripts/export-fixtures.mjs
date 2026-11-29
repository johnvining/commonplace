// Regenerate parity/fixtures.json + parity/golden/*.json (U0).
//
// Usage (from server/, after `npm run build`):
//   node scripts/export-fixtures.mjs [--out DIR]
//
// Boots the same in-memory harness as parity-seed.mjs, seeds it, and writes
// the manifest plus the golden API payloads consumed by the site vitest
// suite (site/test/parityFixtures.test.tsx) and the Swift decoding tests
// (ios/Tests/CommonplaceKitTests/ParityFixtureDecodingTests.swift).
// Ids and nick keys change on every run; content and fixed dates do not.

import path from 'path'
import { bootParityHarness, writeParityArtifacts, parseOutArg, repoRoot } from './parity-harness.mjs'
import { seedParity, collectGolden } from './parity-seed-core.mjs'

const outDir = parseOutArg(process.argv.slice(2), path.join(repoRoot, 'parity'))

const harness = await bootParityHarness()
try {
  const manifest = await seedParity(harness.agent, harness.mongoose)
  const golden = await collectGolden(harness.agent, manifest)
  await writeParityArtifacts(outDir, manifest, golden)
  console.log(`parity fixtures exported to ${outDir}`)
} finally {
  await harness.close()
}
