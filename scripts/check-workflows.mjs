#!/usr/bin/env node
// Workflow gate (U15, plan §5): a ticked WORKFLOWS.md box
// without a fresh, passing parity/results file is an error.
//
//   node scripts/check-workflows.mjs [--max-age-days 30]
//
// Parses the numbered workflows + their iOS/Mac/iPad sub-boxes.
// Unticked boxes need nothing. iPad accepts an `ipad` result
// or both size-class results (`ipad-compact` + `ipad-regular`).

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const maxAgeDays = Number(process.argv.includes('--max-age-days')
  ? process.argv[process.argv.indexOf('--max-age-days') + 1]
  : 30)
const resultsDir = path.join(root, 'parity', 'results')

function resultFor(workflow, platform) {
  const file = path.join(resultsDir, `${workflow}-${platform}.json`)
  if (!fs.existsSync(file)) return null
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function freshPass(result) {
  if (!result || result.pass !== true || !result.ts) return false
  const ageMs = Date.now() - Date.parse(result.ts)
  return Number.isFinite(ageMs) && ageMs <= maxAgeDays * 86_400_000
}

const md = fs.readFileSync(path.join(root, 'WORKFLOWS.md'), 'utf8')
let current = null
let errors = 0
let checked = 0
for (const line of md.split('\n')) {
  const head = line.match(/^(\d+)\.\s\[( |x)\]/)
  if (head) { current = Number(head[1]); continue }
  const sub = line.match(/^\s+-\s\[( |x)\]\s(iOS|Mac|iPad)\s*$/)
  if (!sub || current === null) continue
  const [, mark, label] = sub
  if (mark !== 'x') continue
  checked++
  const platform = { iOS: 'ios', Mac: 'mac', iPad: 'ipad' }[label]
  const ok = platform === 'ipad'
    ? freshPass(resultFor(current, 'ipad'))
      || (freshPass(resultFor(current, 'ipad-compact')) && freshPass(resultFor(current, 'ipad-regular')))
    : freshPass(resultFor(current, platform))
  if (!ok) {
    console.error(`workflow ${current} [${label}] is ticked but parity/results/${current}-${platform}.json is missing, failing, or older than ${maxAgeDays}d`)
    errors++
  }
}
console.log(`check-workflows: ${checked} ticked platform boxes, ${errors} without fresh evidence`)
process.exit(errors > 0 ? 1 : 0)
