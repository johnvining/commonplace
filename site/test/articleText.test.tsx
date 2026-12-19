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

  it('does not speak footnote refs or definition markers', () => {
    const md = [
      'A claim.[^1] A legacy claim.[2](#ipfootnote1) A substack claim.[3](https://example.com/p/x#footnote-3-999)',
      '',
      '[^1]: The note text is read at the end.',
      '',
      '[\\[2\\]](https://example.com/post/#_ednref2) The endnote text.',
    ].join('\n')
    const result = markdownToPlainText(md)
    expect(result.paragraphs[0]).toBe(
      'A claim. A legacy claim. A substack claim.',
    )
    expect(result.text).toContain('The note text is read at the end.')
    expect(result.text).toContain('The endnote text.')
    expect(result.text).not.toContain('[^')
    expect(result.text).not.toContain('ipfootnote')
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
