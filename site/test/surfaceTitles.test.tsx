import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { setPageTitle, setTimerTitle } from '../pageTitle'

const siteRoot = join(__dirname, '..')
const read = (name: string) => readFileSync(join(siteRoot, name), 'utf8')

describe('surface tab titles', () => {
  it('writing sets its title through the pageTitle owner, so the timer restore cannot revert it to commonplace', () => {
    const writing = read('Writing.tsx')
    expect(writing).toContain("setPageTitle('writing')")
    expect(writing).not.toContain('document.title')

    setPageTitle('writing')
    expect(document.title).toBe('writing')
    setTimerTitle('1:05 · commonplace')
    expect(document.title).toBe('1:05 · commonplace')
    setTimerTitle(null)
    expect(document.title).toBe('writing')
  })

  it('pageTitle.ts is the only writer of document.title', () => {
    const writers = readdirSync(siteRoot)
      .filter((name) => /\.tsx?$/.test(name))
      .filter((name) => /document\.title\s*=/.test(read(name)))
    expect(writers).toEqual(['pageTitle.ts'])
  })

  it('each surface keeps its own lowercase name', () => {
    expect(read('Edition.tsx')).toContain("setPageTitle?.('edition')")
    expect(read('Time.tsx')).toContain("setPageTitle('timer')")
    expect(read('Articles.tsx')).toContain("setPageTitle('read later')")
    expect(read('RecentList.tsx')).toContain("setPageTitle('commonplace')")
    expect(read('index.html')).toContain('<title>commonplace</title>')
  })
})
