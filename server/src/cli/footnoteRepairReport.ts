import Article from '../resources/article/article.model'
import {
  formatFootnoteRepairReport,
  summarizeFootnoteRepair,
  type FootnoteReportArticle,
} from '../utils/footnoteRepair'
import { runCli } from './run'

// Dry-run report for a possible Reader footnote bulk repair:
// counts stored articles by footnote pairing shape, provable vs
// unprovable, with sample article ids.
//
//   npm run build
//   node dist/cli/footnoteRepairReport.js            # text report
//   node dist/cli/footnoteRepairReport.js --json     # JSON report
//   node dist/cli/footnoteRepairReport.js --samples 10
//
// Report only. This command performs no writes of any kind, and
// there is deliberately no --apply mode: a bulk repair needs
// explicit approval of the exact report first, and would be a
// separate, reviewed change (repair provable pairings only, keep
// originals recoverable, verify render after).
const args = process.argv.slice(2)

if (args.includes('--apply') || args.includes('--write')) {
  console.error(
    'footnoteRepairReport is dry-run only; refusing to change any data. ' +
      'Run it without --apply/--write to get the report.',
  )
  process.exit(2)
}

const samplesAt = args.indexOf('--samples')
const sampleLimit =
  samplesAt >= 0 ? Number.parseInt(args[samplesAt + 1] ?? '', 10) || 5 : 5
const asJson = args.includes('--json')

runCli(async () => {
  const articles: FootnoteReportArticle[] = []
  // Read-only scan: projection + lean + cursor, no saves anywhere.
  const cursor = Article.find({}, { markdown: 1 }).lean().cursor()
  for await (const doc of cursor) {
    articles.push({ id: String(doc._id), markdown: doc.markdown })
  }
  const report = summarizeFootnoteRepair(articles, sampleLimit)
  console.log(asJson ? JSON.stringify(report, null, 2) : formatFootnoteRepairReport(report))
})
