import { describe, expect, it } from 'vitest'
import {
  findAnchorInText,
  readLocalPosition,
  writeLocalPosition,
  headerScrolledOff,
  progressPercent,
  restoreChoice,
  snapshotToReport,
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

describe('snapshotToReport', () => {
  it('flush after body removal / scroll clamp reports the captured spot, not the top', () => {
    // Captured mid-article while reading; by flush time the body is
    // gone and live scroll has clamped to 0 on the shorter next
    // page. The report must still be the captured spot.
    const snapshot = {
      anchorText: 'A paragraph deep in the article',
      progress: 0.62,
      capturedAt: 1700000000000,
    }
    expect(snapshotToReport(snapshot)).toEqual({
      anchorText: 'A paragraph deep in the article',
      progress: 0.62,
      updatedAt: 1700000000000,
    })
  })

  it('no snapshot, no report (opening/restoring is not activity)', () => {
    expect(snapshotToReport(null)).toBeNull()
    expect(snapshotToReport(undefined)).toBeNull()
  })

  it('clamps progress and rejects invalid snapshots', () => {
    expect(
      snapshotToReport({ anchorText: 'x', progress: 1.4, capturedAt: 1 })
        ?.progress,
    ).toBe(1)
    expect(
      snapshotToReport({ anchorText: 'x', progress: NaN, capturedAt: 1 }),
    ).toBeNull()
  })
})

describe('progressPercent', () => {
  it('derives the displayed percent from live scroll fraction', () => {
    expect(progressPercent(0)).toBe(0)
    expect(progressPercent(0.37)).toBe(37)
    expect(progressPercent(0.624)).toBe(62)
    expect(progressPercent(0.999)).toBe(100)
    expect(progressPercent(1)).toBe(100)
    // Scrolling back up moves it back down.
    expect(progressPercent(0.1)).toBe(10)
    expect(progressPercent(-0.5)).toBe(0)
    expect(progressPercent(NaN)).toBe(0)
  })
})

describe('headerScrolledOff', () => {
  it('shows the floating bar only once the header is above the viewport', () => {
    expect(headerScrolledOff(true, 120)).toBe(false)
    expect(headerScrolledOff(false, -40)).toBe(true)
    // Below the viewport (not reached) does not show it.
    expect(headerScrolledOff(false, 800)).toBe(false)
    expect(headerScrolledOff(false, 0)).toBe(false)
  })
})

describe('exact refresh position (local scrollY)', () => {
  it('round-trips scrollY and drops a junk scrollY', () => {
    writeLocalPosition('a1', {
      anchorText: 'Alpha',
      progress: 0.4,
      updatedAt: 123,
      scrollY: 4321,
    })
    expect(readLocalPosition('a1')).toEqual({
      anchorText: 'Alpha',
      progress: 0.4,
      updatedAt: 123,
      scrollY: 4321,
    })
    localStorage.setItem(
      'article-position-a2',
      JSON.stringify({ anchorText: 'B', progress: 0.1, updatedAt: 1, scrollY: 'x' }),
    )
    expect(readLocalPosition('a2')?.scrollY).toBeUndefined()
  })
})
