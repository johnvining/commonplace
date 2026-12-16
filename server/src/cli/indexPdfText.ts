import { indexAllPdfText, indexPdfText } from '../resources/pdf/pdfTextIndex'
import { runCli } from './run'

// Chunk + embed attached PDFs' text layers for search. No OCR:
// a PDF with no text layer indexes to zero chunks.
//   npm run index-pdf-text                    # dry-run: counts + cost estimate
//   npm run index-pdf-text -- --apply         # index not-yet-indexed PDFs
//   npm run index-pdf-text -- --apply --force # re-check every PDF
//   npm run index-pdf-text -- --apply --pdf <id>
//   npm run index-pdf-text -- --apply --limit 10
const args = process.argv.slice(2)
const apply = args.includes('--apply')
const force = args.includes('--force')
const pdfId = args.includes('--pdf') ? args[args.indexOf('--pdf') + 1] : undefined
const limit = args.includes('--limit')
  ? Number(args[args.indexOf('--limit') + 1])
  : undefined

runCli(async () => {
  if (pdfId) {
    const r = await indexPdfText(pdfId, { dryRun: !apply })
    console.log(
      `${r.dryRun ? 'dry-run' : 'indexed'}: ${r.chunks} chunks, ` +
        `${r.pagesWithText}/${r.pages} pages with text, ${r.chars} chars` +
        (r.unchanged ? ', unchanged' : '')
    )
    return
  }
  const r = await indexAllPdfText({
    dryRun: !apply,
    force,
    limit: limit && limit > 0 ? limit : undefined,
  })
  console.log(
    `${r.dryRun ? 'dry-run' : 'indexed'}: ${r.indexed}/${r.pdfs} PDFs ` +
      `(${r.unchanged} unchanged, ${r.failed} failed), ${r.chunks} chunks, ` +
      `${r.pagesWithText}/${r.pages} pages with text, ${r.chars} chars, ` +
      `${r.embedded} chunks embedded`
  )
  console.log(
    `estimated embedding volume: ~${r.estimatedTokens} tokens, ~$${r.estimatedCostUsd}`
  )
  for (const f of r.failures) console.log(`  failed ${f.pdfId}: ${f.error}`)
})
