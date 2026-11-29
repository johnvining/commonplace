#!/usr/bin/env node
// Emit one parity result file (U15, plan §4 layer 6):
//
//   node parity/emit-result.mjs --workflow 1 --platform web \
//       --pass true --shots notes-home-web-light.png,notes-home-web-dark.png
//
// Writes parity/results/<workflow>-<platform>.json with
// { workflow, platform, pass, shots, gitSha, ts }.
// `scripts/check-workflows.mjs` requires a fresh passing file
// for every ticked WORKFLOWS.md box. Manual-only items
// (plan §5) still need their parity/MANUAL.md sign-off; this
// file alone never ticks a box.

import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : null
}
const workflow = opt('--workflow')
const platform = opt('--platform')
const passRaw = opt('--pass')
if (!workflow || !platform || passRaw === null) {
  console.error('usage: emit-result.mjs --workflow <n|slug> --platform <web|mac|ios|ipad|ipad-compact|ipad-regular> --pass <true|false> [--shots a.png,b.png]')
  process.exit(2)
}
let gitSha = 'unknown'
try {
  gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.resolve(here, '..') })
    .toString().trim()
} catch { /* not a git checkout: keep "unknown" */ }
const result = {
  workflow: /^\d+$/.test(workflow) ? Number(workflow) : workflow,
  platform,
  pass: passRaw === 'true',
  shots: (opt('--shots') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  gitSha,
  ts: new Date().toISOString(),
}
const dir = path.join(here, 'results')
fs.mkdirSync(dir, { recursive: true })
const file = path.join(dir, `${workflow}-${platform}.json`)
fs.writeFileSync(file, JSON.stringify(result, null, 2) + '\n')
console.log(`wrote ${file}: pass=${result.pass}`)
