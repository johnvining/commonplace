import { describe, it, expect } from 'vitest'
import { buildSaveBookmarklet } from '../articleBookmarklet'

describe('buildSaveBookmarklet', () => {
  const origin = 'https://johnnyserv.example.ts.net:8446'
  const token = 'cpsave_' + 'a'.repeat(43)
  const href = buildSaveBookmarklet(origin, token)

  it('is a javascript: bookmarklet posting html to the save endpoint', () => {
    expect(href.startsWith('javascript:')).toBe(true)
    expect(href).toContain(JSON.stringify(origin))
    expect(href).toContain('/api/article/save')
    expect(href).toContain('X-Commonplace-Save-Token')
    expect(href).toContain(JSON.stringify(token))
    expect(href).toContain('location.href')
    expect(href).toContain('readerPath')
  })

  it('says plainly whether it upgraded, kept, or created', () => {
    expect(href).toContain('Upgraded existing article: ')
    expect(href).toContain('Already saved, kept existing text: ')
    expect(href).toContain('Saved new article: ')
    expect(href).toContain('outcome')
  })

  it('strips scripts and page chrome but keeps meta', () => {
    for (const tag of [
      'script', 'style', 'link', 'iframe', 'noscript', 'svg',
      'form', 'button', 'input', 'select', 'textarea',
    ]) {
      expect(href).toContain(tag)
    }
    // Comments via TreeWalker SHOW_COMMENT (128); meta kept in fallback.
    expect(href).toContain('createTreeWalker')
    expect(href).toContain('head meta')
  })

  it('falls back to the largest article/main element over ~3.5MB', () => {
    expect(href).toContain('3500000')
    expect(href).toContain('article,main,[role=main]')
  })

  it('has no closing-script sequence and escapes embedded strings', () => {
    expect(href.toLowerCase()).not.toContain('</script')
    const tricky = buildSaveBookmarklet('https://x.example/"q"', 'cpsave_a"b\\c')
    expect(tricky).toContain(JSON.stringify('https://x.example/"q"'))
    expect(tricky).toContain(JSON.stringify('cpsave_a"b\\c'))
    // The generated script must at least parse.
    const body = tricky.slice('javascript:'.length)
    expect(() => new Function(body)).not.toThrow()
    expect(() => new Function(href.slice('javascript:'.length))).not.toThrow()
  })
})
