import { describe, it, expect } from 'vitest'
import { stripMarkdown, layoutNotePng, NOTE_PNG } from '../notePng'

// Rough proportional measure: half the font size per character.
const measure = (text: string, size: number) => text.length * size * 0.5

describe('stripMarkdown', () => {
  it('keeps paragraphs, drops markup', () => {
    const md = [
      '# Heading',
      '',
      'A **bold** and *italic* [link](https://example.com) with `code`.',
      '',
      '> quoted line',
      '',
      '- one',
      '- two',
    ].join('\n')
    expect(stripMarkdown(md)).toBe(
      'Heading\n\nA bold and italic link with code.\n\nquoted line\n\n• one\n• two',
    )
  })

  it('empty and markup-only text strip to empty', () => {
    expect(stripMarkdown('')).toBe('')
    expect(stripMarkdown('---\n\n')).toBe('')
  })
})

describe('layoutNotePng', () => {
  it('text, then author and italic work; nothing else', () => {
    const layout = layoutNotePng(
      {
        text: 'Short note.',
        authors: [{ name: 'Jane Smith' }, { name: 'John Doe' }],
        work: 'The Work',
      },
      measure,
    )!
    expect(layout.width).toBe(NOTE_PNG.width)
    const rendered = layout.lines
      .map((l) => l.segments.map((s) => s.text).join(''))
      .join('\n')
    expect(rendered).toBe('Short note.\n— Jane Smith & John Doe, The Work')
    const attribution = layout.lines[layout.lines.length - 1]
    expect(attribution.segments.some((s) => s.italic && s.text.includes('The Work'))).toBe(true)
    expect(attribution.size).toBeLessThan(layout.lines[0].size)
    expect(layout.height).toBeGreaterThan(attribution.y)
  })

  it('missing author or work shows whichever exists; both missing is text only', () => {
    const workOnly = layoutNotePng({ text: 'Hi.', work: 'W' }, measure)!
    expect(workOnly.lines).toHaveLength(2)
    const neither = layoutNotePng({ text: 'Hi.' }, measure)!
    expect(neither.lines).toHaveLength(1)
    expect(layoutNotePng({ text: '  ' }, measure)).toBeNull()
  })

  it('long text wraps inside the margins and grows the height', () => {
    const long = 'word '.repeat(400).trim()
    const layout = layoutNotePng({ text: long, work: 'W' }, measure)!
    const maxWidth = NOTE_PNG.width - NOTE_PNG.padding * 2
    for (const line of layout.lines) {
      const w = line.segments.reduce((sum, s) => sum + measure(s.text, line.size), 0)
      expect(w).toBeLessThanOrEqual(maxWidth)
    }
    expect(layout.height).toBeGreaterThan(1000)
    // Every word survives the wrap.
    const words = layout.lines
      .flatMap((l) => l.segments.map((s) => s.text))
      .join(' ')
      .split(/\s+/)
      .filter((w) => w === 'word')
    expect(words).toHaveLength(400)
  })
})
