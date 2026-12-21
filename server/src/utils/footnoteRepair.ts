// Dry-run classification of stored article footnotes, for a possible
// bulk repair. Report only: nothing here rewrites markdown, and the
// CLI that uses it (cli/footnoteRepairReport.ts) never writes.
//
// The shapes mirror the render-time pairing in site/safeMarkdown.ts:
// articles saved before extraction learned footnotes carry legacy
// markers, and only some pairings are provable from the stored text
// alone. A pairing is "provable" here exactly when the renderer can
// pair every reference with a definition (and vice versa) without
// guessing: the reference numbers and the definition numbers for a
// shape are the same non-empty set. Anything else is "unprovable"
// and must stay untouched until a human looks at the exact article.
//
// Shapes:
//   markdown                  [^1] refs with [^1]: definitions
//   substack                  [1](...#footnote-1-…) refs,
//                             [1](...#footnote-anchor-1-…) markers
//   wordpress                 [1](...#_edn1) refs,
//                             [\[1\]](...#_ednref1) definitions
//   instapaper-marked         [1](#ipfootnote0) refs, numbered-list
//                             items "1. [1.](#ipfootnote7)Note…"
//   instapaper-trailing-list  [1](#ipfootnote0) refs and a trailing
//                             numbered list that is exactly the
//                             referenced numbers, after the last ref
//   instapaper-unmarked       dead [↩](#ipfootnote…) backlinks with
//                             no marked definitions to pair against
//   generic-anchor            [1](#footnote-1) refs paired with
//                             [^1]: definitions
//
// An article can carry more than one shape; it is provable only if
// every shape present is provable. Fenced code is ignored, matching
// the renderer.

export type FootnoteShape =
  | 'markdown'
  | 'substack'
  | 'wordpress'
  | 'instapaper-marked'
  | 'instapaper-trailing-list'
  | 'instapaper-unmarked'
  | 'generic-anchor'

export type FootnoteStatus = 'none' | 'already-paired' | 'provable' | 'unprovable'

export interface FootnoteClassification {
  status: FootnoteStatus
  shapes: FootnoteShape[]
  // Machine-readable reasons a pairing is not provable; empty when
  // the article is none / already-paired / provable.
  reasons: string[]
  referenceCount: number
  definitionCount: number
}

export interface FootnoteReportArticle {
  id: string
  markdown?: string | null
}

export interface FootnoteShapeReport {
  articles: number
  provable: number
  unprovable: number
  sampleIds: string[]
}

export interface FootnoteRepairReport {
  dryRun: true
  totalArticles: number
  byStatus: Record<FootnoteStatus, number>
  byShape: Partial<Record<FootnoteShape, FootnoteShapeReport>>
  byReason: Record<string, number>
  samples: Record<FootnoteStatus, string[]>
}

function stripFences(md: string): string {
  return md.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, '')
}

function numbersOf(md: string, re: RegExp): string[] {
  return [...md.matchAll(re)].map((m) => m[1])
}

// Compare one shape's reference and definition labels. Pushes a
// reason and returns false when the pairing cannot be proven.
function checkPairing(
  shape: FootnoteShape,
  refs: string[],
  defs: string[],
  reasons: string[],
): boolean {
  const refSet = new Set(refs)
  const defSet = new Set(defs)
  let ok = true
  if (defs.length !== defSet.size) {
    reasons.push(`${shape}:duplicate-definition`)
    ok = false
  }
  if ([...refSet].some((n) => !defSet.has(n))) {
    reasons.push(`${shape}:missing-definition`)
    ok = false
  }
  if ([...defSet].some((n) => !refSet.has(n))) {
    reasons.push(`${shape}:orphan-definition`)
    ok = false
  }
  return ok
}

// The trailing-numbered-list shape, with the same exactness the
// renderer requires: every block from some point to the end starts
// with a numbered item, the item numbers are exactly the referenced
// numbers in order, and the list starts after the last reference.
function hasExactTrailingList(md: string, want: number[]): boolean {
  const junkLines = [
    ...md.matchAll(/^[ \t]*\d+[.)][ \t]+\[\d+\]\(#ipfootnote\d+\)[ \t]*$/gm),
  ].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length] as const)
  const refMatches = [...md.matchAll(/\[(\d+)\]\(#ipfootnote\d+\)/g)].filter(
    (m) => !junkLines.some(([a, b]) => (m.index ?? 0) >= a && (m.index ?? 0) < b),
  )
  if (!refMatches.length) return false
  const lastRef = refMatches[refMatches.length - 1]
  const lastRefEnd = (lastRef.index ?? 0) + lastRef[0].length
  const blocks = md.split(/\n{2,}/)
  const starts: number[] = []
  let offset = 0
  for (const block of blocks) {
    starts.push(offset)
    offset += block.length + 2
  }
  for (let s = 0; s < blocks.length; s++) {
    if (starts[s] <= lastRefEnd) continue
    const tail = blocks.slice(s).filter((b) => b.trim())
    if (!tail.length || !tail.every((b) => /^[ \t]{0,3}\d+[.)][ \t]/.test(b))) {
      continue
    }
    const numbers = tail.flatMap((b) =>
      [...b.matchAll(/^[ \t]{0,3}(\d+)[.)][ \t]+/gm)].map((m) => Number(m[1])),
    )
    if (numbers.length === want.length && numbers.every((n, i) => n === want[i])) {
      return true
    }
  }
  return false
}

export function classifyFootnotes(
  markdown: string | null | undefined,
): FootnoteClassification {
  const md = stripFences(markdown ?? '')
  const shapes: FootnoteShape[] = []
  const reasons: string[] = []
  let referenceCount = 0
  let definitionCount = 0
  let legacyProvable = false

  // Markdown definitions are shared by the markdown and
  // generic-anchor shapes; collect them once.
  const mdDefs = numbersOf(md, /^[ \t]{0,3}\[\^([^\]\s]+)\]:/gm)
  const mdRefs = numbersOf(md, /(?<!\\)\[\^([^\]\s]+)\](?!:)/g)

  // Generic dead anchors pair against markdown definitions, so
  // claim those definitions before judging plain markdown refs.
  const genericRefs = numbersOf(md, /\[(\d+)\]\(#footnote-\1\)/g)
  const genericDefLabels = new Set(genericRefs)
  if (genericRefs.length) {
    shapes.push('generic-anchor')
    referenceCount += new Set(genericRefs).size
    const claimed = mdDefs.filter((label) => genericDefLabels.has(label))
    definitionCount += new Set(claimed).size
    if (checkPairing('generic-anchor', genericRefs, claimed, reasons)) {
      legacyProvable = true
    }
  }

  const plainMdDefs = mdDefs.filter((label) => !genericDefLabels.has(label))
  if (mdRefs.length || plainMdDefs.length) {
    shapes.push('markdown')
    referenceCount += new Set(mdRefs).size
    definitionCount += new Set(plainMdDefs).size
    checkPairing('markdown', mdRefs, plainMdDefs, reasons)
  }

  // Substack: definition markers are the #footnote-anchor- form;
  // the reference regex must not match them.
  const substackRefs = numbersOf(
    md,
    /\[\d+\]\((?:https?:\/\/[^)\s]*)?#footnote-(\d+)-[^)\s]*\)/g,
  )
  const substackDefs = md.includes('#footnote-anchor-')
    ? numbersOf(md, /\[\d+\]\([^)\s]*#footnote-anchor-(\d+)-[^)\s]*\)/g)
    : []
  if (substackRefs.length || substackDefs.length) {
    shapes.push('substack')
    referenceCount += new Set(substackRefs).size
    definitionCount += new Set(substackDefs).size
    if (checkPairing('substack', substackRefs, substackDefs, reasons)) {
      legacyProvable = true
    }
  }

  // WordPress endnotes. Label shapes mirror the renderer exactly
  // (site/safeMarkdown.ts): a bounded numeric label, never an
  // unbounded [^\]]* scan — that backtracks quadratically on
  // bracket-dense articles and hangs the report. The includes
  // guard keeps marker-free articles out of the regexes entirely,
  // matching the renderer's own short-circuits.
  const wpRefs = md.includes('#_edn')
    ? numbersOf(md, /\[\\?\[?\d+\\?\]?\]\([^)\s]*#_edn(\d+)\)/g)
    : []
  const wpDefs = md.includes('#_ednref')
    ? numbersOf(md, /\[\\\[(\d+)\\\]\]\([^)\s]*#_ednref\1\)/g)
    : []
  if (wpRefs.length || wpDefs.length) {
    shapes.push('wordpress')
    referenceCount += new Set(wpRefs).size
    definitionCount += new Set(wpDefs).size
    if (checkPairing('wordpress', wpRefs, wpDefs, reasons)) {
      legacyProvable = true
    }
  }

  // Instapaper. Marked definition items pair by displayed number;
  // the junk tail list of bare references carries no text and is
  // neither a reference nor a definition.
  const ipMarkedDefs = numbersOf(
    md,
    /^[ \t]*\d+[.)][ \t]+\[(\d+)\.\]\(#ipfootnote\d+\)/gm,
  )
  const withoutIpDefs = md
    .replace(/^[ \t]*\d+[.)][ \t]+\[\d+\.\]\(#ipfootnote\d+\).*$/gm, '')
    .replace(/^[ \t]*\d+[.)][ \t]+\[\d+\]\(#ipfootnote\d+\)[ \t]*$/gm, '')
  const ipRefs = numbersOf(withoutIpDefs, /\[(\d+)\]\(#ipfootnote\d+\)/g)
  const ipBacklinks = /\[↩\]\(#ipfootnote\d+\)/.test(md)
  if (ipMarkedDefs.length) {
    shapes.push('instapaper-marked')
    referenceCount += new Set(ipRefs).size
    definitionCount += new Set(ipMarkedDefs).size
    if (checkPairing('instapaper-marked', ipRefs, ipMarkedDefs, reasons)) {
      legacyProvable = true
    }
  } else if (ipRefs.length) {
    referenceCount += new Set(ipRefs).size
    const want = [...new Set(ipRefs.map(Number))].sort((a, b) => a - b)
    if (hasExactTrailingList(md, want)) {
      shapes.push('instapaper-trailing-list')
      definitionCount += want.length
      legacyProvable = true
    } else if (ipBacklinks) {
      shapes.push('instapaper-unmarked')
      reasons.push('instapaper-unmarked:unmarked-definition')
    } else {
      shapes.push('instapaper-trailing-list')
      reasons.push('instapaper-trailing-list:trailing-list-mismatch')
    }
  } else if (ipBacklinks) {
    shapes.push('instapaper-unmarked')
    reasons.push('instapaper-unmarked:unmarked-definition')
  }

  let status: FootnoteStatus
  if (!shapes.length) status = 'none'
  else if (reasons.length) status = 'unprovable'
  else if (legacyProvable) status = 'provable'
  else status = 'already-paired'

  return { status, shapes, reasons, referenceCount, definitionCount }
}

// Aggregate a dry-run report over articles. Pure: callers fetch the
// rows (read-only) and decide what to print. Sample ids are capped
// per status and per shape, in input order.
export function summarizeFootnoteRepair(
  articles: FootnoteReportArticle[],
  sampleLimit = 5,
): FootnoteRepairReport {
  const cap = Math.max(0, Math.min(50, Math.floor(sampleLimit) || 0))
  const report: FootnoteRepairReport = {
    dryRun: true,
    totalArticles: articles.length,
    byStatus: { none: 0, 'already-paired': 0, provable: 0, unprovable: 0 },
    byShape: {},
    byReason: {},
    samples: { none: [], 'already-paired': [], provable: [], unprovable: [] },
  }
  for (const article of articles) {
    const c = classifyFootnotes(article.markdown)
    report.byStatus[c.status] += 1
    if (report.samples[c.status].length < cap) {
      report.samples[c.status].push(article.id)
    }
    for (const shape of c.shapes) {
      const entry = (report.byShape[shape] ??= {
        articles: 0,
        provable: 0,
        unprovable: 0,
        sampleIds: [],
      })
      entry.articles += 1
      if (c.status === 'provable' || c.status === 'already-paired') {
        entry.provable += 1
      } else if (c.status === 'unprovable') {
        entry.unprovable += 1
      }
      if (entry.sampleIds.length < cap) entry.sampleIds.push(article.id)
    }
    for (const reason of c.reasons) {
      report.byReason[reason] = (report.byReason[reason] ?? 0) + 1
    }
  }
  return report
}

export function formatFootnoteRepairReport(report: FootnoteRepairReport): string {
  const lines: string[] = [
    'Footnote bulk-repair dry run (no data changed)',
    `Articles scanned: ${report.totalArticles}`,
    '',
    'By status:',
  ]
  for (const status of ['none', 'already-paired', 'provable', 'unprovable'] as const) {
    const samples = report.samples[status]
    lines.push(
      `  ${status}: ${report.byStatus[status]}` +
        (samples.length ? `  (e.g. ${samples.join(', ')})` : ''),
    )
  }
  const shapeNames = Object.keys(report.byShape).sort()
  if (shapeNames.length) {
    lines.push('', 'By pairing shape:')
    for (const shape of shapeNames) {
      const entry = report.byShape[shape as FootnoteShape] as FootnoteShapeReport
      lines.push(
        `  ${shape}: ${entry.articles} article(s), ` +
          `${entry.provable} provable, ${entry.unprovable} unprovable` +
          (entry.sampleIds.length ? `  (e.g. ${entry.sampleIds.join(', ')})` : ''),
      )
    }
  }
  const reasonNames = Object.keys(report.byReason).sort()
  if (reasonNames.length) {
    lines.push('', 'Unprovable reasons:')
    for (const reason of reasonNames) {
      lines.push(`  ${reason}: ${report.byReason[reason]}`)
    }
  }
  lines.push(
    '',
    'Dry run only. No bulk repair without explicit approval of this exact report.',
  )
  return lines.join('\n')
}
