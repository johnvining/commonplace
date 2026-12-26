import { describe, expect, it } from 'vitest'
import { mapSpokenToTokens, markBodyRange, markWordRange } from '../ArticleListen'

// Mirror of the native Kit tests for mapTtsWordsToBody (#467):
// duplicate phrases and unspoken blocks must not strand the
// highlight on identical text in the wrong spot.

const normWord = (w: string) =>
  w.replace(/[‘’]/g, "'").toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '')

function tokensOf(body: string) {
  const tokens: Array<{ norm: string; start: number; end: number }> = []
  const re = /\S+/g
  let match: RegExpExecArray | null
  while ((match = re.exec(body))) {
    const norm = normWord(match[0])
    if (norm) tokens.push({ norm, start: match.index, end: match.index + match[0].length })
  }
  return tokens
}

const spokenOf = (text: string) => text.split(' ').map(normWord)

describe('mapSpokenToTokens', () => {
  it('skips a duplicate opening phrase in a heading', () => {
    const bodyWords = ['alpha', 'beta', 'gamma', 'epsilon', 'zeta', 'eta', 'theta']
    const body =
      'alpha beta gamma delta iota kappa lambda mu nu. ' + bodyWords.join(' ')
    const map = mapSpokenToTokens(bodyWords, tokensOf(body))
    expect(map[3]?.start).toBe(body.indexOf('epsilon'))
    expect(map[6]).not.toBeNull()
  })

  it('re-anchors after an unspoken block', () => {
    const spoken = Array.from({ length: 16 }, (_, i) => `w${i + 1}`)
    const junk = Array.from({ length: 8 }, (_, i) => `junk${i + 1}`).join(' ')
    const body = spoken.slice(0, 8).join(' ') + ' ' + junk + ' ' + spoken.slice(8).join(' ')
    const map = mapSpokenToTokens(spoken, tokensOf(body))
    expect(map[7]).not.toBeNull()
    expect(map[15]?.start).toBe(body.indexOf('w16'))
  })

  it('keeps title words off early body words', () => {
    const spoken = ['my', 'title', 'hello', 'wide', 'world', 'twenty', 'friends']
    const map = mapSpokenToTokens(spoken, tokensOf('Hello, wide world — 20 friends.'))
    expect(map[0]).toBeNull()
    expect(map[1]).toBeNull()
    expect(map[2]).toEqual({ start: 0, end: 6 })
    expect(map[5]).toBeNull()
    expect(map[6]).not.toBeNull()
  })

  it('does not jump ahead on a phrase inside an image description', () => {
    // Spoken text has an "Image: ..." description between body
    // paragraphs; it contains the three-word phrase "the river
    // bends" that also appears later in the body. The highlight
    // must stay unmapped through the description and re-lock on
    // the real next paragraph, not jump to the later phrase.
    const body =
      'first paragraph words here now. second paragraph starts again ' +
      'and later the river bends sharply toward the sea today.'
    const spoken = [
      'first', 'paragraph', 'words', 'here', 'now',
      'image', 'a', 'chart', 'where', 'the', 'river', 'bends',
      'upward', 'over', 'time',
      'second', 'paragraph', 'starts', 'again', 'and', 'later',
      'the', 'river', 'bends', 'sharply', 'toward', 'the', 'sea',
      'today',
    ]
    const map = mapSpokenToTokens(spoken, tokensOf(body))
    expect(map[4]).not.toBeNull()
    // Description words (indices 5-14) never map into the body.
    expect(map.slice(5, 15).every(m => m === null)).toBe(true)
    expect(map[15]?.start).toBe(body.indexOf('second'))
    expect(map[28]?.start).toBe(body.indexOf('today'))
  })

  it('flagged image-description words are never painted or used as lock anchors (#600)', () => {
    // V2 payload: the "Image: ..." words are flagged. They form a
    // six-word run ("the river bends sharply toward the") that
    // also appears in the body, so if they could anchor a lock
    // the walk would latch there and paint them. Flagged words
    // must stay unmapped and the walk must re-lock on real text.
    const body =
      'first paragraph words here now. second paragraph starts again today. ' +
      'much later the river bends sharply toward the sea.'
    const spoken = [
      'first', 'paragraph', 'words', 'here', 'now',
      'image', 'the', 'river', 'bends', 'sharply', 'toward', 'the',
      'second', 'paragraph', 'starts', 'again', 'today',
    ]
    const flagged = spoken.map((_, i) => i >= 5 && i <= 11)
    const map = mapSpokenToTokens(spoken, tokensOf(body), flagged)
    expect(map.slice(5, 12).every(m => m === null)).toBe(true)
    expect(map[12]?.start).toBe(body.indexOf('second'))
    expect(map[16]?.start).toBe(body.indexOf('today'))
    // Pre-v2 payload (no flag array): behavior unchanged for the
    // same words — description handling falls back to miss/re-lock.
    const legacy = mapSpokenToTokens(spoken, tokensOf(body))
    expect(legacy[4]).not.toBeNull()
    expect(legacy[16]).not.toBeNull()
  })

  it('mark range takes words within +/-12s and the span they cover (#608)', () => {
    const words = Array.from({ length: 20 }, (_, i) => ({ start: i * 3, end: i * 3 + 2 }))
    expect(markWordRange(words, 30)).toEqual({ first: 6, last: 14 })
    expect(markWordRange(words, 30, 6)).toEqual({ first: 8, last: 12 })
    expect(markWordRange(words, 500)).toBeNull()
    expect(markWordRange([], 30)).toBeNull()
    const mapping = words.map((_, i) => (i % 4 === 3 ? null : { start: i * 10, end: i * 10 + 5 }))
    expect(markBodyRange(mapping, { first: 6, last: 13 })).toEqual({ start: 60, end: 135 })
    expect(markBodyRange(mapping, { first: 3, last: 3 })).toBeNull()
  })

  it('maps the video opening: curly quotes, hyphen split, repeated phrase', () => {
    const body =
      'Shijie Wang’s piece won one a Grand Prize at the ChinaTalk Essay Contest. ' +
      'We loved reading this piece on Chinese conspiracy theories and the governance ' +
      'challenges they create. Shijie Wang is an open-source researcher and Deputy ' +
      'Editor at The Jamestown Foundation’s China Brief. He completed a ' +
      'Master’s in Public Policy at Georgetown University. Since last November, ' +
      'a Douyin account Yang Dongtao （杨东陶） has been posting short videos. ' +
      'Much later, these movements have begun to merge with Chinese pseudo-history ' +
      'conspiracy theories in online discourse today.'
    const spoken = spokenOf(
      "China's new age conspiracy theories and AI " +
        "Shijie Wang's piece won one a Grand Prize at the ChinaTalk Essay Contest. " +
        'We loved reading this piece on Chinese conspiracy theories and the governance challenges they create. ' +
        "Shijie Wang is an open source researcher and Deputy Editor at The Jamestown Foundation's China Brief. " +
        "He completed a Master's in Public Policy at Georgetown University. " +
        'Since last November, a Douyin account Yang Dongtao has been posting short videos.',
    )
    const map = mapSpokenToTokens(spoken, tokensOf(body))
    const at = (w: string, after = 0) => spoken.indexOf(w, after)
    expect(map[at('conspiracy', 8)]?.start).toBe(body.indexOf('conspiracy'))
    expect(map[at('researcher')]?.start).toBe(body.indexOf('researcher'))
    expect(map[at('georgetown')]?.start).toBe(body.indexOf('Georgetown'))
    expect(map[at('videos')]?.start).toBe(body.indexOf('videos'))
  })

  it('rides over number and abbreviation expansions', () => {
    const body =
      'In 2026 the U.S. share rose 12.5% at last, Dr. Lee wrote, and the trend held firm.'
    const spoken = spokenOf(
      'In twenty twenty six the U S share rose twelve point five percent at last, Doctor Lee wrote, and the trend held firm.',
    )
    const map = mapSpokenToTokens(spoken, tokensOf(body))
    expect(map[spoken.indexOf('share')]?.start).toBe(body.indexOf('share'))
    expect(map[spoken.indexOf('lee')]?.start).toBe(body.indexOf('Lee'))
    expect(map[spoken.indexOf('firm')]?.start).toBe(body.indexOf('firm'))
  })
})
