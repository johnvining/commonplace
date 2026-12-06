import { describe, it, expect } from 'vitest'
import { entityDestinationForModifier } from '../SearchBar'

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
