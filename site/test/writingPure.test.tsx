import { describe, it, expect } from 'vitest'
import { parseHeadings, parseMarkers } from '../writingPure'

describe('writing outline', () => {
  it('parses heading hierarchy with offsets, skipping fences', () => {
    const md = '# Title\n\n## One\n\n```\n## not a heading\n```\n\n### Deep\n'
    const h = parseHeadings(md)
    expect(h.map((x) => [x.level, x.text])).toEqual([
      [1, 'Title'],
      [2, 'One'],
      [3, 'Deep'],
    ])
    expect(md.slice(h[1].offset, h[1].offset + 6)).toBe('## One')
  })
})

describe('writing TODO/TK', () => {
  it('finds open markers, ignores done ones', () => {
    const md = [
      'TODO: check this',
      'TK — verify the date',
      '- [ ] TODO: open box',
      '- [x] TODO: done box',
      '~~TK struck~~',
    ].join('\n')
    const m = parseMarkers(md)
    expect(m.map((x) => x.kind)).toEqual(['TODO', 'TK', 'TODO'])
    expect(m[0].text).toBe('check this')
  })
})

import { parseNicks, nickAt, linkifyNicks } from '../writingPure'

describe('writing nicks', () => {
  it('finds nicks, colon form included, skipping code', () => {
    const md = '- `n053993` McPhee\n\nSee :w123456 and i000001.\n\n```\nn999999\n```\n'
    expect(parseNicks(md).map((x) => x.nick)).toEqual(['n053993', 'w123456', 'i000001'])
    expect(nickAt(md, md.indexOf('w123456') + 2)).toBe('w123456')
    expect(nickAt(md, 0)).toBeNull()
  })

  it('linkifies bare nicks only', () => {
    const md = 'a n053993 b `n053993` [x](/n053993) :p000001'
    expect(linkifyNicks(md)).toBe(
      'a [n053993](/n053993) b [n053993](/n053993) [x](/n053993) [p000001](/p000001)'
    )
  })
})

import { encodeWritingUrl, parseWritingUrl } from '../writingPure'

describe('writing URL state', () => {
  it('round-trips piece, panes, active pane', () => {
    const state = {
      pieceId: 'abc123',
      paneFiles: ['draft', 'scrap9'] as [string, string],
      activePane: 1 as const,
    }
    expect(encodeWritingUrl(state)).toBe(
      'piece=abc123&left=draft&right=scrap9&pane=1'
    )
    expect(parseWritingUrl('?' + encodeWritingUrl(state))).toEqual(state)
  })

  it('ignores missing and malformed params', () => {
    expect(parseWritingUrl('')).toEqual({})
    expect(parseWritingUrl('?pane=7')).toEqual({})
    expect(parseWritingUrl('piece=x&left=draft')).toEqual({
      pieceId: 'x',
      paneFiles: ['draft', ''],
    })
  })
})

import { normalizeBulletPaste } from '../writingPure'
describe('normalizeBulletPaste', () => {
  it('normalizes pasted bullets into current list', () => {
    expect(normalizeBulletPaste('- one\n- two', '- ')).toBe('one\n- two')
    expect(normalizeBulletPaste('• one\n  • nested', '  - x')).toBe('one\n    - nested')
    expect(normalizeBulletPaste('plain', '- ')).toBeNull()
    expect(normalizeBulletPaste('- one', 'plain')).toBeNull()
  })
})

import { parseFootnotes, insertFootnote, addFootnoteDefinition } from '../writingPure'
describe('writing footnotes', () => {
  const md = [
    'A claim.[^b] Another.[^1] Again.[^b] Missing.[^x]',
    '',
    '[^1]: First defined.',
    '[^b]: Bee note,',
    '    continued here.',
    '[^orphan]: Never referenced.',
    '',
    '```',
    '[^code] not a footnote',
    '```',
    'Inline `[^code]` neither.',
  ].join('\n')
  it('numbers by first reference, then orphans; finds missing', () => {
    const f = parseFootnotes(md)
    expect(f.refs.map((r) => [r.label, r.number])).toEqual([
      ['b', 1], ['1', 2], ['b', 1], ['x', 3],
    ])
    const byLabel = Object.fromEntries(f.definitions.map((d) => [d.label, d]))
    expect(byLabel.b.number).toBe(1)
    expect(byLabel.b.text).toBe('Bee note,\ncontinued here.')
    expect(byLabel.orphan.orphan).toBe(true)
    expect(byLabel.orphan.number).toBe(4)
    expect(f.missing).toEqual([{ label: 'x', number: 3, offset: md.indexOf('[^x]') }])
    expect(md.slice(byLabel['1'].textOffset, byLabel['1'].textOffset + 5)).toBe('First')
  })
  it('inserts a reference and definition without renumbering labels', () => {
    const r = insertFootnote('Hello world.\n\n[^7]: Seven.\n', 5)
    expect(r.label).toBe('8')
    expect(r.text).toContain('Hello[^8] world.')
    expect(r.text.endsWith('[^8]: ')).toBe(true)
    expect(r.textOffset).toBe(r.text.length)
    const empty = insertFootnote('', 0)
    expect(empty.text).toBe('[^1]\n\n[^1]: ')
  })
  it('adds a missing definition at the end', () => {
    const r = addFootnoteDefinition('Text.[^x]', 'x')
    expect(r.text).toBe('Text.[^x]\n\n[^x]: ')
    expect(r.textOffset).toBe(r.text.length)
  })
})

import {
  DEFAULT_DISLIKED_PHRASES,
  findDislikedPhrases,
  normalizeDislikedPhrases,
} from '../writingPure'

describe('disliked phrases', () => {
  it('seeds quite, quiet, quietly, seems, on the one hand', () => {
    expect(DEFAULT_DISLIKED_PHRASES).toEqual([
      'quite',
      'quiet',
      'quietly',
      'seems',
      'on the one hand',
      'hone',
      'pivot',
      'proactive',
      'icon',
      'iconic',
      'issues',
      'awesome',
      'aura',
      'arguably',
      'reach out',
      'went viral',
      'take it to the next level',
      'the fact that',
    ])
  })
  it('matches case-insensitively on word boundaries', () => {
    const text = 'Quite so. It seems, on the one hand, quite-seeming.'
    const hits = findDislikedPhrases(text, DEFAULT_DISLIKED_PHRASES)
    expect(hits.map((h) => text.slice(h.from, h.to))).toEqual([
      'Quite',
      'seems',
      'on the one hand',
      'quite',
    ])
    const mixed = 'THE FACT THAT he would Reach Out is Quite clear.'
    expect(
      findDislikedPhrases(mixed, DEFAULT_DISLIKED_PHRASES).map((h) =>
        mixed.slice(h.from, h.to)
      )
    ).toEqual(['THE FACT THAT', 'Reach Out', 'Quite'])
    // Not inside other words.
    expect(findDislikedPhrases('seemingly acquitted', ['seems', 'quite'])).toEqual([])
  })
  it('longest phrase wins overlaps; whitespace is flexible', () => {
    const text = 'on  the\none hand'
    const hits = findDislikedPhrases(text, ['one', 'on the one hand'])
    expect(hits).toEqual([{ from: 0, to: text.length, phrase: 'on the one hand' }])
  })
  it('normalizes the configured list', () => {
    expect(
      normalizeDislikedPhrases([' Quite ', 'quite', '', 'on   the one hand', 3])
    ).toEqual(['Quite', 'on the one hand'])
    expect(normalizeDislikedPhrases('nope')).toEqual([])
  })
})

import { findRepeatedWords } from '../writingPure'

describe('repeated unusual words', () => {
  it('highlights every occurrence of a repeated distinctive word', () => {
    const text = 'Legions marched. The legions returned, and other legions waited.'
    const hits = findRepeatedWords(text)
    expect(hits.map((h) => text.slice(h.from, h.to))).toEqual([
      'Legions',
      'legions',
      'legions',
    ])
    expect(hits[0].count).toBe(3)
  })
  it('ignores common words, short words, and names', () => {
    const text =
      'McPhee wrote that it would change things, and McPhee ' +
      'was right about the things it changed.'
    expect(findRepeatedWords(text)).toEqual([])
  })
  it('ignores shorter and ordinary topic words', () => {
    const text =
      'The computer changed people, and the computer changed ' +
      'software while people watched the software change.'
    expect(findRepeatedWords(text)).toEqual([])
  })
  it('ignores contractions and common adverbs', () => {
    const text =
      "It doesn't usually exist, and it doesn't usually matter " +
      "because it couldn't usually work and wouldn't usually help."
    expect(findRepeatedWords(text)).toEqual([])
  })
  it('single use is fine', () => {
    expect(findRepeatedWords('The legions marched home.')).toEqual([])
  })
})

import { bulletListState, toggleBulletList } from '../writingPure'

describe('bullet list toggle', () => {
  it('makes a list over the selected lines, selection preserved', () => {
    const text = 'intro\none\ntwo\noutro'
    const from = text.indexOf('one')
    const to = text.indexOf('two') + 3
    const r = toggleBulletList(text, from, to)
    expect(r.text).toBe('intro\n- one\n- two\noutro')
    expect(r.bulleted).toBe(true)
    expect(r.text.slice(r.anchor, r.head)).toBe('one\n- two')
  })
  it('unmakes a list, any bullet marker', () => {
    const text = '- one\n* two\n+ three'
    const r = toggleBulletList(text, 0, text.length)
    expect(r.text).toBe('one\ntwo\nthree')
    expect(r.bulleted).toBe(false)
    expect(bulletListState(text, 0, text.length)).toBe('bulleted')
  })
  it('mixed state makes a list first, second toggle unmakes', () => {
    const text = '- one\ntwo'
    expect(bulletListState(text, 0, text.length)).toBe('mixed')
    const made = toggleBulletList(text, 0, text.length)
    expect(made.text).toBe('- one\n- two')
    expect(toggleBulletList(made.text, 0, made.text.length).text).toBe('one\ntwo')
  })
  it('skips blank lines and keeps indent', () => {
    const text = '  one\n\n  two'
    const r = toggleBulletList(text, 0, text.length)
    expect(r.text).toBe('  - one\n\n  - two')
    expect(toggleBulletList(r.text, 0, r.text.length).text).toBe(text)
  })
  it('selection ending at a line start leaves that line alone', () => {
    const text = 'one\ntwo\nthree'
    const r = toggleBulletList(text, 0, 4)
    expect(r.text).toBe('- one\ntwo\nthree')
  })
  it('caret toggles its own line', () => {
    const text = 'one\ntwo'
    const r = toggleBulletList(text, 5, 5)
    expect(r.text).toBe('one\n- two')
  })
})

