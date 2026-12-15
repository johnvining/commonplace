import { describe, it, expect } from 'vitest'
import { markdownToPlainText } from '../articleText'

describe('markdownToPlainText', () => {
  it('returns empty for missing markdown', () => {
    expect(markdownToPlainText(null)).toEqual({ text: '', paragraphs: [] })
    expect(markdownToPlainText('')).toEqual({ text: '', paragraphs: [] })
  })

  it('splits paragraphs and joins them for the full text', () => {
    const result = markdownToPlainText('One para.\n\nSecond para\nspanning lines.')
    expect(result.paragraphs).toEqual(['One para.', 'Second para spanning lines.'])
    expect(result.text).toBe('One para.\n\nSecond para spanning lines.')
  })

  it('strips headings, emphasis, links, images and inline code', () => {
    const md = [
      '# The Title',
      '',
      'A **bold** and *italic* [link](https://example.com) with `code` and ![alt](img.png) gone.',
    ].join('\n')
    expect(markdownToPlainText(md).paragraphs).toEqual([
      'The Title',
      'A bold and italic link with code and gone.',
    ])
  })

  it('strips blockquote and list markers', () => {
    const md = '> quoted words\n\n- first\n- second\n\n1. numbered'
    expect(markdownToPlainText(md).paragraphs).toEqual([
      'quoted words',
      'first second',
      'numbered',
    ])
  })

  it('drops rules and table separators, keeps cell text', () => {
    const md = '| Name | Value |\n| --- | --- |\n| a | b |\n\n---\n\nAfter.'
    expect(markdownToPlainText(md).paragraphs).toEqual([
      'Name, Value a, b',
      'After.',
    ])
  })

  it('keeps fenced code as its own paragraph without the fences', () => {
    const md = 'Before.\n\n```js\nconst x = 1\n```\n\nAfter.'
    expect(markdownToPlainText(md).paragraphs).toEqual([
      'Before.',
      'const x = 1',
      'After.',
    ])
  })
})
