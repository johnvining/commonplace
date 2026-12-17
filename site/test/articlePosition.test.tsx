import { describe, expect, it } from 'vitest'
import {
  findAnchorInText,
  restoreChoice,
  topBlockAnchor,
  type ArticlePosition,
} from '../articlePosition'

const server = (updatedAt: string): ArticlePosition => ({
  charOffset: 100,
  anchorText: 'Lambda mu nu',
  source: 'listen',
  updatedAt,
  progress: 0.5,
  positionSeconds: 120,
})

describe('restoreChoice', () => {
  it('server wins when local is older or absent', () => {
    expect(restoreChoice(server('2026-12-16T10:00:00Z'), null)).toBe('server')
    expect(
      restoreChoice(server('2026-12-16T10:00:00Z'), {
        anchorText: 'Alpha',
        progress: 0.1,
        updatedAt: new Date('2026-12-16T09:00:00Z').getTime(),
      }),
    ).toBe('server')
  })

  it('newer local (a save that never landed) wins', () => {
    expect(
      restoreChoice(server('2026-12-16T10:00:00Z'), {
        anchorText: 'Psi omega',
        progress: 0.8,
        updatedAt: new Date('2026-12-16T11:00:00Z').getTime(),
      }),
    ).toBe('local')
  })

  it('none when never started', () => {
    expect(restoreChoice(null, null)).toBe('none')
    expect(
      restoreChoice(null, { anchorText: 'Alpha', progress: 0.1, updatedAt: 1 }),
    ).toBe('local')
  })
})

describe('findAnchorInText', () => {
  const full = 'Alpha beta gamma.\nLambda   mu\nnu xi omicron.\nPsi omega.'
  it('matches across whitespace differences', () => {
    expect(findAnchorInText(full, 'Lambda mu nu xi')).toBe(full.indexOf('Lambda'))
  })

  it('repeated paragraph resolves nearest the hint fraction', () => {
    const repeated = 'same words here. ' + 'filler '.repeat(20) + 'same words here.'
    expect(findAnchorInText(repeated, 'same words here', 0.95)).toBe(
      repeated.lastIndexOf('same'),
    )
    expect(findAnchorInText(repeated, 'same words here', 0.05)).toBe(0)
  })

  it('missing anchor is -1', () => {
    expect(findAnchorInText(full, 'not present at all')).toBe(-1)
  })
})

describe('topBlockAnchor', () => {
  const blocks = [
    { text: 'First paragraph', bottom: -50 },
    { text: 'Second   paragraph\nwith breaks', bottom: 200 },
    { text: 'Third paragraph', bottom: 600 },
  ]
  it('first block below the header line', () => {
    expect(topBlockAnchor(blocks, 90)).toBe('Second paragraph with breaks')
  })
  it('at the top, the first block', () => {
    expect(topBlockAnchor(blocks, -100)).toBe('First paragraph')
  })
  it('past the end, the last block', () => {
    expect(topBlockAnchor(blocks, 1000)).toBe('Third paragraph')
  })
})
