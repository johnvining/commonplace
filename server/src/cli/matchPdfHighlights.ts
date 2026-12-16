import { matchWorkHighlights } from '../resources/pdf/pdfMatchHighlights'
import { runCli } from './run'

// Match baked-in PDF highlights to existing Notes on one Work.
// Never creates a Note; no-match highlights are held in the report.
//   npm run match-pdf-highlights -- <workId>           # dry-run
//   npm run match-pdf-highlights -- <workId> --apply   # write anchors
const args = process.argv.slice(2)
const workId = args.find((a) => !a.startsWith('--'))
const apply = args.includes('--apply')
if (!workId) {
  console.error('Usage: npm run match-pdf-highlights -- <workId> [--apply]')
  process.exit(1)
}

runCli(async () => {
  const r = await matchWorkHighlights(workId, { dryRun: !apply })
  console.log(
    `${r.dryRun ? 'dry-run' : 'applied'}: ${r.matched} matched, ` +
      `${r.held} held, ${r.already} already anchored, ` +
      `${r.skippedNoText} no-text, across ${r.pdfs} PDF(s)`
  )
  for (const h of r.heldList) {
    console.log(`  held p.${h.page} (${h.reason}): ${h.quote.slice(0, 120)}`)
  }
})
