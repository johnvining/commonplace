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
