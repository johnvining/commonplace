import { describe, it, expect } from 'vitest'
import { renderMarkdown } from '../safeMarkdown'
import { findHighlightRange } from '../articleHighlights'

describe('renderMarkdown footnotes', () => {
  it('renders refs as superscript links and definitions with backlinks', () => {
    const html = renderMarkdown(
      'A claim.[^1] Another.[^2]\n\n[^1]: The first note.\n[^2]: The second note, with a [link](https://example.com).',
    )
    expect(html).toContain(
      '<sup class="footnote-ref" id="fnref-1"><a href="#fn-1">1</a></sup>',
    )
    expect(html).toContain(
      '<sup class="footnote-ref" id="fnref-2"><a href="#fn-2">2</a></sup>',
    )
    expect(html).toContain('<section class="footnotes">')
    expect(html).toContain('<li id="fn-1"><p>The first note.')
    expect(html).toContain('href="#fnref-1"')
    expect(html).toContain('<li id="fn-2"><p>The second note')
    expect(html).not.toContain('[^')
  })

  it('numbers by first reference, not definition order', () => {
    const html = renderMarkdown(
      'Second first.[^b] Then first.[^a]\n\n[^a]: Note A.\n[^b]: Note B.',
    )
    expect(html).toContain('id="fnref-1"><a href="#fn-1">1</a>')
    // Definition 1 is B (referenced first), definition 2 is A.
    expect(html.indexOf('Note B.')).toBeLessThan(html.indexOf('Note A.'))
  })

  it('renders an orphan ref as a plain superscript, no dead link', () => {
    const html = renderMarkdown('A claim.[^1] No definition saved.')
    expect(html).toContain('<sup class="footnote-ref">1</sup>')
    expect(html).not.toContain('href="#fn-')
    expect(html).not.toContain('footnotes')
  })

  it('shows an unreferenced definition without a backlink', () => {
    const html = renderMarkdown('Body text.\n\n[^1]: An orphan note.')
    expect(html).toContain('<li id="fn-1"><p>An orphan note.</p></li>')
    expect(html).not.toContain('footnote-backref')
  })

  it('keeps multi-paragraph definitions together', () => {
    const html = renderMarkdown(
      'A claim.[^1]\n\n[^1]: First para of the note.\n\n    Second para of the note.\n\nAfter.',
    )
    expect(html).toContain('First para of the note.')
    expect(html).toContain('Second para of the note.')
    expect(html.indexOf('Second para')).toBeGreaterThan(html.indexOf('footnotes'))
    expect(html).toContain('<p>After.</p>')
  })

  it('does not touch footnote syntax in code', () => {
    const html = renderMarkdown('Use `[^1]` inline.\n\n```\n[^2]: not a note\n```')
    expect(html).toContain('<code>[^1]</code>')
    expect(html).toContain('[^2]: not a note')
    expect(html).not.toContain('footnote-ref')
  })

  it('normalizes legacy Substack footnotes at render time', () => {
    const md = [
      'A claim.[1](https://example.com/p/post#footnote-1-999) More text.',
      '',
      '[1](https://example.com/p/post#footnote-anchor-1-999)',
      '',
      'The substack note.',
    ].join('\n')
    const html = renderMarkdown(md)
    expect(html).toContain(
      '<sup class="footnote-ref" id="fnref-1"><a href="#fn-1">1</a></sup>',
    )
    expect(html).toContain('<li id="fn-1"><p>The substack note.')
    expect(html).not.toContain('example.com/p/post#footnote')
  })

  it('normalizes legacy WordPress endnotes at render time', () => {
    const md = [
      'A claim.[1](https://example.com/post/#_edn1) More text.',
      '',
      '[\\[1\\]](https://example.com/post/#_ednref1) The endnote text.',
    ].join('\n')
    const html = renderMarkdown(md)
    expect(html).toContain('href="#fn-1">1</a>')
    expect(html).toContain('<li id="fn-1"><p>The endnote text.')
    expect(html).not.toContain('_edn')
  })

  it('normalizes legacy Instapaper refs and list definitions', () => {
    const md = [
      'First claim.[1](#ipfootnote0) Second claim.[2](#ipfootnote1)',
      '',
      '1.  [1.](#ipfootnote5)The first instapaper note.',
      '2.  [2.](#ipfootnote6)The second instapaper note.',
      '3.  [1](#ipfootnote0)',
      '4.  [2](#ipfootnote1)',
    ].join('\n')
    const html = renderMarkdown(md)
    expect(html).toContain('href="#fn-1">1</a>')
    expect(html).toContain('href="#fn-2">2</a>')
    expect(html).toContain('<li id="fn-1"><p>The first instapaper note.')
    expect(html).toContain('<li id="fn-2"><p>The second instapaper note.')
    expect(html).not.toContain('ipfootnote')
  })

  it('turns an unpaired legacy dead anchor into a superscript', () => {
    const html = renderMarkdown(
      'A claim.[1](#ipfootnote0)\n\nThe unmarked note paragraph.',
    )
    expect(html).toContain('<sup class="footnote-ref">1</sup>')
    expect(html).not.toContain('ipfootnote')
    expect(html).toContain('The unmarked note paragraph.')
  })

  it('pairs a trailing numbered list that exactly matches the refs', () => {
    const md = [
      'First claim.[1](#ipfootnote0) Second claim.[2](#ipfootnote1) Body continues.',
      '',
      'Closing paragraph.',
      '',
      '1.  The first unmarked note.',
      '2.  The second unmarked note,',
      '    wrapped onto another line.',
    ].join('\n')
    const html = renderMarkdown(md)
    expect(html).toContain('href="#fn-1">1</a>')
    expect(html).toContain('href="#fn-2">2</a>')
    expect(html).toContain('<li id="fn-1"><p>The first unmarked note.')
    expect(html).toContain('<li id="fn-2"><p>The second unmarked note,')
    expect(html).toContain('wrapped onto another line.')
    expect(html).not.toContain('ipfootnote')
  })

  it('pairs across a fenced code block between refs and list', () => {
    const md = [
      'First claim.[1](#ipfootnote0) Second claim.[2](#ipfootnote1)',
      '',
      '```',
      'code [9](#ipfootnote9)',
      '```',
      '',
      '1.  The first note.',
      '2.  The second note.',
    ].join('\n')
    const html = renderMarkdown(md)
    expect(html).toContain('href="#fn-1">1</a>')
    expect(html).toContain('<li id="fn-2"><p>The second note.')
    expect(html).toContain('[9](#ipfootnote9)')
  })

  it('does not pair a trailing list that does not match the refs', () => {
    // Three list items for two references: an ordinary list, or a
    // definition list with a note the references lost. Either way
    // the pairing is not provable, so the list stays body text.
    const md = [
      'First claim.[1](#ipfootnote0) Second claim.[2](#ipfootnote1)',
      '',
      '1.  One.',
      '2.  Two.',
      '3.  Three.',
    ].join('\n')
    const html = renderMarkdown(md)
    expect(html).toContain('<sup class="footnote-ref">1</sup>')
    expect(html).not.toContain('href="#fn-')
    expect(html).toContain('<li>One.</li>')
    expect(html).toContain('<li>Three.</li>')
  })

  it('does not pair a numbered list that is not at the end', () => {
    const md = [
      'First claim.[1](#ipfootnote0) Second claim.[2](#ipfootnote1)',
      '',
      '1.  One.',
      '2.  Two.',
      '',
      'A paragraph after the list.',
    ].join('\n')
    const html = renderMarkdown(md)
    expect(html).not.toContain('href="#fn-')
    expect(html).toContain('A paragraph after the list.')
  })

  it('shows marked definitions even when no reference survived', () => {
    const md = [
      'Body text with no surviving references.',
      '',
      '1.  [1.](#ipfootnote5)The orphan note.',
    ].join('\n')
    const html = renderMarkdown(md)
    expect(html).toContain('<li id="fn-1"><p>The orphan note.</p></li>')
    expect(html).not.toContain('footnote-backref')
    expect(html).not.toContain('ipfootnote')
  })

  it('turns a generic dead footnote anchor into a superscript', () => {
    const html = renderMarkdown('A claim.[1](#footnote-1) More text.')
    expect(html).toContain('<sup class="footnote-ref">1</sup>')
    expect(html).not.toContain('#footnote-1')
  })

  it('drops dead backlinks from unmarked definition paragraphs', () => {
    const html = renderMarkdown(
      'Body text.\n\nThe unmarked note paragraph. [↩](#ipfootnote0)',
    )
    expect(html).toContain('The unmarked note paragraph.')
    expect(html).not.toContain('ipfootnote')
    expect(html).not.toContain('↩')
  })

  it('keeps highlight anchors matching across a footnote ref', () => {
    // The rendered text keeps the same characters the legacy link
    // showed (a bare "1"), so a highlight saved with prefix/suffix
    // spanning the reference still re-finds its range.
    const html = renderMarkdown(
      'The students enrolled.[1](#ipfootnote0) The topic list followed.\n\n[^1]: unused',
    )
    const text = html.replace(/<[^>]+>/g, '')
    const range = findHighlightRange(text, {
      text: 'The topic list',
      prefix: 'enrolled.1 ',
      suffix: ' followed.',
    })
    expect(range).not.toBeNull()
    expect(text.slice(range!.start, range!.end)).toBe('The topic list')
  })
})
