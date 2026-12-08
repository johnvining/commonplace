import { describe, it, expect } from 'vitest'
import { entityDestinationForModifier, quickBarExactMatch } from '../SearchBar'

describe('entityDestinationForModifier', () => {
  it('routes entity modifiers to their pages', () => {
    expect(entityDestinationForModifier('auth', 'a1')).toBe('/auth/a1')
    expect(entityDestinationForModifier('work', 'w1')).toBe('/work/w1')
    expect(entityDestinationForModifier('read', 'w1')).toBe('/read/w1')
    expect(entityDestinationForModifier('idea', 'i1')).toBe('/idea/i1')
    expect(entityDestinationForModifier('pile', 'p1')).toBe('/pile/p1')
  })

  it('routes scan into the work scan flow', () => {
    expect(entityDestinationForModifier('scan', 'w1')).toBe('/work/w1?scan=1')
  })
})

describe('quickBarExactMatch', () => {
  const options = [
    { _id: 'w1', name: 'Israel: What Went Wrong?' },
    { _id: 'w2', name: 'What Went Wrong with Economics' },
  ]

  it('treats a unique exact subtitle as an exact title match', () => {
    expect(quickBarExactMatch(options, 'what went wrong')).toBe('w1')
    expect(quickBarExactMatch(options, 'What Went Wrong?')).toBe('w1')
  })

  it('does not guess when a subtitle is ambiguous', () => {
    expect(quickBarExactMatch([
      { _id: 'a', name: 'One: Same Subtitle' },
      { _id: 'b', name: 'Two: Same Subtitle' },
    ], 'same subtitle')).toBeFalsy()
  })
})
