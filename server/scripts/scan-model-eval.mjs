// One-page scan model eval — TEST ONLY, nothing here is wired live.
//
// Runs the real scan prompts and normalization on one page photo
// with the Meta model under test (default muse-ember-1.1), and
// optionally with the live OpenAI model for a side-by-side check.
// Grade the final passages and marginalia, not the raw JSON.
//
// Setup: put MODEL_API_KEY in server/.env, then from server/:
//   npm run build
//   node scripts/scan-model-eval.mjs <page.jpg> [--openai] \
//     [--model muse-ember-1.1] [--out /tmp/eval.json]
//
// Head-to-head variants:
//   --all-variants runs baseline-sol, baseline-ember,
//   guarded-ember, and guarded-cascade on the same photo.
//   --variant <name> may be repeated or comma-separated. Names:
//   baseline-sol, sol-high, sol-downscaled, baseline-ember,
//   cascade-ember, guarded-sol, guarded-ember, guarded-cascade.
//   --feedback "..." sends the same reader correction to every
//   variant, matching the per-page rescan path.
//
// --openai also runs the live extractor, so it costs one normal
// (Sol) page scan. Skip it to grade Ember alone and spend nothing
// on OpenAI. Per-call token counts print from the extractor, so
// cost per page can be priced from those lines.
//
// --cascade runs Ember first and falls back to Sol only when
// normalization doubts the page (or Ember errors/stalls).
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// Config reads .env from the working directory; anchor to server/
// so server/.env is found wherever this is invoked from.
process.chdir(serverDir)

const args = process.argv.slice(2)
const imagePath = args.find((a) => !a.startsWith('--'))
const flagValue = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const flagValues = (name) =>
  args.flatMap((arg, i) => (arg === name && args[i + 1] ? [args[i + 1]] : []))
if (!imagePath) {
  console.error(
    'usage: node scripts/scan-model-eval.mjs <page.jpg> [--openai] [--model <id>] [--variant <name>] [--all-variants] [--feedback <text>] [--out <file>]'
  )
  process.exit(2)
}
const modelOverride = flagValue('--model')
const outPath = flagValue('--out')
const feedback = flagValue('--feedback') ?? ''
const requestedVariants = flagValues('--variant').flatMap((value) =>
  value.split(',').map((name) => name.trim()).filter(Boolean)
)
const runAllVariants = args.includes('--all-variants')
const runOpenAiToo = args.includes('--openai')
const runCascade = args.includes('--cascade')

const distModule = path.join(serverDir, 'dist', 'utils', 'scanExtraction.js')
if (!fs.existsSync(distModule)) {
  console.error('dist not built — run `npm run build` in server/ first')
  process.exit(2)
}
// dist is CommonJS with generated export getters, so named ESM
// imports do not resolve; take the functions off the default.
const distNs = await import(distModule)
const {
  extractPageWithMetaEmber,
  extractPageWithVision,
  extractPageWithCascade,
  extractPageWithGuardedMetaEmber,
  extractPageWithGuardedVision,
  extractPageWithGuardedCascade,
} = distNs.default ?? distNs

const resolvedImage = path.resolve(imagePath)
const summarize = (label, result, ms) => {
  console.log(`\n=== ${label} (${ms}ms) ===`)
  console.log(`pageLabel: ${result.pageLabel ?? '(none)'}`)
  if (result.model || result.pipeline) {
    console.log(`model: ${result.model ?? '(unknown)'} pipeline: ${result.pipeline ?? '(unknown)'}`)
  }
  if (result.doubts?.length) console.log(`doubts: ${result.doubts.join(', ')}`)
  if (result.escalated) console.log('escalated: fell back to the second model')
  console.log(`paragraphs: ${result.paragraphs?.length ?? 0}`)
  console.log(`segments: ${result.segments?.length ?? 0}`)
  for (const [i, s] of (result.segments ?? []).entries()) {
    console.log(`  [${i}] ${s.kind}: ${String(s.text ?? '').slice(0, 160)}`)
  }
}

const runTimed = async (fn) => {
  const start = Date.now()
  const result = await fn()
  return { result, ms: Date.now() - start }
}

const extractionOptions = { feedback }
const variants = {
  'baseline-sol': {
    label: 'baseline-sol (gpt-6.2-sol)',
    run: () => extractPageWithVision(resolvedImage, extractionOptions),
  },
  'sol-high': {
    label: 'sol-high (gpt-6.2-sol, detail high)',
    run: () =>
      extractPageWithVision(resolvedImage, { ...extractionOptions, imageDetail: 'high' }),
  },
  'sol-downscaled': {
    label: 'sol-downscaled (gpt-6.2-sol, local 2048px + detail high)',
    run: () =>
      extractPageWithVision(resolvedImage, {
        ...extractionOptions,
        imageDetail: 'high',
        downscaleMaxDimension: 2048,
      }),
  },
  'baseline-ember': {
    label: `baseline-ember (${modelOverride ?? 'muse-ember-1.1'})`,
    run: () => extractPageWithMetaEmber(resolvedImage, modelOverride, extractionOptions),
  },
  'cascade-ember': {
    label: `cascade-ember (${modelOverride ?? 'muse-ember-1.1'} -> gpt-6.2-sol)`,
    run: () => extractPageWithCascade(resolvedImage, modelOverride, extractionOptions),
  },
  'guarded-sol': {
    label: 'guarded-sol (gpt-6.2-sol)',
    run: () => extractPageWithGuardedVision(resolvedImage, extractionOptions),
  },
  'guarded-ember': {
    label: `guarded-ember (${modelOverride ?? 'muse-ember-1.1'})`,
    run: () =>
      extractPageWithGuardedMetaEmber(resolvedImage, modelOverride, extractionOptions),
  },
  'guarded-cascade': {
    label: `guarded-cascade (${modelOverride ?? 'muse-ember-1.1'} -> gpt-6.2-sol)`,
    run: () =>
      extractPageWithGuardedCascade(resolvedImage, modelOverride, extractionOptions),
  },
}
const headToHeadVariants = [
  'baseline-sol',
  'baseline-ember',
  'guarded-ember',
  'guarded-cascade',
]
const variantsToRun = runAllVariants ? headToHeadVariants : requestedVariants
const full = {}

if (variantsToRun.length) {
  const unknown = variantsToRun.filter((name) => !variants[name])
  if (unknown.length) {
    console.error(
      `unknown variant(s): ${unknown.join(', ')}; expected one of ${Object.keys(variants).join(', ')}`
    )
    process.exit(2)
  }
  full.variants = {}
  for (const name of variantsToRun) {
    const variant = variants[name]
    const timed = await runTimed(variant.run)
    full.variants[name] = timed.result
    summarize(variant.label, timed.result, timed.ms)
  }
} else {
  const meta = await runTimed(() =>
    runCascade
      ? extractPageWithCascade(resolvedImage, modelOverride, extractionOptions)
      : extractPageWithMetaEmber(resolvedImage, modelOverride, extractionOptions)
  )
  full.meta = meta.result
  summarize(
    runCascade
      ? `cascade ember->sol ${modelOverride ?? 'muse-ember-1.1'}`
      : `meta ${modelOverride ?? 'muse-ember-1.1'}`,
    meta.result,
    meta.ms
  )

  if (runOpenAiToo) {
    const openai = await runTimed(() =>
      extractPageWithVision(resolvedImage, extractionOptions)
    )
    full.openai = openai.result
    summarize('openai live (gpt-6.2-sol)', openai.result, openai.ms)
  }
}

if (outPath) {
  fs.writeFileSync(outPath, JSON.stringify(full, null, 2))
  console.log(`\nfull JSON written to ${outPath}`)
}
