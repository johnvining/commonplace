// Pure tests for author synonyms: no setup.js import, no database,
// no MongoMemoryServer. The helper module under test has no DB
// imports, so this file runs on its own:
//   npx vitest run test/authorSynonyms.test.js
import { describe, expect, it } from 'vitest'
import {
  authorMatchesQuery,
  bestAuthorLabel,
  cleanSynonyms,
  duplicateAuthorForCreate,
  exactAuthorMatch,
  labelMatchesQuery,
  mergedSynonyms,
  normalizeAuthorName,
  rankAuthors,
  synonymConflict,
} from '../src/utils/authorSynonyms.js'

const peirce = { name: 'C. S. Peirce', synonyms: ['Charles Sanders Peirce'] }

describe('duplicateAuthorForCreate (#605)', () => {
  it('matches by canonical name, ignoring case and whitespace', () => {
    expect(duplicateAuthorForCreate('c. s.  peirce', [peirce])).toEqual({
      author: peirce, via: 'name',
    })
  })

  it('matches by synonym', () => {
    expect(duplicateAuthorForCreate('Charles Sanders Peirce', [peirce])).toEqual({
      author: peirce, via: 'synonym',
    })
  })

  it('returns null for a genuinely new person', () => {
    expect(duplicateAuthorForCreate('Charles Peirce', [peirce])).toBeNull()
    expect(duplicateAuthorForCreate('', [peirce])).toBeNull()
    expect(duplicateAuthorForCreate('Anyone', [])).toBeNull()
  })
})

describe('cleanSynonyms', () => {
  it('trims, collapses whitespace, drops empties and dedupes ignoring case', () => {
    expect(
      cleanSynonyms(['  Charles   Sanders Peirce ', '', 'charles sanders peirce', 'C. S. Peirce'])
    ).toEqual(['Charles Sanders Peirce', 'C. S. Peirce'])
  })

  it('drops a synonym that is the author’s own name', () => {
    expect(cleanSynonyms(['c. s.  peirce', 'Charles Sanders Peirce'], 'C. S. Peirce')).toEqual([
      'Charles Sanders Peirce',
    ])
  })

  it('accepts a semicolon-separated string', () => {
    expect(cleanSynonyms(' Charles Sanders Peirce ; ; C. S. Peirce ', 'C. S. Peirce')).toEqual([
      'Charles Sanders Peirce',
    ])
  })

  it('accepts nothing and non-strings', () => {
    expect(cleanSynonyms(undefined)).toEqual([])
    expect(cleanSynonyms(null)).toEqual([])
    expect(cleanSynonyms([42, null, 'Charles Sanders Peirce'])).toEqual(['Charles Sanders Peirce'])
  })
})

describe('labelMatchesQuery', () => {
  it('matches every query word at a word start', () => {
    expect(labelMatchesQuery('Charles Sanders Peirce', 'charles peirce')).toBe(true)
    expect(labelMatchesQuery('Charles Sanders Peirce', 'cha san pei')).toBe(true)
    expect(labelMatchesQuery('Charles Sanders Peirce', 'harles')).toBe(false)
    expect(labelMatchesQuery('Charles Sanders Peirce', 'charles sanders peirce extra')).toBe(false)
  })

  it('ignores trailing punctuation on query words', () => {
    expect(labelMatchesQuery('Charles Sanders Peirce', 'peirce:')).toBe(true)
    expect(labelMatchesQuery('C. S. Peirce', 'c. s. peirce')).toBe(true)
  })

  it('does not match an empty query or label', () => {
    expect(labelMatchesQuery('Charles Sanders Peirce', '')).toBe(false)
    expect(labelMatchesQuery('', 'peirce')).toBe(false)
    expect(labelMatchesQuery(null, 'peirce')).toBe(false)
  })
})

describe('authorMatchesQuery', () => {
  it('finds the author by synonym and by name', () => {
    expect(authorMatchesQuery(peirce, 'Charles Sanders Peirce')).toBe(true)
    expect(authorMatchesQuery(peirce, 'charles peirce')).toBe(true)
    expect(authorMatchesQuery(peirce, 'C. S. Peirce')).toBe(true)
    expect(authorMatchesQuery(peirce, 'peirce')).toBe(true)
  })

  it('never combines words across different synonyms', () => {
    const author = { name: 'Someone Else', synonyms: ['Charles Sanders', 'Peirce, Charles'] }
    expect(authorMatchesQuery(author, 'charles sanders')).toBe(true)
    expect(authorMatchesQuery(author, 'sanders peirce')).toBe(false)
  })

  it('never combines words across name and synonym', () => {
    const author = { name: 'C. S. Peirce', synonyms: ['Charles Sanders'] }
    // "peirce" is only in the name, "sanders" only in the synonym.
    expect(authorMatchesQuery(author, 'peirce sanders')).toBe(false)
    expect(authorMatchesQuery(author, 'charles sanders')).toBe(true)
  })
})

describe('rankAuthors', () => {
  it('orders exact name, exact synonym, name prefix, synonym prefix, then the rest', () => {
    const authors = [
      { name: 'Zed Charles' },
      { name: 'Charlesworth, Ann' },
      { name: 'C. S. Peirce', synonyms: ['Charles Sanders Peirce'] },
      { name: 'Charles Sanders Peirce' },
      { name: 'A. N. Other', synonyms: ['Charles Sanders Peirce Jr.'] },
      { name: 'Ann Charles Sanders' },
    ]
    expect(rankAuthors(authors, 'Charles Sanders Peirce').map((a) => a.name)).toEqual([
      'Charles Sanders Peirce', // exact name
      'C. S. Peirce', // exact synonym
      'A. N. Other', // synonym prefix
      'Ann Charles Sanders', // the rest, alphabetical
      'Charlesworth, Ann',
      'Zed Charles',
    ])
  })

  it('puts a name prefix ahead of a synonym prefix, alphabetical within a group', () => {
    const authors = [
      { name: 'Zola, Émile', synonyms: ['Charles Peirce'] },
      { name: 'Charlesworth, Ann' },
      { name: 'Charles, Ray' },
      { name: 'Abel, Niels', synonyms: ['Charles Sanders'] },
    ]
    expect(rankAuthors(authors, 'charles').map((a) => a.name)).toEqual([
      'Charles, Ray',
      'Charlesworth, Ann',
      'Abel, Niels',
      'Zola, Émile',
    ])
  })

  it('keeps the old name-only ordering: exact, prefixes, then the rest', () => {
    const names = ['Fall of Rome', 'Rome, sack of', 'Romeo', 'Ancient Rome', 'Rome']
    const authors = names.map((name) => ({ name }))
    expect(rankAuthors(authors, 'rome').map((a) => a.name)).toEqual([
      'Rome',
      'Rome, sack of',
      'Romeo',
      'Ancient Rome',
      'Fall of Rome',
    ])
  })
})

describe('bestAuthorLabel', () => {
  it('scores an exact synonym as the label, ahead of a name prefix', () => {
    expect(bestAuthorLabel(peirce, 'Charles Sanders Peirce')).toBe('Charles Sanders Peirce')
  })

  it('keeps the canonical name when it matches as well or better', () => {
    expect(bestAuthorLabel(peirce, 'C. S. Peirce')).toBe('C. S. Peirce')
    expect(bestAuthorLabel(peirce, 'peirce')).toBe('C. S. Peirce')
    expect(bestAuthorLabel(peirce, 'unrelated')).toBe('C. S. Peirce')
  })
})

describe('exactAuthorMatch and synonymConflict', () => {
  it('tells name, synonym and no match apart, ignoring case and spaces', () => {
    expect(exactAuthorMatch(peirce, 'c. s.  peirce')).toBe('name')
    expect(exactAuthorMatch(peirce, 'CHARLES SANDERS PEIRCE')).toBe('synonym')
    expect(exactAuthorMatch(peirce, 'Charles Peirce')).toBeNull()
  })

  it('finds a synonym another author already answers to', () => {
    const others = [{ name: 'Charles Sanders Peirce' }, { name: 'A. N. Other', synonyms: ['Al Other'] }]
    expect(synonymConflict(['Charles Sanders Peirce'], others)?.other.name).toBe(
      'Charles Sanders Peirce'
    )
    expect(synonymConflict(['al other'], others)?.synonym).toBe('al other')
    expect(synonymConflict(['Nobody Else'], others)).toBeNull()
  })
})

describe('mergedSynonyms', () => {
  it('keeps the absorbed author’s name and synonyms findable on the keeper', () => {
    expect(
      mergedSynonyms(peirce, { name: 'Charles Sanders Peirce', synonyms: ['C. S. Peirce', 'CSP'] })
    ).toEqual(['Charles Sanders Peirce', 'CSP'])
  })
})

describe('the Peirce example end to end', () => {
  it('one canonical record, found by either name, displayed by the canonical one', () => {
    const synonyms = cleanSynonyms('Charles Sanders Peirce', 'C. S. Peirce')
    const author = { name: 'C. S. Peirce', synonyms }
    expect(normalizeAuthorName(author.name)).toBe('c. s. peirce')
    expect(authorMatchesQuery(author, 'Charles Sanders Peirce')).toBe(true)
    expect(exactAuthorMatch(author, 'Charles Sanders Peirce')).toBe('synonym')
    expect(rankAuthors([author], 'Charles Sanders Peirce')[0].name).toBe('C. S. Peirce')
    expect(bestAuthorLabel(author, 'Charles Sanders Peirce')).toBe('Charles Sanders Peirce')
  })
})
