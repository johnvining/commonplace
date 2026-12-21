import { describe, expect, it } from 'vitest'
import {
  classifyFootnotes,
  formatFootnoteRepairReport,
  summarizeFootnoteRepair,
} from '../src/utils/footnoteRepair.js'

// Pure tests only: no DB, no setup.js (mongodb-memory-server ban).
// The classifier is the dry-run report for a possible footnote
// bulk repair; it must never call an unprovable pairing provable.

describe('classifyFootnotes', () => {
  it('no markers is none, ordinary lists and links included', () => {
    expect(classifyFootnotes('Plain text with [a link](https://example.com).'))
      .toMatchObject({ status: 'none', shapes: [], reasons: [] })
    expect(classifyFootnotes('Steps:\n\n1. First\n2. Second'))
      .toMatchObject({ status: 'none' })
    expect(classifyFootnotes('')).toMatchObject({ status: 'none' })
    expect(classifyFootnotes(null)).toMatchObject({ status: 'none' })
    expect(classifyFootnotes(undefined)).toMatchObject({ status: 'none' })
  })

  it('paired markdown footnotes are already-paired', () => {
    const md = 'A claim.[^1] Another.[^2]\n\n[^1]: First note.\n[^2]: Second note.'
    expect(classifyFootnotes(md)).toMatchObject({
      status: 'already-paired',
      shapes: ['markdown'],
      reasons: [],
      referenceCount: 2,
      definitionCount: 2,
    })
  })

  it('markdown ref without definition, or orphan definition, is unprovable', () => {
    expect(classifyFootnotes('A claim.[^1] No definition saved.'))
      .toMatchObject({ status: 'unprovable', reasons: ['markdown:missing-definition'] })
    expect(classifyFootnotes('Body.\n\n[^1]: Orphan note.'))
      .toMatchObject({ status: 'unprovable', reasons: ['markdown:orphan-definition'] })
    expect(classifyFootnotes('A.[^1]\n\n[^1]: One.\n[^1]: Duplicate.'))
      .toMatchObject({ status: 'unprovable' })
    expect(classifyFootnotes('A.[^1]\n\n[^1]: One.\n[^1]: Duplicate.').reasons)
      .toContain('markdown:duplicate-definition')
  })

  it('substack refs with matching anchor markers are provable', () => {
    const md = [
      'A claim.[1](https://example.com/p/x#footnote-1-999) More.[2](https://example.com/p/x#footnote-2-999)',
      '',
      '[1](https://example.com/p/x#footnote-anchor-1-999)',
      '',
      'The first note.',
      '',
      '[2](https://example.com/p/x#footnote-anchor-2-999)',
      '',
      'The second note.',
    ].join('\n')
    expect(classifyFootnotes(md)).toMatchObject({
      status: 'provable',
      shapes: ['substack'],
      reasons: [],
    })
  })

  it('substack ref without its anchor marker is unprovable', () => {
    const md = 'A claim.[1](https://example.com/p/x#footnote-1-999) No notes saved.'
    expect(classifyFootnotes(md)).toMatchObject({
      status: 'unprovable',
      shapes: ['substack'],
      reasons: ['substack:missing-definition'],
    })
  })

  it('wordpress endnotes pair by number', () => {
    const md = [
      'A claim.[1](https://example.com/post/#_edn1)',
      '',
      '[\\[1\\]](https://example.com/post/#_ednref1) The note.',
    ].join('\n')
    expect(classifyFootnotes(md)).toMatchObject({
      status: 'provable',
      shapes: ['wordpress'],
      reasons: [],
    })
    expect(classifyFootnotes('A claim.[1](https://example.com/post/#_edn1)'))
      .toMatchObject({ status: 'unprovable', reasons: ['wordpress:missing-definition'] })
  })

  it('instapaper marked definitions pair by displayed number', () => {
    const md = [
      'A claim.[1](#ipfootnote0) Another.[2](#ipfootnote1)',
      '',
      '1. [1.](#ipfootnote7)First note.',
      '2. [2.](#ipfootnote8)Second note.',
      '3. [1](#ipfootnote0)',
    ].join('\n')
    expect(classifyFootnotes(md)).toMatchObject({
      status: 'provable',
      shapes: ['instapaper-marked'],
      reasons: [],
    })
  })

  it('instapaper marked definitions that do not cover the refs are unprovable', () => {
    const md = [
      'A claim.[1](#ipfootnote0) Another.[2](#ipfootnote1)',
      '',
      '1. [1.](#ipfootnote7)Only the first note survived.',
    ].join('\n')
    expect(classifyFootnotes(md)).toMatchObject({
      status: 'unprovable',
      reasons: ['instapaper-marked:missing-definition'],
    })
  })

  it('instapaper exact trailing numbered list is provable', () => {
    const md = [
      'A claim.[1](#ipfootnote0) Another.[2](#ipfootnote1)',
      '',
      '1. First note.',
      '',
      '2. Second note.',
    ].join('\n')
    expect(classifyFootnotes(md)).toMatchObject({
      status: 'provable',
      shapes: ['instapaper-trailing-list'],
      reasons: [],
    })
  })

  it('instapaper trailing list longer or shorter than the refs is unprovable', () => {
    const longer = [
      'A claim.[1](#ipfootnote0)',
      '',
      '1. First note.',
      '',
      '2. A list item that is not a footnote.',
    ].join('\n')
    expect(classifyFootnotes(longer)).toMatchObject({
      status: 'unprovable',
      reasons: ['instapaper-trailing-list:trailing-list-mismatch'],
    })
    expect(classifyFootnotes('A claim.[1](#ipfootnote0) No notes at all.'))
      .toMatchObject({ status: 'unprovable' })
  })

  it('instapaper unmarked definition paragraphs are unprovable', () => {
    const md = [
      'A claim.[1](#ipfootnote0)',
      '',
      'The note text, unmarked. [↩](#ipfootnote0)',
    ].join('\n')
    expect(classifyFootnotes(md)).toMatchObject({
      status: 'unprovable',
      shapes: ['instapaper-unmarked'],
      reasons: ['instapaper-unmarked:unmarked-definition'],
    })
  })

  it('generic dead anchors pair with markdown definitions', () => {
    const md = 'A claim.[1](#footnote-1)\n\n[^1]: The note.'
    expect(classifyFootnotes(md)).toMatchObject({
      status: 'provable',
      shapes: ['generic-anchor'],
      reasons: [],
    })
    expect(classifyFootnotes('A claim.[1](#footnote-1) No definition.'))
      .toMatchObject({
        status: 'unprovable',
        reasons: ['generic-anchor:missing-definition'],
      })
  })

  it('mixed shapes are provable only if every shape is', () => {
    const both = [
      'A.[1](https://example.com/p/x#footnote-1-999) B.[^a]',
      '',
      '[1](https://example.com/p/x#footnote-anchor-1-999)',
      '',
      'Substack note.',
      '',
      '[^a]: Markdown note.',
    ].join('\n')
    expect(classifyFootnotes(both)).toMatchObject({ status: 'provable' })
    expect(classifyFootnotes(both).shapes).toEqual(
      expect.arrayContaining(['substack', 'markdown']),
    )
    const oneBad = `${both}\n\nC.[9](#footnote-9)`
    expect(classifyFootnotes(oneBad)).toMatchObject({ status: 'unprovable' })
  })

  it('markers inside fenced code do not count', () => {
    const md = 'Text.\n\n```\nA claim.[^1] and [1](#ipfootnote0)\n```\n'
    expect(classifyFootnotes(md)).toMatchObject({ status: 'none', shapes: [] })
  })
})

describe('summarizeFootnoteRepair', () => {
  const articles = [
    { id: 'a1', markdown: 'Plain.' },
    { id: 'a2', markdown: 'A.[^1]\n\n[^1]: Note.' },
    {
      id: 'a3',
      markdown:
        'A.[1](https://example.com/p/x#footnote-1-999)\n\n' +
        '[1](https://example.com/p/x#footnote-anchor-1-999)\n\nNote.',
    },
    { id: 'a4', markdown: 'A.[1](#ipfootnote0) No notes.' },
    { id: 'a5', markdown: 'B.[2](#ipfootnote1) No notes either.' },
    { id: 'a6', markdown: null },
  ]

  it('counts by status, shape, and reason, with sample ids', () => {
    const report = summarizeFootnoteRepair(articles)
    expect(report.dryRun).toBe(true)
    expect(report.totalArticles).toBe(6)
    expect(report.byStatus).toEqual({
      none: 2,
      'already-paired': 1,
      provable: 1,
      unprovable: 2,
    })
    expect(report.byShape.substack).toMatchObject({
      articles: 1,
      provable: 1,
      unprovable: 0,
      sampleIds: ['a3'],
    })
    expect(report.byShape['instapaper-trailing-list']).toMatchObject({
      articles: 2,
      provable: 0,
      unprovable: 2,
      sampleIds: ['a4', 'a5'],
    })
    expect(report.byReason).toEqual({
      'instapaper-trailing-list:trailing-list-mismatch': 2,
    })
    expect(report.samples.unprovable).toEqual(['a4', 'a5'])
    expect(report.samples.provable).toEqual(['a3'])
  })

  it('caps samples and formats a dry-run report', () => {
    const report = summarizeFootnoteRepair(articles, 1)
    expect(report.samples.unprovable).toEqual(['a4'])
    expect(report.byShape['instapaper-trailing-list'].sampleIds).toEqual(['a4'])
    const text = formatFootnoteRepairReport(report)
    expect(text).toContain('dry run (no data changed)')
    expect(text).toContain('unprovable: 2')
    expect(text).toContain('substack: 1 article(s), 1 provable, 0 unprovable')
    expect(text).toContain('No bulk repair without explicit approval')
  })

  it('bracket-dense articles classify fast (no regex blowup)', () => {
    // Regression: an unbounded label scan in the WordPress shape
    // backtracked quadratically and hung the dry-run report on a
    // bracket-dense article. 200KB of unmatched brackets must stay
    // well under the test timeout and classify as none.
    const md = '[word '.repeat(34000)
    expect(classifyFootnotes(md)).toMatchObject({ status: 'none', shapes: [] })
    const wp =
      '[word '.repeat(20000) +
      'A claim.[1](https://example.com/post/#_edn1)\n\n' +
      '[\\[1\\]](https://example.com/post/#_ednref1) The note.'
    expect(classifyFootnotes(wp)).toMatchObject({
      status: 'provable',
      shapes: ['wordpress'],
    })
  })

  it('empty input is an empty report', () => {
    const report = summarizeFootnoteRepair([])
    expect(report.totalArticles).toBe(0)
    expect(report.byStatus).toEqual({
      none: 0,
      'already-paired': 0,
      provable: 0,
      unprovable: 0,
    })
    expect(report.byShape).toEqual({})
  })
})
