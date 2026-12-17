// Pure tests for the unified reading/listening position: no
// setup.js, no Mongo, no network.
import { describe, expect, it } from 'vitest'
import {
  articleBodyText,
  deriveLegacyPosition,
  findAnchorOffset,
  mapWordsToBodyText,
  offsetFromSeconds,
  reanchorPosition,
  resolvePositionInput,
  secondsFromOffset,
  shouldApplyPosition,
} from '../src/utils/articlePosition.js'

const markdown = [
  '# The Title',
  '',
  'Alpha beta gamma delta epsilon zeta eta theta iota kappa.',
  '',
  'Lambda mu nu xi omicron pi rho sigma tau upsilon phi chi.',
  '',
  'Psi omega one two three four five six seven eight nine ten.',
].join('\n')
const body = articleBodyText(markdown)

// Alignment as the render produces it: spoken intro words flagged
// non-body, then title, then body words, 0.5s each.
function alignmentWords({ intro = true } = {}) {
  const words = []
  let t = 0
  let chars = 0
  const push = (text, imageDescription = false) => {
    for (const w of text.split(' ')) {
      words.push({
        w,
        start: t,
        end: t + 0.5,
        charStart: chars,
        charEnd: chars + w.length,
        ...(imageDescription ? { imageDescription: true } : {}),
      })
      t += 0.5
      chars += w.length + 1
    }
  }
  if (intro) push('By Jane Doe published January 1 2026', true)
  push(body.replace(/\n+/g, ' '))
  return words
}

describe('articleBodyText', () => {
  it('is paragraphs joined with a blank line, markup stripped', () => {
    expect(body).toContain('The Title\n\nAlpha beta')
    expect(body).not.toContain('#')
  })
})

describe('findAnchorOffset', () => {
  it('finds a snippet across whitespace differences', () => {
    const at = findAnchorOffset(body, 'Lambda mu\n  nu xi')
    expect(at).toBe(body.indexOf('Lambda'))
  })

  it('picks the occurrence nearest the hint', () => {
    const repeated = 'same words here. filler filler. same words here.'
    const second = repeated.lastIndexOf('same')
    expect(findAnchorOffset(repeated, 'same words here', second)).toBe(second)
    expect(findAnchorOffset(repeated, 'same words here', 0)).toBe(0)
  })

  it('returns -1 when absent', () => {
    expect(findAnchorOffset(body, 'not in the article at all')).toBe(-1)
  })
})

describe('seconds <-> offset through alignment', () => {
  const words = alignmentWords()
  const duration = words[words.length - 1].end

  it('intro words are non-body and never anchor the position', () => {
    const mapping = mapWordsToBodyText(words, body)
    expect(mapping.slice(0, 7).every((span) => span === null)).toBe(true)
    // Listening inside the intro: position is the first body word.
    expect(offsetFromSeconds(words, body, 1)).toBe(0)
  })

  it('listening seconds land on the paragraph being spoken', () => {
    const lambdaWord = words.find((w) => w.w === 'Lambda')
    const offset = offsetFromSeconds(words, body, lambdaWord.start + 0.1)
    expect(offset).toBe(body.indexOf('Lambda'))
  })

  it('reading offset converts back to that word start', () => {
    const seconds = secondsFromOffset(words, body, body.indexOf('Lambda'), duration)
    expect(seconds).toBe(words.find((w) => w.w === 'Lambda').start)
  })

  it('round-trips offset -> seconds -> offset', () => {
    const target = body.indexOf('Psi')
    const seconds = secondsFromOffset(words, body, target, duration)
    expect(offsetFromSeconds(words, body, seconds)).toBe(target)
  })

  it('past the end is the body end / duration', () => {
    expect(offsetFromSeconds(words, body, duration + 10)).toBe(body.length)
    expect(secondsFromOffset(words, body, body.length, duration)).toBe(duration)
  })

  it('works without an intro (pre-intro renders)', () => {
    const bare = alignmentWords({ intro: false })
    const lambdaWord = bare.find((w) => w.w === 'Lambda')
    expect(offsetFromSeconds(bare, body, lambdaWord.start)).toBe(
      body.indexOf('Lambda')
    )
  })
})

describe('resolvePositionInput', () => {
  const words = alignmentWords()
  const duration = words[words.length - 1].end

  it('reading anchor resolves offset, progress, and play seconds', () => {
    const resolved = resolvePositionInput(
      {
        source: 'read',
        updatedAt: 1000,
        anchorText: 'Lambda mu nu xi omicron',
        progress: 0.5,
      },
      body,
      words,
      duration
    )
    expect(resolved.charOffset).toBe(body.indexOf('Lambda'))
    expect(resolved.anchorText.startsWith('Lambda')).toBe(true)
    expect(resolved.progress).toBeGreaterThan(0.3)
    expect(resolved.positionSeconds).toBe(
      words.find((w) => w.w === 'Lambda').start
    )
  })

  it('listening seconds resolve offset and progress, keep exact seconds', () => {
    const at = words.find((w) => w.w === 'Psi').start + 0.25
    const resolved = resolvePositionInput(
      { source: 'listen', updatedAt: 2000, positionSeconds: at },
      body,
      words,
      duration
    )
    expect(resolved.charOffset).toBe(body.indexOf('Psi'))
    expect(resolved.positionSeconds).toBe(at)
    expect(resolved.progress).toBeGreaterThan(0.6)
  })

  it('reading before any audio estimates seconds from duration', () => {
    const resolved = resolvePositionInput(
      { source: 'read', updatedAt: 1000, progress: 0.5 },
      body,
      null,
      600
    )
    expect(resolved.positionSeconds).toBe(300)
  })

  it('reading with no audio timing leaves seconds null', () => {
    const resolved = resolvePositionInput(
      { source: 'read', updatedAt: 1000, progress: 0.5 },
      body,
      null,
      null
    )
    expect(resolved.positionSeconds).toBeNull()
    expect(resolved.progress).toBe(0.5)
  })

  it('unresolvable anchor falls back to the progress fraction', () => {
    const resolved = resolvePositionInput(
      {
        source: 'read',
        updatedAt: 1000,
        anchorText: 'text that is not in the body',
        progress: 0.25,
      },
      body,
      null,
      null
    )
    expect(resolved.charOffset).toBe(Math.round(body.length * 0.25))
  })
})

describe('deriveLegacyPosition', () => {
  const words = alignmentWords()
  const duration = words[words.length - 1].end

  it('listening with a timestamp outranks untimestamped progress', () => {
    const at = words.find((w) => w.w === 'Lambda').start
    const derived = deriveLegacyPosition({
      body,
      progress: 0.9,
      positionSeconds: at,
      positionUpdatedAt: new Date(5000),
      words,
      durationSeconds: duration,
    })
    expect(derived.source).toBe('listen')
    expect(derived.charOffset).toBe(body.indexOf('Lambda'))
    expect(derived.updatedAt).toBe(5000)
  })

  it('progress alone seeds a read position of unknown age', () => {
    const derived = deriveLegacyPosition({ body, progress: 0.5 })
    expect(derived.source).toBe('read')
    expect(derived.updatedAt).toBe(0)
    expect(derived.charOffset).toBe(Math.round(body.length * 0.5))
  })

  it('never started derives null', () => {
    expect(deriveLegacyPosition({ body, progress: 0, positionSeconds: 0 })).toBeNull()
  })
})

describe('shouldApplyPosition', () => {
  const existing = { charOffset: 10, anchorText: 'x', source: 'read', updatedAt: 100 }
  it('newer and equal stamps apply, older refused', () => {
    expect(shouldApplyPosition(existing, 101)).toBe(true)
    expect(shouldApplyPosition(existing, 100)).toBe(true)
    expect(shouldApplyPosition(existing, 99)).toBe(false)
  })
  it('age-unknown never outranks a stamped position', () => {
    expect(shouldApplyPosition(existing, 0)).toBe(false)
    expect(shouldApplyPosition(null, 0)).toBe(true)
  })
})

describe('reanchorPosition', () => {
  it('offset follows the anchor when the body changes', () => {
    const changed = 'New opening paragraph here.\n\n' + body
    const position = {
      charOffset: body.indexOf('Lambda'),
      anchorText: 'Lambda mu nu xi omicron pi rho',
      source: 'read',
      updatedAt: 100,
    }
    expect(reanchorPosition(position, changed).charOffset).toBe(
      changed.indexOf('Lambda')
    )
  })
})
