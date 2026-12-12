import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { authedAgent, createWork } from './setup.js'
import {
  bboxToPixels,
  inferPageLabels,
  joinContinuation,
  stitchPages,
} from '../src/utils/scanStitch.js'
import {
  normalizeBBox,
  normalizeExtraction,
  normalizeVerifiedNotes,
  selectionFromFlankedAnchors,
  SCAN_ANNOTATION_PROMPT,
  SCAN_OCR_PROMPT,
  SCAN_FRONTIER_MODEL,
  SCAN_IMAGE_DETAIL,
  SCAN_MODEL,
  SCAN_REASONING_EFFORT,
} from '../src/utils/scanExtraction.js'

// The vision model is faked per uploaded filename, like autoOcr's OCR.
const fileOf = (location) => path.basename(location).replace(/^[0-9a-f]{24}-/, '')
let extractionsByFile = {}
vi.mock('../src/utils/scanExtraction.js', async (orig) => {
  const actual = await orig()
  return {
    ...actual,
    extractPageWithVision: vi.fn(async (location) => {
      const found = extractionsByFile[fileOf(location)]
      if (!found) throw new Error(`no fake extraction for ${fileOf(location)}`)
      return found
    }),
  }
})
vi.mock('../src/utils/embeddings.js', async (orig) => {
  const actual = await orig()
  return { ...actual, embedNoteIfStale: vi.fn().mockResolvedValue(null) }
})

let imageStoreRoot
let config
beforeAll(async () => {
  imageStoreRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cpscan-'))
  config = (await import('../src/config/index.js')).default
  config.imageStorePath = imageStoreRoot
  config.secrets.openaikey = 'test-key'
})
afterAll(async () => {
  if (imageStoreRoot) await fs.promises.rm(imageStoreRoot, { recursive: true, force: true })
})
beforeEach(() => {
  extractionsByFile = {}
  config.secrets.openaikey = 'test-key'
})

const passage = (text, extra = {}) => ({ kind: 'passage', text, bbox: null, ...extra })
const marginalia = (text, extra = {}) => ({ kind: 'marginalia', text, bbox: null, ...extra })

describe('joinContinuation', () => {
  it('rejoins hyphenated words and spaces the rest', () => {
    expect(joinContinuation('starts here and-', 'finishes there')).toBe(
      'starts here andfinishes there'
    )
    expect(joinContinuation('starts here ', ' finishes')).toBe('starts here finishes')
    expect(joinContinuation('', 'x')).toBe('x')
  })
})

describe('inferPageLabels', () => {
  it('fills gaps from neighbours and flags them as guesses', () => {
    expect(inferPageLabels(['112', null, '114', null, null])).toEqual([
      { label: '112', guessed: false },
      { label: '113', guessed: true },
      { label: '114', guessed: false },
      { label: '115', guessed: true },
      { label: '116', guessed: true },
    ])
  })

  it('counts back from the first known folio', () => {
    expect(inferPageLabels([null, '10'])[0]).toEqual({ label: '9', guessed: true })
  })

  it('refuses to guess a Roman folio without two anchors or a direction', () => {
    expect(inferPageLabels(['xii', null])).toEqual([
      { label: 'xii', guessed: false },
      { label: 'xiii', guessed: true },
    ])
    expect(inferPageLabels([null, 'xii'])[0]).toEqual({ label: 'xi', guessed: true })
    expect(inferPageLabels(['xiii', null, 'xv'])[1]).toEqual({ label: 'xiv', guessed: true })
    expect(inferPageLabels(['frontispiece', null])).toEqual([
      { label: 'frontispiece', guessed: false },
      { label: null, guessed: false },
    ])
  })
})

describe('normalizeExtraction / normalizeBBox', () => {
  it('converts the 0-1000 grid to 0-1 and accepts corner boxes', () => {
    expect(normalizeBBox({ x: 100, y: 200, width: 500, height: 250 })).toEqual({
      x: 0.1, y: 0.2, width: 0.5, height: 0.25,
    })
    expect(normalizeBBox({ x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.3 })).toEqual({
      x: 0.1, y: 0.1, width: 0.30000000000000004, height: 0.19999999999999998,
    })
    expect(normalizeBBox(null)).toBeNull()
    expect(normalizeBBox({ x: 'a' })).toBeNull()
  })

  it('drops empty segments and defaults unknown kinds to passage', () => {
    const out = normalizeExtraction({
      pageNumber: 112,
      segments: [
        { kind: 'marginalia', text: 'cf. Arendt' },
        { text: '  ' },
        { type: '???', text: 'Body text', continues_to_next: true },
      ],
    })
    expect(out.pageLabel).toBe('112')
    expect(out.segments).toHaveLength(2)
    expect(out.segments[1]).toMatchObject({ kind: 'passage', continuesToNext: true })
  })

  it('tolerates junk', () => {
    expect(normalizeExtraction(null)).toEqual({ pageLabel: null, segments: [] })
    expect(normalizeExtraction('nope')).toEqual({ pageLabel: null, segments: [] })
  })

  it('expands a margin bracket to its whole printed paragraph and keeps mark/text boxes apart', () => {
    const out = normalizeExtraction({
      pageLabel: 'xii',
      paragraphs: [
        {
          index: 0,
          text: 'The whole paragraph starts here and finishes here.',
          textBbox: { x: 180, y: 100, width: 650, height: 120 },
          startsMidParagraph: false,
          endsMidParagraph: false,
        },
        {
          index: 1,
          text: 'Another paragraph.',
          textBbox: { x: 180, y: 250, width: 650, height: 80 },
        },
      ],
      segments: [
        {
          kind: 'passage',
          text: 'finishes here.',
          markType: 'margin-bracket',
          wholeParagraph: true,
          paragraphIndexes: [0],
          markBbox: { x: 850, y: 110, width: 12, height: 100 },
          textBbox: { x: 500, y: 170, width: 330, height: 50 },
        },
      ],
    })

    expect(out.segments).toHaveLength(1)
    expect(out.segments[0]).toMatchObject({
      text: 'The whole paragraph starts here and finishes here.',
      wholeParagraph: true,
      markType: 'margin-bracket',
      paragraphIndexes: [0],
      bbox: { x: 0.18, y: 0.1, width: 0.65, height: 0.12 },
      markBbox: { x: 0.85, y: 0.11, width: 0.012, height: 0.1 },
    })
  })

  it('cuts a margin line back to the sentences it flanks, not the whole paragraph', () => {
    const paragraph =
      'First sentence stays out. The marked sentence begins here and runs over several printed lines until it ends. A later sentence also stays out.'
    const out = normalizeExtraction({
      paragraphs: [
        {
          index: 0,
          text: paragraph,
          textBbox: { x: 180, y: 100, width: 650, height: 300 },
        },
      ],
      segments: [
        {
          kind: 'passage',
          // The model over-reached, as on p. xvi: its text (and a
          // stray wholeParagraph claim) run past the pencil.
          text: paragraph,
          markType: 'margin-line',
          markSide: 'left',
          wholeParagraph: true,
          paragraphIndexes: [0],
          firstFlankedText: 'marked sentence begins here',
          lastFlankedText: 'lines until it ends',
          markBbox: { x: 150, y: 160, width: 10, height: 140 },
        },
      ],
    })

    expect(out.segments).toHaveLength(1)
    expect(out.segments[0].text).toBe(
      'The marked sentence begins here and runs over several printed lines until it ends.'
    )
    expect(out.segments[0].wholeParagraph).toBe(false)
    // No textBbox of its own, so the box is the matching slice of
    // the paragraph box rather than the whole paragraph (p. xvi).
    expect(out.segments[0].bbox.x).toBe(0.18)
    expect(out.segments[0].bbox.y).toBeGreaterThan(0.1)
    expect(out.segments[0].bbox.y + out.segments[0].bbox.height).toBeLessThan(0.4)
  })

  it('no longer expands a partial margin-bracket text to its paragraph by default', () => {
    const out = normalizeExtraction({
      paragraphs: [
        {
          index: 0,
          text: 'A long paragraph of which only this much was bracketed, and then much more followed after the pencil stopped for good.',
          textBbox: { x: 180, y: 100, width: 650, height: 120 },
        },
      ],
      segments: [
        {
          kind: 'passage',
          text: 'only this much was bracketed',
          markType: 'margin-bracket',
          paragraphIndexes: [0],
          textBbox: { x: 400, y: 120, width: 300, height: 40 },
        },
      ],
    })

    expect(out.segments[0]).toMatchObject({
      text: 'only this much was bracketed',
      wholeParagraph: false,
      bbox: { x: 0.4, y: 0.12, width: 0.3, height: 0.04 },
    })
  })

  it('never lets a skinny named textBbox stand for a long passage', () => {
    const out = normalizeExtraction({
      segments: [
        {
          kind: 'passage',
          text: 'A passage long enough that twelve thousandths of the photo width cannot contain its words.',
          markType: 'margin-line',
          textBbox: { x: 850, y: 550, width: 12, height: 90 },
        },
      ],
    })
    expect(out.segments[0].bbox).toBeNull()
    expect(out.segments[0].markBbox).toEqual({ x: 0.85, y: 0.55, width: 0.012, height: 0.09 })
  })

  it('gives a lone marginalium the paragraph it comments on as its passage', () => {
    // P. xv: "Facts first" in pencil, no bracket — the draft must
    // carry the printed text, not "(no passage text)".
    const out = normalizeExtraction({
      pageLabel: 'xv',
      paragraphs: [
        {
          index: 0,
          text: 'The present treatise is an attempt to present a modern version of old doctrines.',
          textBbox: { x: 180, y: 400, width: 600, height: 200 },
        },
      ],
      segments: [
        {
          kind: 'marginalia',
          text: 'Facts first',
          paragraphIndexes: [0],
          textBbox: { x: 800, y: 520, width: 90, height: 60 },
        },
      ],
    })
    expect(out.segments.map((s) => s.kind)).toEqual(['passage', 'marginalia'])
    expect(out.segments[0]).toMatchObject({
      text: 'The present treatise is an attempt to present a modern version of old doctrines.',
      bbox: { x: 0.18, y: 0.4, width: 0.6, height: 0.2 },
    })

    const drafts = stitchPages([
      { pageId: 'p1', pageLabel: 'xv', segments: out.segments },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({
      kind: 'passage',
      text: 'The present treatise is an attempt to present a modern version of old doctrines.',
      take: 'Facts first',
    })
  })

  it('snaps flanked anchors over abbreviations and to a whole flanked paragraph', () => {
    const paragraph =
      'Values are current, i.e. of the moment, or normal. The marked claim follows at once.'
    const middle = selectionFromFlankedAnchors(
      paragraph,
      'current, i.e. of the moment',
      'of the moment, or normal'
    )
    expect(middle.text).toBe('Values are current, i.e. of the moment, or normal.')
    expect(
      selectionFromFlankedAnchors(
        'Dr. Marshall wrote clearly. The next sentence follows.',
        'Marshall wrote clearly',
        'wrote clearly'
      ).text
    ).toBe('Dr. Marshall wrote clearly.')
    const whole = selectionFromFlankedAnchors(paragraph, 'Values are current', 'follows at once')
    expect(whole.text).toBe(paragraph)
    expect(selectionFromFlankedAnchors(paragraph, 'not on the page', 'at all')).toBeNull()
  })

  it('lets verified frontier notes replace a wrong geometry quote and pair the take', () => {
    const lines = [
      { text: 'Some of the best work of the present generation has indeed appeared at first sight to be antagonistic.', textBbox: { x: 180, y: 300, width: 600, height: 40 } },
      { text: 'The present treatise is an attempt to present a modern version of old doctrines.', textBbox: { x: 180, y: 600, width: 600, height: 40 } },
      { text: 'Its general scope and purpose are indicated in Book I, at the end of which the chief practical issues are given a bearing.', textBbox: { x: 180, y: 650, width: 600, height: 40 } },
      { text: 'In accordance with English traditions, it is held that the function of the science is to collect facts.', textBbox: { x: 180, y: 700, width: 600, height: 40 } },
    ]
    const out = normalizeExtraction({
      pageLabel: 'xv',
      annotations: [],
      paragraphs: [
        {
          index: 0,
          text: lines.map((line) => line.text).join(' '),
          textBbox: { x: 180, y: 300, width: 600, height: 440 },
          lines,
        },
      ],
      verification: {
        notes: [
          {
            quote: lines[3].text,
            take: 'Facts first',
            bbox: { x: 180, y: 700, width: 600, height: 40 },
          },
        ],
      },
    })

    expect(out.segments.map((s) => s.kind)).toEqual(['passage', 'marginalia'])
    expect(out.segments[0].text).toBe(lines[3].text)
    const drafts = stitchPages([
      { pageId: 'pxv', pageLabel: 'xv', segments: out.segments },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ text: lines[3].text, take: 'Facts first' })
  })

  it('keeps non-overlapping geometry passages and repairs an illegible take from verification', () => {
    const sentences = [
      'Some of the best work of the present generation has indeed appeared.',
      'In accordance with English traditions, it is held that the function of the science is to collect facts.',
      'Under the guidance of Cournot, I was led to attach great importance to increments.',
    ]
    const paragraphs = [
      {
        index: 0,
        text: sentences.join(' '),
        bbox: { x: 0.18, y: 0.1, width: 0.6, height: 0.6 },
        lines: sentences.map((text, i) => ({
          text,
          bbox: { x: 0.18, y: 0.1 + i * 0.2, width: 0.6, height: 0.04 },
        })),
      },
    ]
    const fallback = [
      passage(sentences[0], {
        paragraphIndexes: [0],
        bbox: { x: 0.18, y: 0.1, width: 0.6, height: 0.04 },
      }),
      passage(sentences[2], {
        paragraphIndexes: [0],
        bbox: { x: 0.18, y: 0.5, width: 0.6, height: 0.04 },
      }),
      marginalia('[illegible]', { paragraphIndexes: [0] }),
    ]
    const out = normalizeVerifiedNotes(
      {
        notes: [
          { quote: sentences[1], take: 'Facts first' },
          { quote: '', take: 'Marginal' },
        ],
      },
      paragraphs,
      fallback
    )

    expect(out.filter((s) => s.kind === 'passage').map((s) => s.text)).toEqual(sentences)
    expect(out.filter((s) => s.kind === 'marginalia').map((s) => s.text).sort()).toEqual([
      'Facts first',
      'Marginal',
    ])
  })

  it('ignores a verified quote that is not in the OCR text', () => {
    const out = normalizeExtraction({
      pageLabel: 'xv',
      annotations: [],
      paragraphs: [
        {
          index: 0,
          text: 'In accordance with English traditions, it is held that the Laws of',
          textBbox: { x: 180, y: 700, width: 600, height: 40 },
          lines: [
            {
              text: 'In accordance with English traditions, it is held that the Laws of',
              textBbox: { x: 180, y: 700, width: 600, height: 40 },
            },
          ],
          endsMidParagraph: true,
        },
      ],
      verification: {
        notes: [
          {
            quote:
              'In accordance with English traditions, it is held that the Laws of Economics are statements of tendencies.',
            take: 'Facts first',
          },
        ],
      },
    })

    // The completion came from outside the photograph, so the
    // geometry fallback (here: the unmarked-page paragraph) wins.
    expect(out.segments).toHaveLength(1)
    expect(out.segments[0].text).toBe(
      'In accordance with English traditions, it is held that the Laws of'
    )
    expect(out.segments[0].text).not.toMatch(/statements of tendencies/)
  })

  it('separates whole-object annotation detection from printed-text OCR', () => {
    expect(SCAN_MODEL).toBe('gpt-6.2-sol')
    expect(SCAN_IMAGE_DETAIL).toBe('high')
    expect(SCAN_REASONING_EFFORT).toBe('medium')
    expect(SCAN_FRONTIER_MODEL).toBe('gpt-6.2-astra')
    expect(SCAN_ANNOTATION_PROMPT).toMatch(/every pencil annotation as one whole object/)
    expect(SCAN_ANNOTATION_PROMPT).toMatch(/inner gutter beside the spine may be on either side/)
    expect(SCAN_ANNOTATION_PROMPT).toMatch(/endpointTop/)
    expect(SCAN_ANNOTATION_PROMPT).toMatch(/Do not inventory dog-ears/)
    expect(SCAN_ANNOTATION_PROMPT).not.toMatch(/firstFlankedText/)
    expect(SCAN_OCR_PROMPT).toMatch(/portion printed on each physical line/)
    expect(SCAN_OCR_PROMPT).toMatch(/Do not decide what the reader selected/)
    expect(SCAN_OCR_PROMPT).not.toMatch(/"segments"/)
  })

  it('builds a selection from one whole bracket object before mapping it to lines', () => {
    const firstLines = [
      { text: 'An unmarked opening sentence stays out.', textBbox: { x: 180, y: 100, width: 600, height: 40 } },
      { text: 'A closing sentence also stays out.', textBbox: { x: 180, y: 150, width: 600, height: 40 } },
    ]
    const secondLines = [
      { text: 'The present treatise is an attempt to present a modern version of old doctrines.', textBbox: { x: 180, y: 600, width: 600, height: 40 } },
      { text: 'Its general scope and purpose are indicated in Book I, at the end of which the chief practical issues are given a bearing.', textBbox: { x: 180, y: 650, width: 600, height: 40 } },
      { text: 'In accordance with English traditions, it is held that the function of the science is to collect facts.', textBbox: { x: 180, y: 700, width: 600, height: 40 } },
    ]
    const out = normalizeExtraction({
      pageLabel: 'xv',
      annotations: [
        {
          kind: 'margin-bracket',
          side: 'right',
          bbox: { x: 795, y: 695, width: 25, height: 50 },
          endpointTop: 700,
          endpointBottom: 740,
        },
        {
          kind: 'handwriting',
          side: 'right',
          bbox: { x: 825, y: 700, width: 100, height: 40 },
          text: 'Facts first',
        },
      ],
      paragraphs: [
        {
          index: 0,
          text: firstLines.map((line) => line.text).join(' '),
          textBbox: { x: 180, y: 100, width: 600, height: 90 },
          lines: firstLines,
        },
        {
          index: 1,
          text: secondLines.map((line) => line.text).join(' '),
          textBbox: { x: 180, y: 600, width: 600, height: 140 },
          lines: secondLines,
        },
      ],
    })

    expect(out.annotations).toHaveLength(2)
    expect(out.paragraphs).toHaveLength(2)
    expect(out.segments.map((s) => s.kind)).toEqual(['passage', 'marginalia'])
    expect(out.segments[0]).toMatchObject({
      text: secondLines[2].text,
      markType: 'margin-bracket',
      markIndex: 0,
      paragraphIndexes: [1],
      bbox: { x: 0.18, y: 0.7, width: 0.6, height: 0.04 },
      startsAtFirstLine: false,
      endsAtLastLine: true,
      endsMidSentence: false,
    })
    expect(out.segments[1]).toMatchObject({
      text: 'Facts first',
      paragraphIndexes: [1],
    })
  })

  it('emits only a sentence-completion candidate from an unmarked page top', () => {
    const topLines = [
      { text: 'determining one another.', textBbox: { x: 180, y: 80, width: 600, height: 40 } },
      { text: "Nature's action is complex.", textBbox: { x: 180, y: 130, width: 600, height: 40 } },
    ]
    const cournotLines = [
      { text: 'Under the guidance of Cournot, I was led to attach great importance to increments.', textBbox: { x: 180, y: 300, width: 600, height: 40 } },
    ]
    const out = normalizeExtraction({
      pageLabel: 'xvi',
      annotations: [
        {
          kind: 'margin-line',
          side: 'left',
          bbox: { x: 120, y: 300, width: 10, height: 40 },
          endpointTop: 300,
          endpointBottom: 340,
        },
      ],
      paragraphs: [
        {
          index: 0,
          text: topLines.map((line) => line.text).join(' '),
          textBbox: { x: 180, y: 80, width: 600, height: 90 },
          lines: topLines,
          startsMidParagraph: true,
        },
        {
          index: 1,
          text: cournotLines[0].text,
          textBbox: cournotLines[0].textBbox,
          lines: cournotLines,
        },
      ],
    })

    expect(out.segments).toHaveLength(2)
    expect(out.segments[0]).toMatchObject({
      text: 'determining one another.',
      continuationOnly: true,
      startsAtFirstLine: true,
      startsMidSentence: true,
    })
    expect(out.segments[1]).toMatchObject({
      text: cournotLines[0].text,
      startsMidSentence: false,
    })
  })

  it('boxes a partial selection from the physical lines it touches', () => {
    const lines = [
      { text: 'First sentence stays out.', textBbox: { x: 180, y: 100, width: 500, height: 40 } },
      { text: 'The marked sentence begins here and', textBbox: { x: 180, y: 150, width: 520, height: 40 } },
      { text: 'runs until it ends.', textBbox: { x: 180, y: 200, width: 320, height: 40 } },
      { text: 'A later sentence also stays out.', textBbox: { x: 180, y: 250, width: 500, height: 40 } },
    ]
    const out = normalizeExtraction({
      paragraphs: [
        {
          index: 0,
          text: lines.map((line) => line.text).join(' '),
          textBbox: { x: 180, y: 100, width: 520, height: 190 },
          lines,
        },
      ],
      segments: [
        {
          kind: 'passage',
          text: 'The marked sentence begins here and runs until it ends.',
          markType: 'margin-line',
          paragraphIndexes: [0],
          firstFlankedText: 'marked sentence begins here',
          lastFlankedText: 'runs until it ends',
          // The whole-paragraph mistake in box form; the line
          // boxes for the selected sentences outrank it.
          textBbox: { x: 180, y: 100, width: 520, height: 190 },
        },
      ],
    })

    expect(out.segments[0].bbox).toEqual({ x: 0.18, y: 0.15, width: 0.52, height: 0.09 })
  })

  it('derives page-turn flags from the selection, not merely its paragraph', () => {
    const paragraph = 'Opening sentence. The marked sentence stands alone. Closing sentence.'
    const segment = (text, firstFlankedText, lastFlankedText) => ({
      kind: 'passage',
      text,
      markType: 'margin-line',
      paragraphIndexes: [0],
      firstFlankedText,
      lastFlankedText,
      continuesFromPrev: true,
      continuesToNext: true,
    })
    const out = normalizeExtraction({
      paragraphs: [
        {
          index: 0,
          text: paragraph,
          textBbox: { x: 180, y: 100, width: 650, height: 300 },
          startsMidParagraph: true,
          endsMidParagraph: true,
        },
      ],
      segments: [
        segment('The marked sentence stands alone.', 'marked sentence stands', 'stands alone'),
        segment(paragraph, 'Opening sentence', 'Closing sentence'),
      ],
    })

    expect(out.segments[0]).toMatchObject({
      continuesFromPrev: false,
      continuesToNext: false,
    })
    expect(out.segments[1]).toMatchObject({
      continuesFromPrev: true,
      continuesToNext: true,
    })
  })

  it('recovers an inventoried gutter mark that has no segment', () => {
    const lines = [
      { text: 'An opening sentence stays out.', textBbox: { x: 180, y: 400, width: 500, height: 40 } },
      { text: 'The gutter sentence begins here and', textBbox: { x: 180, y: 450, width: 520, height: 40 } },
      { text: 'continues to its end.', textBbox: { x: 180, y: 500, width: 340, height: 40 } },
      { text: 'A closing sentence stays out.', textBbox: { x: 180, y: 550, width: 500, height: 40 } },
    ]
    const out = normalizeExtraction({
      marks: [
        {
          markType: 'margin-line',
          markSide: 'left',
          markBbox: { x: 40, y: 450, width: 10, height: 90 },
        },
      ],
      paragraphs: [
        {
          index: 0,
          text: lines.map((line) => line.text).join(' '),
          textBbox: { x: 180, y: 400, width: 520, height: 190 },
          lines,
        },
      ],
      segments: [],
    })

    expect(out.segments).toHaveLength(1)
    expect(out.segments[0]).toMatchObject({
      kind: 'passage',
      text: 'The gutter sentence begins here and continues to its end.',
      markType: 'margin-line',
      markSide: 'left',
      markIndex: 0,
      bbox: { x: 0.18, y: 0.45, width: 0.52, height: 0.09 },
      markBbox: { x: 0.04, y: 0.45, width: 0.01, height: 0.09 },
    })
  })

  it('does not duplicate the same selection reported from both gutters', () => {
    const segment = (markSide) => ({
      kind: 'passage',
      text: 'The same sentence was flanked from both sides.',
      markType: 'margin-line',
      markSide,
      paragraphIndexes: [0],
      textBbox: { x: 180, y: 200, width: 500, height: 60 },
    })
    const out = normalizeExtraction({
      paragraphs: [
        {
          index: 0,
          text: 'The same sentence was flanked from both sides.',
          textBbox: { x: 180, y: 200, width: 500, height: 60 },
        },
      ],
      segments: [segment('left'), segment('right')],
    })

    expect(out.segments).toHaveLength(1)
  })

  it('uses a lone marginalium height to quote only its neighbouring sentence', () => {
    const lines = [
      { text: 'First sentence stays out.', textBbox: { x: 180, y: 100, width: 500, height: 40 } },
      { text: 'Facts come before theory here.', textBbox: { x: 180, y: 150, width: 500, height: 40 } },
      { text: 'Last sentence stays out.', textBbox: { x: 180, y: 200, width: 500, height: 40 } },
    ]
    const out = normalizeExtraction({
      paragraphs: [
        {
          index: 0,
          text: lines.map((line) => line.text).join(' '),
          textBbox: { x: 180, y: 100, width: 500, height: 140 },
          lines,
        },
      ],
      segments: [
        {
          kind: 'marginalia',
          text: 'Facts first',
          paragraphIndexes: [0],
          textBbox: { x: 760, y: 150, width: 110, height: 40 },
        },
      ],
    })

    expect(out.segments.map((s) => s.kind)).toEqual(['passage', 'marginalia'])
    expect(out.segments[0]).toMatchObject({
      text: 'Facts come before theory here.',
      wholeParagraph: false,
      bbox: { x: 0.18, y: 0.15, width: 0.5, height: 0.04 },
    })
  })

  it('lets a margin stroke height override anchors that quote the wrong sentences', () => {
    const lines = [
      { text: 'The present treatise is an attempt to present a modern version of old doctrines.', textBbox: { x: 180, y: 600, width: 600, height: 40 } },
      { text: 'Its general scope and purpose are issues are given a bearing, at the end of which the chief practical issues are given a bearing.', textBbox: { x: 180, y: 650, width: 600, height: 40 } },
      { text: 'In accordance with English traditions, it is held that the function of the science is to collect facts.', textBbox: { x: 180, y: 700, width: 600, height: 40 } },
    ]
    const out = normalizeExtraction({
      marks: [
        {
          markType: 'margin-line',
          markSide: 'right',
          markBbox: { x: 800, y: 700, width: 10, height: 40 },
        },
      ],
      paragraphs: [
        {
          index: 0,
          text: lines.map((line) => line.text).join(' '),
          textBbox: { x: 180, y: 600, width: 600, height: 140 },
          lines,
        },
      ],
      segments: [
        {
          kind: 'passage',
          // The live p. xv failure: the model quoted the two
          // sentences above the stroke and boxed the blank bottom
          // margin, while its own mark sat beside the third.
          text: `${lines[0].text} ${lines[1].text}`,
          markIndex: 0,
          markType: 'margin-line',
          paragraphIndexes: [0],
          firstFlankedText: 'The present treatise is an attempt',
          lastFlankedText: 'issues are given a bearing',
          textBbox: { x: 180, y: 860, width: 600, height: 120 },
        },
      ],
    })

    expect(out.segments).toHaveLength(1)
    expect(out.segments[0]).toMatchObject({
      text: lines[2].text,
      bbox: { x: 0.18, y: 0.7, width: 0.6, height: 0.04 },
    })
  })

  it('replaces a wrong companion passage with the sentence beside the handwriting', () => {
    const lines = [
      { text: 'The present treatise is an attempt to present a modern version of old doctrines.', textBbox: { x: 180, y: 600, width: 600, height: 40 } },
      { text: 'Its general scope and purpose are issues are given a bearing, at the end of which the chief practical issues are given a bearing.', textBbox: { x: 180, y: 650, width: 600, height: 40 } },
      { text: 'In accordance with English traditions, it is held that the function of the science is to collect facts.', textBbox: { x: 180, y: 700, width: 600, height: 40 } },
    ]
    const out = normalizeExtraction({
      paragraphs: [
        {
          index: 0,
          text: lines.map((line) => line.text).join(' '),
          textBbox: { x: 180, y: 600, width: 600, height: 140 },
          lines,
        },
      ],
      segments: [
        {
          kind: 'passage',
          text: `${lines[0].text} ${lines[1].text}`,
          markType: 'none',
          paragraphIndexes: [0],
          textBbox: { x: 180, y: 860, width: 600, height: 120 },
        },
        {
          kind: 'marginalia',
          text: 'Facts first',
          paragraphIndexes: [0],
          textBbox: { x: 800, y: 700, width: 100, height: 40 },
        },
      ],
    })

    expect(out.segments.map((s) => s.kind)).toEqual(['passage', 'marginalia'])
    expect(out.segments[0]).toMatchObject({
      text: lines[2].text,
      bbox: { x: 0.18, y: 0.7, width: 0.6, height: 0.04 },
    })
  })

  it('boxes anchorless text where it occurs instead of trusting a displaced rectangle', () => {
    const lines = [
      { text: 'The present treatise is an attempt to present a modern version of old doctrines.', textBbox: { x: 180, y: 600, width: 600, height: 40 } },
      { text: 'Its general scope and purpose are indicated in Book I, at the end of which the chief practical issues are given a bearing.', textBbox: { x: 180, y: 650, width: 600, height: 40 } },
      { text: 'In accordance with English traditions, it is held that the function of the science is to collect facts.', textBbox: { x: 180, y: 700, width: 600, height: 40 } },
    ]
    const out = normalizeExtraction({
      paragraphs: [
        {
          index: 0,
          text: lines.map((line) => line.text).join(' '),
          textBbox: { x: 180, y: 600, width: 600, height: 140 },
          lines,
        },
      ],
      segments: [
        {
          kind: 'passage',
          text: `${lines[0].text} ${lines[1].text}`,
          markType: 'margin-line',
          paragraphIndexes: [0],
          textBbox: { x: 180, y: 860, width: 600, height: 120 },
        },
      ],
    })

    expect(out.segments[0].bbox).toEqual({ x: 0.18, y: 0.6, width: 0.6, height: 0.09 })
  })

  it('keeps exact underline and marginalia boxes when they only reference a paragraph', () => {
    const out = normalizeExtraction({
      paragraphs: [
        {
          index: 0,
          text: 'A long printed paragraph with one underlined phrase.',
          textBbox: { x: 100, y: 100, width: 700, height: 100 },
        },
      ],
      segments: [
        {
          kind: 'passage',
          text: 'one underlined phrase',
          markType: 'underline',
          wholeParagraph: false,
          paragraphIndexes: [0],
          textBbox: { x: 300, y: 140, width: 220, height: 25 },
          markBbox: { x: 300, y: 165, width: 220, height: 4 },
        },
        {
          kind: 'marginalia',
          text: 'exactly',
          paragraphIndexes: [0],
          textBbox: { x: 850, y: 130, width: 100, height: 30 },
        },
      ],
    })

    expect(out.segments[0]).toMatchObject({
      text: 'one underlined phrase',
      bbox: { x: 0.3, y: 0.14, width: 0.22, height: 0.025 },
    })
    expect(out.segments[1]).toMatchObject({
      text: 'exactly',
      bbox: { x: 0.85, y: 0.13, width: 0.1, height: 0.03 },
    })
  })
})

describe('bboxToPixels', () => {
  it('clamps to the image with padding', () => {
    expect(bboxToPixels({ x: 0, y: 0, width: 0.1, height: 0.1 }, 1000, 1000, 0.02))
      .toEqual({ left: 0, top: 0, width: 120, height: 120 })
    expect(bboxToPixels({ x: 0.95, y: 0.95, width: 0.05, height: 0.05 }, 1000, 800, 0))
      .toEqual({ left: 950, top: 760, width: 50, height: 40 })
  })
})

describe('stitchPages', () => {
  it('splits a page by brackets and puts marginalia in the take', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1',
        pageLabel: '112',
        segments: [
          passage('First passage.', { bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.1 } }),
          marginalia('cf. Arendt', { bbox: { x: 0.02, y: 0.1, width: 0.06, height: 0.05 } }),
          passage('Second passage.', { bbox: { x: 0.1, y: 0.5, width: 0.8, height: 0.1 } }),
        ],
      },
    ])
    expect(drafts).toHaveLength(2)
    expect(drafts[0]).toMatchObject({
      text: 'First passage.', take: 'cf. Arendt', pageLabel: '112',
    })
    expect(drafts[1]).toMatchObject({ text: 'Second passage.', take: '' })
  })

  it('attaches a top-of-page marginalium to the first passage below it', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1',
        pageLabel: '5',
        segments: [marginalia('important!'), passage('The passage.')],
      },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0].take).toBe('important!')
  })

  it('joins a bracket spanning the page turn into one draft with a page range', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1', pageLabel: '112',
        segments: [passage('It begins mid argu-', { continuesToNext: true })],
      },
      {
        pageId: 'p2', pageLabel: '113', pageGuessed: true,
        segments: [passage('ment and ends.', { continuesFromPrev: true }), passage('Next.')],
      },
    ])
    expect(drafts).toHaveLength(2)
    expect(drafts[0]).toMatchObject({
      text: 'It begins mid argument and ends.',
      pageLabel: '112–113',
      pageGuessed: true,
    })
    expect(drafts[0].pages.map((r) => r.page)).toEqual(['p1', 'p2'])
  })

  it('uses a page-top completion candidate without swallowing the next paragraph', () => {
    const drafts = stitchPages([
      {
        pageId: 'pxv',
        pageLabel: 'xv',
        segments: [
          passage('In accordance with English traditions, it is held that the Laws of', {
            continuesToNext: true,
            endsAtLastLine: true,
            endsMidSentence: true,
          }),
        ],
      },
      {
        pageId: 'pxvi',
        pageLabel: 'xvi',
        segments: [
          passage('determining one another.', {
            continuationOnly: true,
            startsAtFirstLine: true,
            startsMidSentence: true,
          }),
          passage('Under the guidance of Cournot, I was led to attach great importance to increments.', {
            continuesFromPrev: true,
            startsAtFirstLine: false,
            startsMidSentence: false,
          }),
        ],
      },
    ])

    expect(drafts).toHaveLength(2)
    expect(drafts[0]).toMatchObject({
      text: 'In accordance with English traditions, it is held that the Laws of determining one another.',
      pageLabel: 'xv–xvi',
    })
    expect(drafts[1].text).toMatch(/^Under the guidance/)
  })

  it('never joins a rich open selection to a new paragraph flagged as a continuation', () => {
    const drafts = stitchPages([
      {
        pageId: 'pxv',
        pageLabel: 'xv',
        segments: [
          passage('A selection that runs out of page mid-sentence', {
            continuesToNext: true,
            endsAtLastLine: true,
            endsMidSentence: true,
          }),
        ],
      },
      {
        pageId: 'pxvi',
        pageLabel: 'xvi',
        segments: [
          passage('A new paragraph begins here.', {
            continuesFromPrev: true,
            startsAtFirstLine: false,
            startsMidSentence: false,
          }),
        ],
      },
    ])

    expect(drafts).toHaveLength(2)
  })

  it('does not stitch across a known page gap on one continuation flag alone', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1', pageLabel: 'vii',
        segments: [passage('It begins on vii.', { continuesToNext: true })],
      },
      {
        pageId: 'p2', pageLabel: 'xii',
        segments: [passage('A separate later passage.')],
      },
    ])
    expect(drafts).toHaveLength(2)
    expect(drafts[0].pageLabel).toBe('vii')
    expect(drafts[1].pageLabel).toBe('xii')
  })

  it('stitches across a known page gap only when both pages flag the same passage', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1', pageLabel: 'vii',
        segments: [passage('A long paragraph begins-', { continuesToNext: true })],
      },
      {
        pageId: 'p2', pageLabel: 'xii',
        segments: [passage('and eventually ends.', { continuesFromPrev: true })],
      },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({
      text: 'A long paragraph beginsand eventually ends.',
      pageLabel: 'vii–xii',
    })
  })

  it('stitches consecutive Roman-folio pages on the existing one-flag rule', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1', pageLabel: 'xi',
        segments: [passage('Across the turn-', { continuesToNext: true })],
      },
      {
        pageId: 'p2', pageLabel: 'xii',
        segments: [passage('it lands.')],
      },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0].pageLabel).toBe('xi–xii')
  })

  it('does not let a paragraph index from one photo claim marginalia on the next', () => {
    const drafts = stitchPages([
      {
        pageId: 'p1',
        pageLabel: '1',
        segments: [
          passage('It starts here and-', {
            continuesToNext: true,
            paragraphIndexes: [0],
          }),
        ],
      },
      {
        pageId: 'p2',
        pageLabel: '2',
        segments: [
          passage('finishes here.', {
            continuesFromPrev: true,
            paragraphIndexes: [1],
            bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.1 },
          }),
          passage('A separate paragraph.', {
            paragraphIndexes: [0],
            bbox: { x: 0.1, y: 0.5, width: 0.8, height: 0.1 },
          }),
          marginalia('about the separate one', {
            paragraphIndexes: [0],
            bbox: { x: 0.02, y: 0.5, width: 0.06, height: 0.05 },
          }),
        ],
      },
    ])

    expect(drafts).toHaveLength(2)
    expect(drafts[0]).toMatchObject({ text: 'It starts here andfinishes here.', take: '' })
    expect(drafts[1]).toMatchObject({
      text: 'A separate paragraph.',
      take: 'about the separate one',
    })
  })

  it('stands marginalia alone when the page has no marked passage', () => {
    const drafts = stitchPages([
      { pageId: 'p1', pageLabel: '9', segments: [marginalia('whole page is wrong')] },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ kind: 'marginalia', text: '', take: 'whole page is wrong' })
  })
})

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function untilReview(agent, batchId) {
  for (let i = 0; i < 200; i++) {
    const res = await agent.get(`/api/scan/${batchId}`).expect(200)
    if (res.body.data.batch.status === 'review') return res.body.data
    await sleep(25)
  }
  throw new Error('batch never reached review')
}

async function buildBatch(agent) {
  const work = await createWork(agent, { name: 'Annotated Book' })
  const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
  const batchId = created.body.data._id
  extractionsByFile = {
    'p112.jpg': {
      pageLabel: '112',
      segments: [
        passage('First marked passage.', { bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.1 } }),
        marginalia('cf. Arendt', { bbox: { x: 0.02, y: 0.1, width: 0.06, height: 0.05 } }),
        passage('A bracket that starts here and continues-', {
          bbox: { x: 0.1, y: 0.7, width: 0.8, height: 0.2 },
          continuesToNext: true,
        }),
      ],
    },
    'p113.jpg': {
      pageLabel: '113',
      segments: [
        passage('over the page turn.', { continuesFromPrev: true }),
        passage('Another passage entirely.'),
      ],
    },
  }
  for (const name of ['p112.jpg', 'p113.jpg']) {
    await agent
      .put(`/api/scan/${batchId}/pages`)
      .attach('image', Buffer.from('not a real jpeg'), name)
      .expect(201)
  }
  await agent.post(`/api/scan/${batchId}/extract`).send({}).expect(200)
  const data = await untilReview(agent, batchId)
  return { work, batchId, ...data }
}

describe('scan batch API', () => {
  it('requires an existing work', async () => {
    const agent = await authedAgent()
    await agent.post('/api/scan/').send({}).expect(400)
    await agent.post('/api/scan/').send({ work: 'a'.repeat(24) }).expect(404)
  })

  it('extracts pages into stitched drafts with page numbers', async () => {
    const agent = await authedAgent()
    const { pages, drafts } = await buildBatch(agent)
    expect(pages.map((p) => p.pageLabel)).toEqual(['112', '113'])
    expect(drafts).toHaveLength(3)
    expect(drafts[0]).toMatchObject({
      text: 'First marked passage.', take: 'cf. Arendt', pageLabel: '112', status: 'pending',
    })
    expect(drafts[1]).toMatchObject({
      text: 'A bracket that starts here and continuesover the page turn.',
      pageLabel: '112–113',
    })
    expect(drafts[1].pages).toHaveLength(2)
    expect(drafts[2]).toMatchObject({ text: 'Another passage entirely.', pageLabel: '113' })
  })

  it('extracts pages with bounded parallelism while keeping draft order', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'Parallel Pages' })
    const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
    const batchId = created.body.data._id
    const names = [1, 2, 3, 4, 5].map((n) => `parallel-${n}.jpg`)
    for (const name of names) {
      await agent.put(`/api/scan/${batchId}/pages`).attach('image', Buffer.from('x'), name).expect(201)
    }

    const { runScanExtraction } = await import('../src/resources/scan/scan.controllers.js')
    const delays = { 1: 80, 2: 50, 3: 25, 4: 10, 5: 5 }
    const events = []
    let active = 0
    let maxActive = 0
    const extractor = async (location) => {
      const pageNumber = Number(fileOf(location).match(/parallel-(\d)\.jpg/)?.[1])
      events.push(`start:${pageNumber}`)
      active += 1
      maxActive = Math.max(maxActive, active)
      try {
        await sleep(delays[pageNumber])
        if (pageNumber === 5) throw new Error('page five failed')
        return {
          pageLabel: String(pageNumber),
          segments: [passage(`Passage ${pageNumber}.`)],
        }
      } finally {
        active -= 1
        events.push(`end:${pageNumber}`)
      }
    }

    const data = await runScanExtraction(batchId, extractor)
    expect(maxActive).toBe(3)
    expect(events.indexOf('start:4')).toBeLessThan(events.indexOf('end:1'))
    expect(data.pages.map((p) => p.extractionStatus)).toEqual([
      'extracted', 'extracted', 'extracted', 'extracted', 'failed',
    ])
    expect(data.drafts.map((d) => d.text)).toEqual([
      'Passage 1.', 'Passage 2.', 'Passage 3.', 'Passage 4.',
    ])
    expect(data.drafts.map((d) => d.pageLabel)).toEqual(['1', '2', '3', '4'])
  })

  it('rebuilds drafts from stored raw extraction without another vision call', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'Raw Rebuild' })
    const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
    const batchId = created.body.data._id
    const paragraph = 'First sentence. The marked sentence is here. Last sentence.'
    extractionsByFile = {
      'raw.jpg': {
        pageLabel: '5',
        segments: [passage('Old normalized text.')],
        raw: {
          pageLabel: '5',
          paragraphs: [
            {
              index: 0,
              text: paragraph,
              textBbox: { x: 100, y: 100, width: 700, height: 200 },
              lines: [],
            },
          ],
          segments: [
            {
              kind: 'passage',
              text: paragraph,
              markType: 'margin-line',
              paragraphIndexes: [0],
              firstFlankedText: 'marked sentence is here',
              lastFlankedText: 'sentence is here',
            },
          ],
        },
      },
    }
    await agent
      .put(`/api/scan/${batchId}/pages`)
      .attach('image', Buffer.from('not a real jpeg'), 'raw.jpg')
      .expect(201)
    await agent.post(`/api/scan/${batchId}/extract`).send({}).expect(200)
    const first = await untilReview(agent, batchId)
    expect(first.drafts[0].text).toBe('Old normalized text.')

    extractionsByFile = {}
    await agent.post(`/api/scan/${batchId}/extract`).send({}).expect(200)
    const rebuilt = await untilReview(agent, batchId)
    expect(rebuilt.drafts[0].text).toBe('The marked sentence is here.')
  })

  it('serves the page photo for review', async () => {
    const agent = await authedAgent()
    const { batchId, pages } = await buildBatch(agent)
    const res = await agent
      .get(`/api/scan/${batchId}/pages/${pages[0]._id}/image`)
      .expect(200)
    expect(res.body.toString()).toBe('not a real jpeg')
  })

  it('serves an SDR display copy without an HDR gain map', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'HDR Page' })
    const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
    const batchId = created.body.data._id
    const sharp = (await import('sharp')).default
    const width = 64
    const height = 32
    const raw = Buffer.alloc(width * height * 3 * 2)
    for (let i = 0; i < width * height; i++) {
      const value = Math.round(((i % width) / (width - 1)) * 65535)
      raw.writeUInt16LE(value, i * 6)
      raw.writeUInt16LE(Math.round(value / 2), i * 6 + 2)
      raw.writeUInt16LE(65535 - value, i * 6 + 4)
    }
    const hdr = await sharp(raw, { raw: { width, height, channels: 3, depth: 'ushort' } })
      .withGainMap()
      .jpeg({ quality: 95 })
      .toBuffer()
    expect((await sharp(hdr).metadata()).gainMap).toBeDefined()

    const uploaded = await agent
      .put(`/api/scan/${batchId}/pages`)
      .attach('image', hdr, 'hdr.jpg')
      .expect(201)
    const res = await agent
      .get(`/api/scan/${batchId}/pages/${uploaded.body.data._id}/image`)
      .expect(200)
    expect(res.headers['content-type']).toMatch(/^image\/jpeg/)
    const meta = await sharp(res.body).metadata()
    expect(meta).toMatchObject({ format: 'jpeg', width, height, space: 'srgb', depth: 'uchar' })
    expect(meta.gainMap).toBeUndefined()
  })

  it('guesses a missed page number from its neighbours, flagged', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'Survey' })
    const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
    const batchId = created.body.data._id
    extractionsByFile = {
      'a.jpg': { pageLabel: '20', segments: [passage('Twenty.')] },
      'b.jpg': { pageLabel: null, segments: [passage('Unnumbered.')] },
      'c.jpg': { pageLabel: '22', segments: [passage('Twenty-two.')] },
    }
    for (const name of ['a.jpg', 'b.jpg', 'c.jpg']) {
      await agent.put(`/api/scan/${batchId}/pages`).attach('image', Buffer.from('x'), name).expect(201)
    }
    await agent.post(`/api/scan/${batchId}/extract`).send({}).expect(200)
    const { pages, drafts } = await untilReview(agent, batchId)
    expect(pages[1]).toMatchObject({ pageLabel: '21', pageGuessed: true })
    expect(drafts[1]).toMatchObject({ pageLabel: '21', pageGuessed: true })
  })

  it('approves a draft into a real note with page, take, and an image', async () => {
    const agent = await authedAgent()
    const { work, drafts } = await buildBatch(agent)
    const res = await agent.post(`/api/scan/drafts/${drafts[0]._id}/approve`).send({}).expect(201)
    const note = res.body.data.note
    expect(note).toMatchObject({
      text: 'First marked passage.',
      take: 'cf. Arendt',
      page: '112',
      work: work._id,
    })
    expect(note.images).toHaveLength(1)
    // The upload is not a decodable image, so the note carries the
    // full-page fallback copy under its own id — and the file exists.
    expect(fs.existsSync(path.join(imageStoreRoot, note.images[0]))).toBe(true)
    const Note = (await import('../src/resources/note/note.model.js')).default
    const stored = await Note.findById(note._id).lean()
    expect(stored.textSource).toBe('ocr')
    expect(res.body.data.draft).toMatchObject({ status: 'approved', note: note._id })
    await agent.post(`/api/scan/drafts/${drafts[0]._id}/approve`).send({}).expect(400)
  })

  it('refuses to approve without a page number unless told to', async () => {
    const agent = await authedAgent()
    const { drafts } = await buildBatch(agent)
    await agent.put(`/api/scan/drafts/${drafts[2]._id}`).send({ pageLabel: '' }).expect(200)
    await agent.post(`/api/scan/drafts/${drafts[2]._id}/approve`).send({}).expect(400)
    const res = await agent
      .post(`/api/scan/drafts/${drafts[2]._id}/approve`)
      .send({ allowNoPage: true })
      .expect(201)
    expect(res.body.data.note.page).toBeUndefined()
  })

  it('splits at the cursor and merges back', async () => {
    const agent = await authedAgent()
    const { batchId, drafts } = await buildBatch(agent)
    const at = 'Another passage '.length
    const split = await agent
      .post(`/api/scan/drafts/${drafts[2]._id}/split`)
      .send({ at })
      .expect(200)
    expect(split.body.data.map((d) => d.text)).toEqual(['Another passage', 'entirely.'])
    const merged = await agent
      .post(`/api/scan/drafts/${split.body.data[0]._id}/merge-next`)
      .send({})
      .expect(200)
    expect(merged.body.data.text).toBe('Another passage entirely.')
    const after = await agent.get(`/api/scan/${batchId}`).expect(200)
    expect(after.body.data.drafts).toHaveLength(3)
    await agent
      .post(`/api/scan/drafts/${merged.body.data._id}/split`)
      .send({ at: 0 })
      .expect(400)
  })

  it('discards, then approve-all finishes the batch', async () => {
    const agent = await authedAgent()
    const { batchId, drafts } = await buildBatch(agent)
    await agent.delete(`/api/scan/drafts/${drafts[2]._id}`).expect(200)
    const res = await agent.post(`/api/scan/${batchId}/approve-all`).send({}).expect(200)
    expect(res.body.data).toMatchObject({ remaining: 0, skipped: [] })
    expect(res.body.data.approved).toHaveLength(2)
    const after = await agent.get(`/api/scan/${batchId}`).expect(200)
    expect(after.body.data.batch.status).toBe('done')
    const list = await agent.get(`/api/scan/work/${after.body.data.batch.work}`).expect(200)
    expect(list.body.data[0]).toMatchObject({ pageCount: 2, pendingDrafts: 0 })
  })

  it('crops the passage region onto the note for a real image', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'Crops' })
    const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
    const batchId = created.body.data._id
    extractionsByFile = {
      'real.jpg': {
        pageLabel: '7',
        segments: [
          passage('Cropped words.', { bbox: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } }),
        ],
      },
    }
    const sharp = (await import('sharp')).default
    const jpeg = await sharp({
      create: { width: 400, height: 400, channels: 3, background: '#888888' },
    }).jpeg().toBuffer()
    await agent.put(`/api/scan/${batchId}/pages`).attach('image', jpeg, 'real.jpg').expect(201)
    await agent.post(`/api/scan/${batchId}/extract`).send({}).expect(200)
    const { drafts } = await untilReview(agent, batchId)
    const res = await agent.post(`/api/scan/drafts/${drafts[0]._id}/approve`).send({}).expect(201)
    const cropPath = path.join(imageStoreRoot, res.body.data.note.images[0])
    const meta = await sharp(cropPath).metadata()
    // 50% of 400px plus 2% padding each side — a crop, not the page.
    expect(meta.width).toBe(216)
    expect(meta.height).toBe(216)
    expect(res.body.data.note.images[0]).toContain('-crop.jpg')
  })

  it('crops an EXIF-rotated phone photo in displayed coordinates', async () => {
    const agent = await authedAgent()
    const work = await createWork(agent, { name: 'Oriented Crops' })
    const created = await agent.post('/api/scan/').send({ work: work._id }).expect(201)
    const batchId = created.body.data._id
    extractionsByFile = {
      'oriented.jpg': {
        pageLabel: '8',
        segments: [
          passage('Portrait words.', { bbox: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } }),
        ],
      },
    }
    const sharp = (await import('sharp')).default
    const jpeg = await sharp({
      create: { width: 400, height: 200, channels: 3, background: '#888888' },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    await agent.put(`/api/scan/${batchId}/pages`).attach('image', jpeg, 'oriented.jpg').expect(201)
    await agent.post(`/api/scan/${batchId}/extract`).send({}).expect(200)
    const { drafts } = await untilReview(agent, batchId)
    const res = await agent.post(`/api/scan/drafts/${drafts[0]._id}/approve`).send({}).expect(201)
    const cropPath = path.join(imageStoreRoot, res.body.data.note.images[0])
    const meta = await sharp(cropPath).metadata()
    // Displayed size is 200x400. The middle half, plus 2% padding
    // on each side, is therefore portrait (108x216), not a
    // landscape slice through the stored pixel grid.
    expect(meta.width).toBe(108)
    expect(meta.height).toBe(216)
  })

  it('edits a draft page number and clears its guessed flag', async () => {
    const agent = await authedAgent()
    const { drafts } = await buildBatch(agent)
    const res = await agent
      .put(`/api/scan/drafts/${drafts[1]._id}`)
      .send({ pageLabel: '112–114', take: 'my margin' })
      .expect(200)
    expect(res.body.data).toMatchObject({ pageLabel: '112–114', take: 'my margin' })
    await agent
      .put(`/api/scan/drafts/${drafts[1]._id}`)
      .send({ work: 'should be rejected' })
      .expect(400)
  })
})
