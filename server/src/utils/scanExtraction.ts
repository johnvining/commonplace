// One vision call per photographed page, returning structure instead
// of plain OCR text: the printed page number, each marked passage,
// each handwritten marginalium, boxes, and flags for a bracket that
// runs off the top or bottom of the page. Stitching (scanStitch.ts)
// turns a batch of these into draft notes.
//
// The model is asked for boxes on a 0–1000 grid, the convention
// vision models follow most reliably; normalizeExtraction converts
// to 0–1 and tolerates either scale, missing boxes, and loose field
// names, because the raw JSON is kept for re-runs but only the
// normalized form is ever trusted.
import OpenAI from 'openai'
import config from '../config'
import { imageFileAsDataUri } from './imageSniff.js'
import type {
  BBox,
  ExtractedLine,
  ExtractedParagraph,
  PageSegment,
} from './scanStitch.js'

const openai = new OpenAI({
  apiKey: config.secrets.openaikey,
  timeout: 120_000,
  maxRetries: 3,
})

// Segmentation and faint pencil are where mini models fail; plain
// OCR elsewhere stays on gpt-4o-mini.
export const SCAN_MODEL = 'gpt-4o'

export const SCAN_EXTRACTION_PROMPT = [
  'You are reading a photograph of one page from a printed book that a reader has annotated in pencil.',
  'Reply with a single JSON object, no markdown, of this shape:',
  '{"pageLabel": string|null,',
  '"marks": [{"markType": "margin-bracket"|"margin-line"|"underline"|"highlight"|"other", "markSide": "left"|"right"|null, "markBbox": {"x": int, "y": int, "width": int, "height": int}|null}],',
  '"paragraphs": [{"index": int, "text": string, "textBbox": {"x": int, "y": int, "width": int, "height": int}, "lines": [{"text": string, "textBbox": {"x": int, "y": int, "width": int, "height": int}}], "startsMidParagraph": bool, "endsMidParagraph": bool}],',
  '"segments": [{"kind": "passage"|"marginalia", "text": string, "markIndex": int|null, "markType": "margin-bracket"|"margin-line"|"underline"|"highlight"|"other"|"none", "markSide": "left"|"right"|null, "wholeParagraph": bool, "paragraphIndexes": [int], "firstFlankedText": string|null, "lastFlankedText": string|null, "textBbox": {"x": int, "y": int, "width": int, "height": int}, "markBbox": {"x": int, "y": int, "width": int, "height": int}|null, "continuesFromPrev": bool, "continuesToNext": bool}]}',
  'pageLabel is the printed page number visible on the page (usually a corner), exactly as printed, or null if none is visible.',
  'All coordinates are on a 0-1000 grid over the WHOLE uncropped photograph, including anything visible around the page (x,y = top-left). First locate the page corners and the printed text block inside that photograph; coordinates are never relative to the page crop. A textBbox must tightly enclose the printed words selected for that segment and no others, from the leftmost word of its first line to the rightmost word of its last line; when a selection is only part of a paragraph, the box covers only that part, never the whole paragraph. A markBbox must enclose ONLY the pencil strokes. Never swap them: a skinny box around a margin line is a markBbox, not a textBbox.',
  'Before transcribing, inventory every non-word pencil selection stroke in "marks", in reading order. Sweep down the left edge of the text block, then down the right edge, then inside the text for underlines. Both edges matter on every page: the outer margin and the inner gutter beside the spine may be on either side depending on whether the page is left- or right-hand, and a stroke just inside the text block or in a column gutter counts too. The gutter may be narrow, curved, shadowed, partly out of the photo, or partly under a thumb — a faint vertical stroke there is still a mark. Look for vertical lines, square or L-shaped brackets, their short horizontal end ticks, underlines, and highlighting. A pencil stroke broken by less than one printed line is one mark; a clear blank line separates two marks. A page often carries marks on BOTH sides beside different passages, so never stop after the first one. Set markSide by the stroke\'s side of the text block in the photograph.',
  'Then divide the page into its printed paragraphs, in reading order, excluding running heads and the page number. Transcribe each paragraph exactly once in "paragraphs", joining lines broken by the page width and rejoining hyphenated words; startsMidParagraph / endsMidParagraph say whether that paragraph began before this page or finishes after it. Each paragraph\'s "lines" split that same transcription into the portion printed on each physical line, in order, each with a tight box around that line\'s words. Concatenating the line texts with spaces must reproduce "text" exactly: assign a word hyphenated over a line break wholly to the portion for the line where it starts, and do not repeat its tail in the next line\'s portion.',
  'READER CONVENTION — a pencil bracket or vertical line flanking text selects the printed lines it actually runs beside, and only those lines, even when that is just part of a paragraph. One continuous stroke crossing a paragraph break is ONE segment listing every paragraph index it runs beside; strokes on both sides flanking exactly the same lines are also one segment, not duplicates. Set markIndex to the mark in your inventory, markType to "margin-bracket" (or "margin-line"), and wholeParagraph to true ONLY when the stroke really does flank a whole paragraph on this page. Judge the top and bottom ends of the stroke against individual line heights, using horizontal bracket ticks as exact endpoints when present. If an endpoint falls between two lines, include a line only when the stroke reaches at least its mid-height. Set firstFlankedText to the first few printed words of the topmost flanked line and lastFlankedText to the last few printed words of the bottommost flanked line, copying them exactly from your paragraph transcription. The line containing firstFlankedText must vertically overlap the top end of that mark\'s markBbox, and the line containing lastFlankedText must vertically overlap its bottom end; if they do not, correct the anchors or the markBbox before answering. The segment "text" then runs from the start of the sentence containing that first flanked line to the end of the sentence containing that last flanked line — it may complete those sentences, but it never goes beyond them and never runs to the end of a paragraph just because the paragraph continues.',
  'Underlining or highlighting instead selects exactly the marked words (wholeParagraph false, flanked texts null). One segment per separately marked passage, in reading order. Only for a wholeParagraph segment may "text" be left empty, in which case the paragraph text is used.',
  'Marginalia: each handwritten note (often faint pencil in margins or between lines) is its own segment with kind "marginalia", its textBbox around the handwriting, markIndex null, and paragraphIndexes naming the printed paragraph it comments on. A marginalium with no bracket or underline of its own still marks the printed sentences at its own height: also emit a passage segment for the sentence or sentences on the lines beside the handwriting, with firstFlankedText / lastFlankedText taken from those lines, unless another passage segment already covers them. Judge its height by overlap between the handwriting textBbox and printed line boxes, not by which sentences introduce the paragraph\'s topic; a note beside a later sentence does not select the paragraph\'s opening sentences. A handwritten note must never leave the text it clearly comments on without a passage segment. Skip marks that are not words (lines, ticks, stars) as marginalia. Write [illegible] for a handwritten word you cannot read.',
  'Only when the page carries no marks and no marginalia at all, produce one wholeParagraph segment per paragraph, each with its paragraphIndexes set. On a marked page, never add segments for unmarked paragraphs.',
  'Continuation is about the reader\'s selection, not merely its paragraph: set continuesFromPrev only when the stroke or selected sentence reaches the first visible line and that sentence or paragraph began before this page, and continuesToNext only when the stroke or selected sentence reaches the last visible line and runs off the bottom. A stroke that starts or stops in the middle of the page does not continue just because its paragraph crosses a page turn somewhere else.',
  'Before answering, check the mark inventory against both sides of the text block once more, check that every inventoried mark has a segment, that each margin segment stops at the sentence where its stroke stops, and that every textBbox is the union of the selected printed lines and actually contains their first and last words. If you cannot locate the words on the page, set that box to null rather than guessing.',
].join(' ')

export interface NormalizedExtraction {
  pageLabel: string | null
  segments: PageSegment[]
  // The model's parsed JSON before normalization, when the live
  // extractor produced it. Persisting this (not the normalized
  // result) lets later normalization fixes rebuild drafts from a
  // stored extraction instead of paying for another vision call.
  raw?: unknown
}

const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim()) {
    const parsed = Number(v)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

export function normalizeBBox(raw: unknown): BBox | null {
  if (!raw || typeof raw !== 'object') return null
  const b = raw as Record<string, unknown>
  let x = num(b.x)
  let y = num(b.y)
  let width = num(b.width)
  let height = num(b.height)
  if (x == null || y == null || width == null || height == null) {
    // Corner form {x1,y1,x2,y2}
    const x1 = num(b.x1), y1 = num(b.y1), x2 = num(b.x2), y2 = num(b.y2)
    if (x1 == null || y1 == null || x2 == null || y2 == null) return null
    x = x1; y = y1; width = x2 - x1; height = y2 - y1
  }
  const scale = Math.max(x, y, x + width, y + height) > 1.5 ? 1000 : 1
  const box = {
    x: clamp01(x / scale),
    y: clamp01(y / scale),
    width: clamp01(width / scale),
    height: clamp01(height / scale),
  }
  if (box.width <= 0 || box.height <= 0) return null
  if (box.x + box.width > 1) box.width = 1 - box.x
  if (box.y + box.height > 1) box.height = 1 - box.y
  return box
}

const asLabel = (v: unknown): string | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  if (typeof v === 'string' && v.trim()) return v.trim()
  return null
}

const asText = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

const MARK_TYPES = new Set([
  'margin-bracket', 'margin-line', 'underline', 'highlight', 'other', 'none',
])

function asMarkType(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const normalized = v.trim().toLowerCase().replace(/[\s_]+/g, '-')
  if (normalized === 'bracket' || normalized === 'vertical-line') return 'margin-bracket'
  return MARK_TYPES.has(normalized) ? normalized : undefined
}

function asParagraphIndexes(v: unknown): number[] {
  const raw = Array.isArray(v) ? v : v == null ? [] : [v]
  const out: number[] = []
  for (const item of raw) {
    const n = typeof item === 'string' ? Number(item) : item
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && !out.includes(n)) {
      out.push(n)
    }
  }
  return out
}

function unionBBoxes(boxes: Array<BBox | null>): BBox | null {
  const present = boxes.filter((b): b is BBox => b !== null)
  if (!present.length) return null
  const x1 = Math.min(...present.map((b) => b.x))
  const y1 = Math.min(...present.map((b) => b.y))
  const x2 = Math.max(...present.map((b) => b.x + b.width))
  const y2 = Math.max(...present.map((b) => b.y + b.height))
  const round = (n: number) => Math.round(n * 1_000_000) / 1_000_000
  return { x: round(x1), y: round(y1), width: round(x2 - x1), height: round(y2 - y1) }
}

// A margin stroke selects the lines beside it, widened only to
// whole sentences. The model names the first and last flanked
// lines by quoting a few of their words; those anchors are located
// in the paragraph transcription here, so a model that lazily
// returns the whole paragraph as its segment text is still cut
// back to where the pencil actually stops.
const squash = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐‑–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()

// Locate an anchor phrase at or after `from`. Copying from the
// model's own transcription should match outright; when it does
// not (a rejoined hyphen, a word read differently in the two
// places), fall back to the words at the end that carries the
// position we need — the head of a first line, the tail of a last.
// A final one-word fallback must be unique in what follows.
function findAnchor(
  flat: string,
  anchor: string,
  from: number,
  keep: 'head' | 'tail'
): { start: number; end: number } | null {
  const haystack = flat.toLowerCase()
  const words = squash(anchor).replace(/-+$/, '').split(' ').filter(Boolean)
  for (let keepCount = words.length; keepCount >= 1; keepCount--) {
    const phrase = (keep === 'head'
      ? words.slice(0, keepCount)
      : words.slice(words.length - keepCount)
    ).join(' ')
    const needle = phrase.toLowerCase()
    const start = haystack.indexOf(needle, from)
    if (start < 0) continue
    if (keepCount === 1 && haystack.indexOf(needle, start + needle.length) >= 0) continue
    return { start, end: start + phrase.length }
  }
  return null
}

const TITLE_ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs',
])
const NUMBER_ABBREVIATIONS = new Set(['fig', 'no', 'vol', 'pp'])
const MONTH_ABBREVIATIONS = new Set([
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct',
  'nov', 'dec',
])

// Is the terminator at `i` a real sentence end? A period inside
// "i.e.", after a title or initial, or in a decimal is not; one
// followed by a capital (or the end of the text) is, closing
// quotes and brackets included in it.
function sentenceEndAfter(flat: string, i: number): number | null {
  if (!'.!?'.includes(flat[i])) return null
  let end = i + 1
  while (end < flat.length && `"'’”)]`.includes(flat[end])) end++
  if (end >= flat.length) return end
  if (flat[end] !== ' ') return null
  const next = flat.slice(end + 1).match(/\S/)?.[0] ?? ''
  if (flat[i] === '.') {
    const before = flat.slice(0, i).match(/([A-Za-z]+)$/)?.[1] ?? ''
    const lower = before.toLowerCase()
    if (/^[A-Z]$/.test(before) || TITLE_ABBREVIATIONS.has(lower)) return null
    if (
      (NUMBER_ABBREVIATIONS.has(lower) || MONTH_ABBREVIATIONS.has(lower)) &&
      /[0-9]/.test(next)
    ) {
      return null
    }
  }
  return /[A-Z0-9"“‘(]/.test(next) ? end : null
}

export interface FlankedSelection {
  text: string
  start: number
  end: number
  source: string
}

// Widen a character range to the boundaries of the sentences
// containing its two ends. Indexes are into `source`, the
// whitespace-squashed text the selection was cut from, so a
// caller can locate the selection inside its paragraphs.
function snapRangeToSentences(
  flat: string,
  rangeStart: number,
  rangeEnd: number
): FlankedSelection | null {
  if (!flat || rangeStart < 0 || rangeEnd <= rangeStart || rangeStart >= flat.length) {
    return null
  }
  let start = 0
  for (let i = rangeStart - 1; i >= 0; i--) {
    const end = sentenceEndAfter(flat, i)
    if (end != null && end <= rangeStart) {
      start = end
      while (start < rangeStart && flat[start] === ' ') start++
      break
    }
  }
  let end = flat.length
  for (let i = Math.max(rangeStart, rangeEnd - 1); i < flat.length; i++) {
    const sentenceEnd = sentenceEndAfter(flat, i)
    if (sentenceEnd != null) {
      end = sentenceEnd
      break
    }
  }
  const text = flat.slice(start, end).trim()
  return text ? { text, start, end, source: flat } : null
}

// Locate a segment's own text inside its referenced paragraphs.
// This gives even an anchorless segment a character range, so its
// box can be derived or checked instead of trusting a rectangle
// that may sit in the blank margin below the text.
function locatedTextSelection(paragraphText: string, text: string): FlankedSelection | null {
  const flat = squash(paragraphText)
  const needle = squash(text)
  if (!flat || !needle) return null
  const start = flat.toLowerCase().indexOf(needle.toLowerCase())
  if (start < 0) return null
  const end = start + needle.length
  return { text: flat.slice(start, end), start, end, source: flat }
}

const rangeOverlapRatio = (a: FlankedSelection, b: FlankedSelection): number => {
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start)
  if (overlap <= 0) return 0
  return overlap / Math.max(1, Math.min(a.end - a.start, b.end - b.start))
}

// The text between the two flanked lines, snapped outward to
// sentence boundaries as above.
export function selectionFromFlankedAnchors(
  paragraphText: string,
  firstFlankedText: string,
  lastFlankedText: string
): FlankedSelection | null {
  const flat = squash(paragraphText)
  if (!flat || !firstFlankedText.trim() || !lastFlankedText.trim()) return null
  const first = findAnchor(flat, firstFlankedText, 0, 'head')
  if (!first) return null
  const last = findAnchor(flat, lastFlankedText, first.start, 'tail')
  if (!last || last.end <= first.start) return null
  return snapRangeToSentences(flat, first.start, last.end)
}

// Estimate where a selection sits inside one paragraph's box when
// the model gave no usable box of its own: printed lines are
// near-uniform, so character fraction is a fair proxy for height.
function sliceBBoxByCharRange(
  box: BBox,
  start: number,
  end: number,
  sourceLength: number
): BBox {
  const frac = (n: number) => Math.min(1, Math.max(0, n / Math.max(1, sourceLength)))
  const top = box.y + box.height * frac(start)
  const bottom = box.y + box.height * frac(end)
  const round = (n: number) => Math.round(n * 1_000_000) / 1_000_000
  return {
    x: box.x,
    y: round(top),
    width: box.width,
    height: round(Math.max(0.005, bottom - top)),
  }
}

const boxArea = (b: BBox) => Math.max(0, b.width) * Math.max(0, b.height)

function intersectionArea(a: BBox, b: BBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

const verticalOverlap = (a: BBox, b: BBox) =>
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

interface MappedLine {
  text: string
  bbox: BBox
  start: number
  end: number
  paragraph: ExtractedParagraph
}

// Locate each physical line's portion inside its paragraph, in
// order. The prompt makes the portions concatenate back into the
// paragraph text, so a sequential search either maps a line
// exactly or drops it — unmapped lines never drive a box.
function mappedLines(paragraphs: readonly ExtractedParagraph[]): MappedLine[] {
  const lines: MappedLine[] = []
  let offset = 0
  paragraphs.forEach((paragraph, paragraphPosition) => {
    const flat = squash(paragraph.text)
    const haystack = flat.toLowerCase()
    let cursor = 0
    for (const line of paragraph.lines ?? []) {
      if (!line.bbox || line.bbox.width <= 0.02 || line.bbox.height <= 0.002) continue
      const needle = squash(line.text)
      if (!needle) continue
      const start = haystack.indexOf(needle.toLowerCase(), cursor)
      if (start < 0) continue
      const end = start + needle.length
      lines.push({
        text: needle,
        bbox: line.bbox,
        start: offset + start,
        end: offset + end,
        paragraph,
      })
      cursor = end
    }
    offset += flat.length + (paragraphPosition < paragraphs.length - 1 ? 1 : 0)
  })
  return lines
}

// The union of the physical lines a selection touches: the box
// the review overlay and the approved crop should use when the
// model's line geometry is available.
function selectionLineBBox(
  paragraphs: readonly ExtractedParagraph[],
  selection: FlankedSelection
): BBox | null {
  const overlapping = mappedLines(paragraphs).filter(
    (line) => line.end > selection.start && line.start < selection.end
  )
  if (!overlapping.length) return null
  // A few mapped lines from the middle must not outrank a good
  // segment box just because the rest failed to map (a hyphen
  // rejoined differently, a word read two ways). The line box
  // has to account for most of the selection before it wins.
  const covered = overlapping.reduce(
    (sum, line) =>
      sum + Math.min(line.end, selection.end) - Math.max(line.start, selection.start),
    0
  )
  if (covered / Math.max(1, selection.end - selection.start) < 0.8) return null
  return unionBBoxes(overlapping.map((line) => line.bbox))
}

// Character-fraction estimate across one or several paragraphs,
// for extractions without usable line geometry.
function estimatedSelectionBBox(
  paragraphs: readonly ExtractedParagraph[],
  selection: FlankedSelection
): BBox | null {
  const boxes: Array<BBox | null> = []
  let offset = 0
  paragraphs.forEach((paragraph, paragraphPosition) => {
    const length = squash(paragraph.text).length
    const localStart = Math.max(0, selection.start - offset)
    const localEnd = Math.min(length, selection.end - offset)
    if (paragraph.bbox && localEnd > localStart) {
      boxes.push(sliceBBoxByCharRange(paragraph.bbox, localStart, localEnd, length))
    }
    offset += length + (paragraphPosition < paragraphs.length - 1 ? 1 : 0)
  })
  return unionBBoxes(boxes)
}

interface VerticalSelection {
  selection: FlankedSelection
  referenced: ExtractedParagraph[]
  bbox: BBox | null
  firstFlankedText?: string
  lastFlankedText?: string
}

// The sentence-bounded selection on the printed lines at a given
// height — the lines beside a pencil stroke, or beside a piece
// of handwriting — derived from line geometry when present and
// from paragraph-height fractions otherwise.
function selectionForVerticalSpan(
  paragraphs: readonly ExtractedParagraph[],
  span: BBox
): VerticalSelection | null {
  const flat = squash(paragraphs.map((p) => p.text).join('\n\n'))
  if (!flat) return null
  const lines = mappedLines(paragraphs)
  // The reader's endpoint rule: a stroke counts a line only
  // when it reaches at least that line's mid-height.
  const flankedLines = lines.filter(
    (line) => verticalOverlap(line.bbox, span) >= line.bbox.height * 0.5
  )

  let rangeStart: number | null = null
  let rangeEnd: number | null = null
  if (flankedLines.length) {
    rangeStart = flankedLines[0].start
    rangeEnd = flankedLines[flankedLines.length - 1].end
  } else {
    let offset = 0
    paragraphs.forEach((paragraph, paragraphPosition) => {
      const length = squash(paragraph.text).length
      if (paragraph.bbox && verticalOverlap(paragraph.bbox, span) > 0) {
        const top = Math.min(1, Math.max(0, (span.y - paragraph.bbox.y) / paragraph.bbox.height))
        const bottom = Math.min(
          1,
          Math.max(0, (span.y + span.height - paragraph.bbox.y) / paragraph.bbox.height)
        )
        rangeStart ??= offset + Math.floor(length * top)
        rangeEnd = offset + Math.ceil(length * bottom)
      }
      offset += length + (paragraphPosition < paragraphs.length - 1 ? 1 : 0)
    })
  }
  if (rangeStart == null || rangeEnd == null || rangeEnd <= rangeStart) return null

  const selection = snapRangeToSentences(flat, rangeStart, rangeEnd)
  if (!selection) return null
  const referenced: ExtractedParagraph[] = []
  let offset = 0
  paragraphs.forEach((paragraph, paragraphPosition) => {
    const length = squash(paragraph.text).length
    if (offset + length > selection.start && offset < selection.end) {
      referenced.push(paragraph)
    }
    offset += length + (paragraphPosition < paragraphs.length - 1 ? 1 : 0)
  })
  const wordsOf = (line: MappedLine, fromTail: boolean) => {
    const words = line.text.split(' ').filter(Boolean)
    return (fromTail ? words.slice(-5) : words.slice(0, 5)).join(' ') || undefined
  }
  return {
    selection,
    referenced,
    bbox: selectionLineBBox(paragraphs, selection) ?? estimatedSelectionBBox(paragraphs, selection),
    firstFlankedText: flankedLines.length ? wordsOf(flankedLines[0], false) : undefined,
    lastFlankedText: flankedLines.length
      ? wordsOf(flankedLines[flankedLines.length - 1], true)
      : undefined,
  }
}

function asLines(raw: unknown): ExtractedLine[] {
  if (!Array.isArray(raw)) return []
  const lines: ExtractedLine[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const line = item as Record<string, unknown>
    const text = asText(line.text)
    if (!text) continue
    lines.push({ text, bbox: normalizeBBox(line.textBbox ?? line.bbox ?? line.box) })
  }
  return lines
}

function asParagraphs(raw: unknown): ExtractedParagraph[] {
  if (!Array.isArray(raw)) return []
  const paragraphs: ExtractedParagraph[] = []
  raw.forEach((item, position) => {
    if (!item || typeof item !== 'object') return
    const p = item as Record<string, unknown>
    const lines = asLines(p.lines)
    const text = asText(p.text) || lines.map((line) => line.text).join(' ')
    if (!text) return
    const index = num(p.index)
    paragraphs.push({
      index: index != null && Number.isInteger(index) && index >= 0 ? index : position,
      text,
      bbox: normalizeBBox(p.textBbox ?? p.bbox ?? p.box),
      lines,
      startsMidParagraph: Boolean(p.startsMidParagraph ?? p.starts_mid_paragraph),
      endsMidParagraph: Boolean(p.endsMidParagraph ?? p.ends_mid_paragraph),
    })
  })
  return paragraphs
}

interface ExtractedMark {
  markType?: string
  markSide?: string
  markBbox: BBox | null
}

// The model's stroke inventory, reported before transcription.
// A margin mark listed here but given no segment can still be
// turned into a selection from its height beside the lines.
function asMarks(raw: unknown): ExtractedMark[] {
  if (!Array.isArray(raw)) return []
  const marks: ExtractedMark[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const m = item as Record<string, unknown>
    marks.push({
      markType: asMarkType(m.markType ?? m.mark_type ?? m.type),
      markSide: m.markSide === 'left' || m.markSide === 'right' ? m.markSide : undefined,
      markBbox: normalizeBBox(m.markBbox ?? m.markBox ?? m.bbox ?? m.box),
    })
  }
  return marks
}

const asMarkIndex = (v: unknown): number | undefined => {
  const n = num(v)
  return n != null && Number.isInteger(n) && n >= 0 ? n : undefined
}

const asBool = (v: unknown): boolean | undefined =>
  typeof v === 'boolean' ? v : undefined

const verticalGap = (a: BBox, b: BBox) =>
  Math.max(0, Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height)))

const overlapOfSmaller = (a: BBox, b: BBox) => {
  const smaller = Math.min(boxArea(a), boxArea(b))
  return smaller > 0 ? intersectionArea(a, b) / smaller : 0
}

// The same lines flanked from both gutters, or one selection
// reported twice, must not become two drafts. Only an exact
// text match at the same place merges; a repeated sentence
// marked in two places keeps both.
function dedupePassageSegments(segments: PageSegment[]): PageSegment[] {
  const kept: PageSegment[] = []
  for (const seg of segments) {
    const duplicate =
      seg.kind === 'passage'
        ? kept.find(
            (other) =>
              other.kind === 'passage' &&
              squash(other.text) === squash(seg.text) &&
              (other.bbox && seg.bbox
                ? overlapOfSmaller(other.bbox, seg.bbox) >= 0.5
                : (other.paragraphIndexes ?? []).some((i) =>
                    (seg.paragraphIndexes ?? []).includes(i)
                  ))
          )
        : undefined
    if (!duplicate) {
      kept.push(seg)
      continue
    }
    duplicate.bbox ??= seg.bbox
    duplicate.markBbox ??= seg.markBbox
    duplicate.markIndex ??= seg.markIndex
    duplicate.paragraphIndexes = [
      ...new Set([...(duplicate.paragraphIndexes ?? []), ...(seg.paragraphIndexes ?? [])]),
    ]
  }
  return kept
}

// Build a passage segment from a height-derived selection (an
// inventoried stroke the model gave no segment, or the lines
// beside a lone marginalium).
function segmentFromVerticalSelection(
  candidateParagraphs: readonly ExtractedParagraph[],
  found: VerticalSelection,
  mark: Partial<PageSegment>
): PageSegment {
  const referenced = found.referenced
  const offsets = new Map<ExtractedParagraph, number>()
  let offset = 0
  candidateParagraphs.forEach((paragraph, position) => {
    offsets.set(paragraph, offset)
    offset += squash(paragraph.text).length + (position < candidateParagraphs.length - 1 ? 1 : 0)
  })
  const first = referenced[0]
  const last = referenced[referenced.length - 1]
  const firstStart = first ? offsets.get(first) ?? 0 : 0
  const lastEnd = last ? (offsets.get(last) ?? 0) + squash(last.text).length : 0
  const wholeParagraph =
    referenced.length > 0 &&
    found.selection.start === firstStart &&
    found.selection.end === lastEnd
  return {
    kind: 'passage',
    text: wholeParagraph
      ? referenced.map((p) => p.text).join('\n\n')
      : found.selection.text,
    bbox: wholeParagraph
      ? unionBBoxes(referenced.map((p) => p.bbox)) ?? found.bbox
      : found.bbox,
    markBbox: mark.markBbox ?? null,
    markType: mark.markType,
    markSide: mark.markSide,
    markIndex: mark.markIndex,
    wholeParagraph,
    paragraphIndexes: referenced.map((p) => p.index),
    firstFlankedText: found.firstFlankedText,
    lastFlankedText: found.lastFlankedText,
    continuesFromPrev:
      found.selection.start === firstStart && Boolean(first?.startsMidParagraph),
    continuesToNext:
      found.selection.end === lastEnd && Boolean(last?.endsMidParagraph),
  }
}

export function normalizeExtraction(raw: unknown): NormalizedExtraction {
  const empty: NormalizedExtraction = { pageLabel: null, segments: [] }
  if (!raw || typeof raw !== 'object') return empty
  const r = raw as Record<string, unknown>
  const paragraphs = asParagraphs(r.paragraphs)
  const paragraphByIndex = new Map(paragraphs.map((p) => [p.index, p]))
  const marks = asMarks(r.marks)
  const list = Array.isArray(r.segments) ? r.segments : []
  let segments: PageSegment[] = []

  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    const kind = s.kind === 'marginalia' || s.type === 'marginalia' ? 'marginalia' : 'passage'
    const markIndex = asMarkIndex(s.markIndex ?? s.mark_index)
    const inventoriedMark = markIndex != null ? marks[markIndex] : undefined
    const markType =
      asMarkType(s.markType ?? s.mark_type ?? s.selectionType ?? s.selection) ??
      inventoriedMark?.markType
    const markSide =
      s.markSide === 'left' || s.markSide === 'right'
        ? s.markSide
        : inventoriedMark?.markSide
    // A margin stroke no longer implies the whole paragraph: it
    // selects the lines beside it, so only an explicit claim (or
    // the unmarked-page fallback's selectionScope) counts as whole.
    let wholeParagraph =
      typeof s.wholeParagraph === 'boolean'
        ? s.wholeParagraph
        : s.selectionScope === 'whole-paragraph' || s.selection_scope === 'whole-paragraph'
    const paragraphIndexes = asParagraphIndexes(
      s.paragraphIndexes ?? s.paragraph_indices ?? s.paragraphIndex ?? s.paragraph_index
    )
    const referenced = paragraphIndexes
      .map((i) => paragraphByIndex.get(i))
      .filter((p): p is ExtractedParagraph => p !== undefined)
    const paragraphText = referenced.map((p) => p.text).join('\n\n')
    let firstFlankedText = asText(s.firstFlankedText ?? s.first_flanked_text) || undefined
    let lastFlankedText = asText(s.lastFlankedText ?? s.last_flanked_text) || undefined

    const modelText = asText(s.text)
    let text = modelText
    let namedTextBox = normalizeBBox(s.textBbox ?? s.textBox ?? s.printedTextBbox)
    let markBbox =
      normalizeBBox(s.markBbox ?? s.markBox) ?? inventoriedMark?.markBbox ?? null
    // A sliver of a box for a long passage is a pencil mark, not
    // the words — whichever field the model put it in, never let
    // it become the crop/overlay box.
    let legacyBox = normalizeBBox(s.bbox ?? s.box)
    if (namedTextBox && namedTextBox.width <= 0.04 && (modelText || paragraphText).length > 40) {
      markBbox = markBbox ?? namedTextBox
      namedTextBox = null
    }
    if (!markBbox && !namedTextBox && legacyBox && legacyBox.width <= 0.04 && (modelText || paragraphText).length > 40) {
      markBbox = legacyBox
      legacyBox = null
    }

    // Anchors outrank both the model's segment text and a stray
    // wholeParagraph claim: the selection is the sentences the
    // stroke flanks, so an over-long quote is cut back to them.
    // The stroke's own height outranks the anchors when they name
    // different lines — the p. xv failure was a quote from the
    // sentences above the stroke the model itself had inventoried
    // beside a later sentence.
    const anchorFlanked =
      kind === 'passage' && referenced.length && firstFlankedText && lastFlankedText
        ? selectionFromFlankedAnchors(paragraphText, firstFlankedText, lastFlankedText)
        : null
    let flanked = anchorFlanked
    if (
      kind === 'passage' &&
      referenced.length &&
      markBbox &&
      (markType === 'margin-bracket' || markType === 'margin-line')
    ) {
      const vertical = selectionForVerticalSpan(referenced, markBbox)
      if (vertical) {
        const lineBased = Boolean(vertical.firstFlankedText && vertical.lastFlankedText)
        const located = anchorFlanked ?? locatedTextSelection(paragraphText, modelText)
        const overlap = located ? rangeOverlapRatio(located, vertical.selection) : 0
        if (
          !anchorFlanked ||
          (lineBased && squash(vertical.selection.text) !== squash(anchorFlanked.text)) ||
          overlap < 0.5
        ) {
          flanked = vertical.selection
          firstFlankedText = vertical.firstFlankedText ?? firstFlankedText
          lastFlankedText = vertical.lastFlankedText ?? lastFlankedText
        }
      }
    }
    if (flanked) {
      text = flanked.text
      wholeParagraph = squash(text) === squash(paragraphText)
    } else if (referenced.length && (wholeParagraph || !text)) {
      text = paragraphText
    }
    if (!text) continue

    // Paragraph geometry replaces a segment box only when the
    // paragraph text itself is the selection. A partial selection
    // is boxed from the physical lines it touches when the model
    // mapped them; an underline inside a paragraph and
    // handwriting tied to one keep their own boxes.
    const referencedBox = unionBBoxes(referenced.map((p) => p.bbox))
    const paragraphBox =
      kind === 'passage' && referenced.length && squash(text) === squash(paragraphText)
        ? referencedBox
        : null
    // A passage box that barely touches the paragraphs it claims
    // to quote is not a quote box at all (it is usually a margin
    // or the table beside the page); a derived box beats it.
    if (
      kind === 'passage' &&
      namedTextBox &&
      referencedBox &&
      boxArea(namedTextBox) > 0 &&
      intersectionArea(namedTextBox, referencedBox) / boxArea(namedTextBox) < 0.2
    ) {
      namedTextBox = null
    }
    const locatedSelection =
      flanked ??
      (kind === 'passage' && referenced.length
        ? locatedTextSelection(paragraphText, text)
        : null)
    const lineBox =
      locatedSelection &&
      !paragraphBox &&
      (flanked || markType === 'margin-bracket' || markType === 'margin-line')
        ? selectionLineBBox(referenced, locatedSelection)
        : null
    const estimatedBox =
      locatedSelection && !paragraphBox
        ? estimatedSelectionBBox(referenced, locatedSelection)
        : null
    // A named box far taller than the anchor-bounded selection
    // is the whole-paragraph mistake in box form; keep its
    // horizontal placement but take the selection's height.
    const refinedNamedBox =
      namedTextBox && estimatedBox && !lineBox
        ? namedTextBox.height > estimatedBox.height * 1.5 + 0.03 ||
          verticalOverlap(namedTextBox, estimatedBox) === 0
          ? { ...estimatedBox, x: namedTextBox.x, width: namedTextBox.width }
          : namedTextBox
        : namedTextBox
    const bbox =
      paragraphBox ??
      lineBox ??
      refinedNamedBox ??
      (markType === 'underline' || markType === 'highlight'
        ? legacyBox
        : estimatedBox ?? legacyBox)

    // Continuation follows the selection's own position: a
    // selection located inside its paragraphs neither arrives
    // from the last page nor leaves for the next, whatever the
    // paragraphs themselves do across the turn.
    const sourceFlat = squash(paragraphText)
    const textFlat = squash(text)
    const locatedStart =
      locatedSelection?.start ??
      (sourceFlat && textFlat ? sourceFlat.toLowerCase().indexOf(textFlat.toLowerCase()) : -1)
    const locatedEnd =
      locatedSelection?.end ?? (locatedStart >= 0 ? locatedStart + textFlat.length : -1)
    const locationKnown = kind === 'passage' && referenced.length > 0 && locatedStart >= 0
    const continuesFromPrev = locationKnown
      ? locatedStart === 0 && Boolean(referenced[0]?.startsMidParagraph)
      : Boolean(
          asBool(s.continuesFromPrev ?? s.continues_from_prev) ??
            referenced[0]?.startsMidParagraph
        )
    const continuesToNext = locationKnown
      ? locatedEnd === sourceFlat.length &&
        Boolean(referenced[referenced.length - 1]?.endsMidParagraph)
      : Boolean(
          asBool(s.continuesToNext ?? s.continues_to_next) ??
            referenced[referenced.length - 1]?.endsMidParagraph
        )

    segments.push({
      kind,
      text,
      bbox,
      markBbox,
      markType,
      markSide,
      markIndex,
      wholeParagraph,
      paragraphIndexes,
      firstFlankedText,
      lastFlankedText,
      continuesFromPrev,
      continuesToNext,
    })
  }

  segments = dedupePassageSegments(segments)

  // An inventoried margin stroke with no segment of its own —
  // the second gutter mark a model lists and then forgets — is
  // recovered from the printed lines at the stroke's height.
  const paragraphsInOrder = [...paragraphs].sort((a, b) => a.index - b.index)
  marks.forEach((mark, markIndex) => {
    if (mark.markType !== 'margin-bracket' && mark.markType !== 'margin-line') return
    if (!mark.markBbox) return
    const represented = segments.some(
      (seg) =>
        seg.kind === 'passage' &&
        (seg.markIndex === markIndex ||
          (seg.markBbox != null && overlapOfSmaller(seg.markBbox, mark.markBbox!) >= 0.35))
    )
    if (represented) return
    const found = selectionForVerticalSpan(paragraphsInOrder, mark.markBbox)
    if (!found || !found.referenced.length) return
    const synthesized = segmentFromVerticalSelection(paragraphsInOrder, found, {
      markBbox: mark.markBbox,
      markType: mark.markType,
      markSide: mark.markSide,
      markIndex,
    })
    const firstIndex = synthesized.paragraphIndexes?.[0] ?? Number.POSITIVE_INFINITY
    let insertAt = segments.length
    for (let i = 0; i < segments.length; i++) {
      const other = segments[i]
      if (other.kind !== 'passage') continue
      const otherFirst = other.paragraphIndexes?.[0]
      if (
        (otherFirst != null && otherFirst > firstIndex) ||
        (otherFirst === firstIndex &&
          other.bbox &&
          synthesized.bbox &&
          other.bbox.y > synthesized.bbox.y)
      ) {
        insertAt = i
        break
      }
    }
    segments.splice(insertAt, 0, synthesized)
  })
  segments = dedupePassageSegments(segments)

  // A marginalium tied to a paragraph ("Facts first" beside an
  // unbracketed paragraph) must not reach review as a take with
  // no quote. The sentences at the handwriting's height become
  // the passage when they can be located; an unlocatable note
  // falls back to its whole paragraph so review trims real text
  // instead of starting from an empty box.
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (seg.kind !== 'marginalia') continue
    const tiedParagraphs = (seg.paragraphIndexes ?? [])
      .map((idx) => paragraphByIndex.get(idx))
      .filter((p): p is ExtractedParagraph => p !== undefined)
    if (!tiedParagraphs.length) continue
    const tiedIndexes = new Set(tiedParagraphs.map((p) => p.index))
    const sameParagraphPassages = segments.filter(
      (other) =>
        other.kind === 'passage' &&
        (other.paragraphIndexes ?? []).some((idx) => tiedIndexes.has(idx))
    )
    const found = seg.bbox ? selectionForVerticalSpan(tiedParagraphs, seg.bbox) : null
    if (found && found.referenced.length) {
      // Coverage is textual, not just a nearby rectangle: the
      // wrong passage on p. xv had its box in the blank margin
      // below the handwriting while quoting the sentences above
      // it, and the box alone must not claim the note.
      const overlapWithFound = (other: PageSegment): number => {
        const located = locatedTextSelection(found.selection.source, other.text)
        if (located) return rangeOverlapRatio(located, found.selection)
        return squash(other.text).includes(squash(found.selection.text)) ? 1 : 0
      }
      const synthesized = segmentFromVerticalSelection(tiedParagraphs, found, {
        markBbox: null,
        markType: 'none',
      })
      const replaceable =
        sameParagraphPassages.length === 1 &&
        sameParagraphPassages[0].markIndex == null &&
        !sameParagraphPassages[0].markBbox &&
        (sameParagraphPassages[0].markType === 'none' ||
          sameParagraphPassages[0].markType === undefined)
          ? sameParagraphPassages[0]
          : null
      if (replaceable && squash(replaceable.text) !== squash(synthesized.text)) {
        segments[segments.indexOf(replaceable)] = synthesized
        continue
      }
      if (sameParagraphPassages.some((other) => overlapWithFound(other) >= 0.5)) continue
      segments.splice(i, 0, synthesized)
      i++
      continue
    }

    const coveredAtHeight = sameParagraphPassages.some(
      (other) => !seg.bbox || !other.bbox || verticalGap(other.bbox, seg.bbox) <= 0.04
    )
    if (coveredAtHeight) continue

    const covered = new Set(
      segments
        .filter((other) => other.kind === 'passage')
        .flatMap((other) => other.paragraphIndexes ?? [])
    )
    const missingParagraphs = tiedParagraphs.filter((p) => !covered.has(p.index))
    if (!missingParagraphs.length) continue
    segments.splice(i, 0, {
      kind: 'passage',
      text: missingParagraphs.map((p) => p.text).join('\n\n'),
      bbox: unionBBoxes(missingParagraphs.map((p) => p.bbox)),
      markBbox: null,
      markType: 'none',
      wholeParagraph: true,
      paragraphIndexes: missingParagraphs.map((p) => p.index),
      continuesFromPrev: Boolean(missingParagraphs[0]?.startsMidParagraph),
      continuesToNext: Boolean(
        missingParagraphs[missingParagraphs.length - 1]?.endsMidParagraph
      ),
    })
    i++
  }

  return {
    pageLabel: asLabel(r.pageLabel ?? r.pageNumber ?? r.page),
    segments,
  }
}

export type PageExtractor = (imagePath: string) => Promise<NormalizedExtraction>

export const extractPageWithVision: PageExtractor = async (imagePath) => {
  // Sniffed: non-image bytes fail the page locally (#405) instead of
  // surfacing as a provider 400.
  const imageDataUri = await imageFileAsDataUri(imagePath)
  const completion = await openai.chat.completions.create({
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: SCAN_EXTRACTION_PROMPT },
          {
            type: 'image_url',
            // Faint gutter pencil and one-line endpoint judgment
            // are exactly what low/auto detail discards.
            image_url: { url: imageDataUri, detail: 'high' },
          },
        ],
      },
    ],
    model: SCAN_MODEL,
    response_format: { type: 'json_object' },
    temperature: 0,
    max_tokens: 16000,
  })
  const content = completion.choices[0]?.message.content ?? ''
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error('Scan extraction did not return valid JSON')
  }
  return { ...normalizeExtraction(parsed), raw: parsed }
}
