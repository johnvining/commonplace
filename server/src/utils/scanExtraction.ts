// Two vision calls per photographed page, with separate jobs.
// The annotation pass inventories each complete pencil object —
// a bracket as one object, not as line-sized fragments — and the
// OCR pass transcribes printed paragraphs and physical lines.
// Deterministic code maps each annotation to those lines, snaps
// only to sentence boundaries, and produces PageSegments for
// stitching. Neither model call decides the final quote.
//
// The model is asked for boxes on a 0–1000 grid, the convention
// vision models follow most reliably; normalization converts to
// 0–1 and tolerates either scale, missing boxes, and loose field
// names, because the raw JSON is kept for re-runs but only the
// normalized form is ever trusted. The pre-redesign one-call raw
// shape remains readable below for stored batches.
import OpenAI from 'openai'
import config from '../config'
import { imageFileAsDataUri } from './imageSniff.js'
import type {
  AnnotationKind,
  BBox,
  ExtractedAnnotation,
  ExtractedLine,
  ExtractedParagraph,
  PageSegment,
} from './scanStitch.js'

const openai = new OpenAI({
  apiKey: config.secrets.openaikey,
  timeout: 240_000,
  maxRetries: 3,
})

// Sol matched Astra's final passages on the Marshall benchmark
// at much lower cost, so it runs every scan pass. Keep the
// frontier model named for callers that distinguished it.
export const SCAN_MODEL = 'gpt-6.2-sol'
export const SCAN_FRONTIER_MODEL = 'gpt-6.2-astra'
export const SCAN_REASONING_EFFORT = 'medium' as const
// High detail passed the hard-page gate at about a tenth of the
// original-detail input tokens, so live full-page calls use it.
// Faint gutter pencil remains the known untested risk.
export const SCAN_IMAGE_DETAIL = 'high' as const

export function scanVerificationPrompt(
  paragraphs: readonly ExtractedParagraph[],
  candidates: readonly PageSegment[]
): string {
  const ocr = paragraphs
    .map((p) => `[Paragraph ${p.index}] ${p.text}`)
    .join('\n\n')
  const candidateList = candidates
    .map((s, i) => `[Candidate ${i}] ${s.kind}: ${s.text.slice(0, 200)}`)
    .join('\n')
  return [
    'You are verifying notes from a photograph of one printed book page annotated in pencil. Correct text and marginalia pairing matter more than boxes.',
    'Inspect the image itself. Find each passage the reader actually marked with a bracket, vertical line, underline, or highlight in either margin. A line or bracket selects the printed lines it runs beside, widened only to the sentences touched by its first and last lines. A sentence may begin halfway through a printed line: choose the sentence the stroke and any handwriting actually point to. Handwritten marginalia are the take for the marked passage at the same height; handwriting with no separate stroke selects the sentence or sentences at its own height.',
    'Ignore dog-ears, folded corners, page edges, spine shadows, fingers, and text from the facing page. Do not create notes for unmarked paragraphs. Do not merge separate marks or separate marginal notes.',
    'Every quote must be copied exactly from the OCR TEXT below, character for character apart from whitespace. Never complete a sentence from memory, another edition, or general knowledge. If a marked sentence runs off this page, end the quote at the last word present in the OCR TEXT.',
    'The CANDIDATES below came from a geometry pipeline and may be wrong, missing, or spurious. Use them only as hints; the photograph and OCR TEXT decide.',
    'Reply with one JSON object only: {"notes":[{"quote":string,"take":string,"firstWords":string,"lastWords":string,"bbox":{"x":int,"y":int,"width":int,"height":int},"confidence":"high"|"medium"|"low"}]}. Coordinates use a 0-1000 grid over the whole photograph and are approximate.',
    '',
    'OCR TEXT:',
    ocr,
    '',
    'CANDIDATES:',
    candidateList || '(none)',
  ].join('\n')
}

export const SCAN_ANNOTATION_PROMPT = [
  'You are inspecting a photograph of one printed book page only for pencil annotation. Do not transcribe the printed book text and do not decide passages or notes.',
  'Reply with a single JSON object, no markdown, of this shape:',
  '{"annotations": [{"kind": "margin-bracket"|"margin-line"|"underline"|"highlight"|"handwriting"|"other", "side": "left"|"right"|"inside"|null, "bbox": {"x": int, "y": int, "width": int, "height": int}, "endpointTop": int, "endpointBottom": int, "text": string|null, "selectedText": string|null}]}',
  'Coordinates are on a 0-1000 grid over the WHOLE uncropped photograph (x,y = top-left). First locate the page and its printed text block, then sweep the whole left edge, the whole right edge, and the text interior. Both edges matter: the outer margin and the inner gutter beside the spine may be on either side depending on whether the page is left- or right-hand, and a stroke just inside the text block or in a column gutter counts too.',
  'Inventory every pencil annotation as one whole object. A bracket is one object from its top tick to its bottom tick; a vertical line is one object from its first visible stroke to its last; a handwritten note is one object even when its words are stacked or written at an angle. Do not split a bracket or line into per-line fragments. A pencil stroke broken by less than one printed line is still one object; a clear blank line separates two objects. Report strokes on both sides even if they appear to flank the same text.',
  'For a margin-bracket or margin-line, bbox encloses only the complete pencil object, side says which side of the text block it is on, endpointTop is the y of its actual top end or top tick, and endpointBottom is the y of its actual bottom end or bottom tick. Judge endpoints against printed line heights, not paragraph boundaries. For underline or highlight, bbox encloses the marked printed words and the pencil, and selectedText is exactly those marked words. For handwriting, bbox encloses all its words and text is your transcription, with [illegible] for a word you cannot read.',
  'Do not inventory dog-ears, folded corners, page edges, the spine, shadows, fingers, printed rules, printed marginal numbers, or text from the facing page. A fold line is not a pencil bracket. If part of a pencil object is hidden by curvature or a thumb, report the visible whole object and endpoints you can actually see rather than inventing hidden parts. Before answering, sweep both margins again from top to bottom so a faint object in either gutter is not missed.',
].join(' ')

export const SCAN_OCR_PROMPT = [
  'You are transcribing one photographed printed book page. Ignore all pencil annotation and handwriting. Do not decide what the reader selected and do not report passages.',
  'Reply with a single JSON object, no markdown, of this shape:',
  '{"pageLabel": string|null, "paragraphs": [{"index": int, "text": string, "textBbox": {"x": int, "y": int, "width": int, "height": int}, "lines": [{"text": string, "textBbox": {"x": int, "y": int, "width": int, "height": int}}], "startsMidParagraph": bool, "endsMidParagraph": bool}]}',
  'pageLabel is the printed page number visible on the page, exactly as printed, or null if none is visible. Coordinates are on a 0-1000 grid over the WHOLE uncropped photograph (x,y = top-left), never relative to a page crop.',
  'Divide the page into printed paragraphs in reading order, excluding running heads and the page number. Transcribe each paragraph exactly once, joining lines broken by page width and rejoining hyphenated words. startsMidParagraph and endsMidParagraph say only whether that paragraph began before this page or finishes after it.',
  'Each paragraph\'s "lines" split that same transcription into the portion printed on each physical line, in order, each with a tight box around that line\'s printed words. Concatenating the line texts with spaces must reproduce "text" exactly: assign a word hyphenated over a line break wholly to the portion for the line where it starts, and do not repeat its tail in the next line\'s portion. Before answering, check that line boxes are in top-to-bottom reading order and that no handwritten words have entered the transcription.',
].join(' ')

export interface NormalizedExtraction {
  pageLabel: string | null
  segments: PageSegment[]
  paragraphs?: ExtractedParagraph[]
  annotations?: ExtractedAnnotation[]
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

const asGridCoordinate = (v: unknown): number | undefined => {
  const n = num(v)
  if (n == null) return undefined
  return clamp01(n > 1.5 ? n / 1000 : n)
}

const ANNOTATION_KINDS = new Set([
  'margin-bracket', 'margin-line', 'underline', 'highlight', 'handwriting', 'other',
])

function asAnnotationKind(v: unknown): AnnotationKind | undefined {
  if (typeof v !== 'string') return undefined
  const normalized = v.trim().toLowerCase().replace(/[\s_]+/g, '-')
  if (normalized === 'bracket' || normalized === 'vertical-line') return 'margin-bracket'
  if (normalized === 'marginalia' || normalized === 'handwritten' || normalized === 'note') {
    return 'handwriting'
  }
  return ANNOTATION_KINDS.has(normalized) ? (normalized as AnnotationKind) : undefined
}

// Whole pencil objects from the annotation pass. Unlike the old
// mark inventory, handwriting is an annotation here too, and a
// bracket carries the endpoints of the complete object.
function asAnnotations(raw: unknown): ExtractedAnnotation[] {
  if (!Array.isArray(raw)) return []
  const annotations: ExtractedAnnotation[] = []
  raw.forEach((item, index) => {
    if (!item || typeof item !== 'object') return
    const a = item as Record<string, unknown>
    const kind = asAnnotationKind(a.kind ?? a.type ?? a.markType ?? a.mark_type)
    if (!kind) return
    annotations.push({
      index,
      kind,
      bbox: normalizeBBox(a.bbox ?? a.box ?? a.markBbox ?? a.textBbox),
      side:
        a.side === 'left' || a.side === 'right' || a.side === 'inside'
          ? a.side
          : a.markSide === 'left' || a.markSide === 'right'
            ? a.markSide
            : undefined,
      endpointTop: asGridCoordinate(a.endpointTop ?? a.endpoint_top ?? a.topY ?? a.top),
      endpointBottom: asGridCoordinate(
        a.endpointBottom ?? a.endpoint_bottom ?? a.bottomY ?? a.bottom
      ),
      text: asText(a.text) || undefined,
      selectedText: asText(a.selectedText ?? a.selected_text) || undefined,
    })
  })
  return annotations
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
  mark: Partial<PageSegment>,
  { pageSource = false }: { pageSource?: boolean } = {}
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
  const text = wholeParagraph
    ? referenced.map((p) => p.text).join('\n\n')
    : found.selection.text
  // First/last line are page facts, so they are only claimed
  // when the candidate source really is the whole page.
  const startsAtFirstLine = pageSource && found.selection.start === 0
  const endsAtLastLine =
    pageSource && found.selection.end === found.selection.source.length
  const firstLetter = text.match(/[A-Za-z]/)?.[0] ?? ''
  const startsMidSentence =
    found.selection.start === firstStart &&
    Boolean(first?.startsMidParagraph) &&
    firstLetter !== '' &&
    firstLetter.toLowerCase() === firstLetter
  const endsMidSentence =
    found.selection.end === lastEnd &&
    Boolean(last?.endsMidParagraph) &&
    !/[.!?]["')\]]*$/.test(text.trim())
  return {
    kind: 'passage',
    text,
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
    continuesFromPrev: startsAtFirstLine && startsMidSentence,
    continuesToNext: endsAtLastLine && endsMidSentence,
    startsAtFirstLine,
    endsAtLastLine,
    startsMidSentence,
    endsMidSentence,
  }
}

function referencedParagraphs(
  paragraphs: readonly ExtractedParagraph[],
  selection: FlankedSelection
): ExtractedParagraph[] {
  const referenced: ExtractedParagraph[] = []
  let offset = 0
  paragraphs.forEach((paragraph, position) => {
    const length = squash(paragraph.text).length
    if (offset + length > selection.start && offset < selection.end) {
      referenced.push(paragraph)
    }
    offset += length + (position < paragraphs.length - 1 ? 1 : 0)
  })
  return referenced
}

// The vertical interval a whole bracket or line actually spans.
// Detector endpoints win over the full object bbox, whose corners
// can include a tick's horizontal stroke or a little air.
function annotationSpan(annotation: ExtractedAnnotation): BBox | null {
  if (!annotation.bbox) return null
  const { endpointTop, endpointBottom } = annotation
  if (
    endpointTop != null &&
    endpointBottom != null &&
    endpointBottom > endpointTop
  ) {
    return { ...annotation.bbox, y: endpointTop, height: endpointBottom - endpointTop }
  }
  return annotation.bbox
}

const sortSegmentsByPosition = (segments: PageSegment[]): PageSegment[] =>
  [...segments].sort((a, b) => {
    const ay = a.bbox?.y ?? a.markBbox?.y ?? Number.POSITIVE_INFINITY
    const by = b.bbox?.y ?? b.markBbox?.y ?? Number.POSITIVE_INFINITY
    if (ay !== by) return ay - by
    const ax = a.bbox?.x ?? a.markBbox?.x ?? Number.POSITIVE_INFINITY
    const bx = b.bbox?.x ?? b.markBbox?.x ?? Number.POSITIVE_INFINITY
    if (ax !== bx) return ax - bx
    if (a.kind === b.kind) return 0
    return a.kind === 'passage' ? -1 : 1
  })

// Annotation-first segment construction. Whole pencil objects are
// the only selectors; printed lines supply the words and boxes.
// No model-supplied passage text enters here except an underline's
// exact marked words, and even those must be located in the OCR.
export function buildSegmentsFromAnnotations(
  annotations: readonly ExtractedAnnotation[],
  paragraphsIn: readonly ExtractedParagraph[]
): PageSegment[] {
  const paragraphs = [...paragraphsIn].sort((a, b) => a.index - b.index)
  const handwriting = annotations.filter((a) => a.kind === 'handwriting')
  if (!paragraphs.length) {
    return handwriting
      .filter((a) => a.text)
      .map((a) => ({
        kind: 'marginalia' as const,
        text: a.text!,
        bbox: a.bbox,
        markBbox: null,
        markType: 'none',
        markSide: a.side,
        markIndex: a.index,
        paragraphIndexes: [],
        continuesFromPrev: false,
        continuesToNext: false,
      }))
  }

  if (!annotations.length) {
    // A page with no detected annotation keeps the settled
    // fallback: one draft per printed paragraph for review.
    return paragraphs.map((paragraph, position) => {
      const startsAtFirstLine = position === 0
      const endsAtLastLine = position === paragraphs.length - 1
      const firstLetter = paragraph.text.match(/[A-Za-z]/)?.[0] ?? ''
      const startsMidSentence =
        startsAtFirstLine &&
        Boolean(paragraph.startsMidParagraph) &&
        firstLetter !== '' &&
        firstLetter.toLowerCase() === firstLetter
      const endsMidSentence =
        endsAtLastLine &&
        Boolean(paragraph.endsMidParagraph) &&
        !/[.!?]["')\]]*$/.test(paragraph.text.trim())
      return {
        kind: 'passage' as const,
        text: paragraph.text,
        bbox: paragraph.bbox,
        markBbox: null,
        markType: 'none',
        wholeParagraph: true,
        paragraphIndexes: [paragraph.index],
        continuesFromPrev: startsAtFirstLine && startsMidSentence,
        continuesToNext: endsAtLastLine && endsMidSentence,
        startsAtFirstLine,
        endsAtLastLine,
        startsMidSentence,
        endsMidSentence,
      }
    })
  }

  const allText = paragraphs.map((p) => p.text).join('\n\n')
  const ordered = [...annotations].sort((a, b) => {
    const ay = a.bbox?.y ?? Number.POSITIVE_INFINITY
    const by = b.bbox?.y ?? Number.POSITIVE_INFINITY
    if (ay !== by) return ay - by
    return (a.bbox?.x ?? 0) - (b.bbox?.x ?? 0)
  })
  let segments: PageSegment[] = []

  for (const annotation of ordered) {
    const span = annotationSpan(annotation)
    if (annotation.kind === 'margin-bracket' || annotation.kind === 'margin-line') {
      if (!span) continue
      const found = selectionForVerticalSpan(paragraphs, span)
      if (!found || !found.referenced.length) continue
      segments.push(
        segmentFromVerticalSelection(
          paragraphs,
          found,
          {
            markBbox: annotation.bbox,
            markType: annotation.kind,
            markSide: annotation.side,
            markIndex: annotation.index,
          },
          { pageSource: true }
        )
      )
      continue
    }

    if (
      annotation.kind === 'underline' ||
      annotation.kind === 'highlight' ||
      annotation.kind === 'other'
    ) {
      const located = annotation.selectedText
        ? locatedTextSelection(allText, annotation.selectedText)
        : null
      if (located) {
        const found: VerticalSelection = {
          selection: located,
          referenced: referencedParagraphs(paragraphs, located),
          bbox: annotation.bbox ?? selectionLineBBox(paragraphs, located),
        }
        segments.push(
          segmentFromVerticalSelection(
            paragraphs,
            found,
            {
              markBbox: annotation.bbox,
              markType: annotation.kind === 'other' ? 'underline' : annotation.kind,
              markSide: annotation.side,
              markIndex: annotation.index,
            },
            { pageSource: true }
          )
        )
        continue
      }
      // A vertical "other" object in a margin is a selector even
      // when the detector could not tell a line from a bracket.
      const marginLike =
        annotation.kind === 'other' &&
        span &&
        (annotation.side === 'left' || annotation.side === 'right') &&
        span.height > span.width * 1.5
      if (!span || (!marginLike && annotation.kind === 'other')) continue
      const found = selectionForVerticalSpan(paragraphs, span)
      if (!found || !found.referenced.length) continue
      segments.push(
        segmentFromVerticalSelection(
          paragraphs,
          found,
          {
            markBbox: annotation.bbox,
            markType: annotation.kind === 'other' ? 'margin-line' : annotation.kind,
            markSide: annotation.side,
            markIndex: annotation.index,
          },
          { pageSource: true }
        )
      )
    }
  }
  segments = dedupePassageSegments(segments)

  // The top of a page may carry the tail of a sentence marked on
  // the previous page. Keep only that tail, marked
  // continuationOnly: stitching uses it to finish an open
  // selection and drops it otherwise, so it can never pull the
  // next new paragraph into the previous draft.
  const firstParagraph = paragraphs[0]
  if (firstParagraph?.startsMidParagraph) {
    const flat = squash(allText)
    const firstSentence = snapRangeToSentences(flat, 0, 1)
    if (firstSentence && /^[^A-Za-z]*[a-z]/.test(firstSentence.text)) {
      const alreadySelected = segments.some((seg) => {
        if (seg.kind !== 'passage') return false
        const located = locatedTextSelection(allText, seg.text)
        return located ? rangeOverlapRatio(located, firstSentence) >= 0.5 : false
      })
      if (!alreadySelected) {
        const found: VerticalSelection = {
          selection: firstSentence,
          referenced: [firstParagraph],
          bbox:
            selectionLineBBox(paragraphs, firstSentence) ??
            estimatedSelectionBBox(paragraphs, firstSentence),
        }
        const candidate = segmentFromVerticalSelection(
          paragraphs,
          found,
          { markBbox: null, markType: 'none' },
          { pageSource: true }
        )
        candidate.continuationOnly = true
        segments.unshift(candidate)
      }
    }
  }

  for (const annotation of ordered) {
    if (annotation.kind !== 'handwriting' || !annotation.text) continue
    const found = annotation.bbox
      ? selectionForVerticalSpan(paragraphs, annotation.bbox)
      : null
    const covered =
      found != null &&
      segments.some((seg) => {
        if (seg.kind !== 'passage' || seg.continuationOnly) return false
        const located = locatedTextSelection(allText, seg.text)
        return located ? rangeOverlapRatio(located, found.selection) >= 0.5 : false
      })
    if (found && found.referenced.length && !covered) {
      segments.push(
        segmentFromVerticalSelection(
          paragraphs,
          found,
          { markBbox: null, markType: 'none' },
          { pageSource: true }
        )
      )
      segments = dedupePassageSegments(segments)
    }
    segments.push({
      kind: 'marginalia',
      text: annotation.text,
      bbox: annotation.bbox,
      markBbox: null,
      markType: 'none',
      markSide: annotation.side,
      markIndex: annotation.index,
      paragraphIndexes: found?.referenced.map((p) => p.index) ?? [],
      continuesFromPrev: false,
      continuesToNext: false,
    })
  }

  return sortSegmentsByPosition(dedupePassageSegments(segments))
}

// Turn frontier verification notes into segments. A note counts
// only when its quote is actually present in the OCR text (exact,
// or recoverable from its first/last anchor words), so a model
// completing a famous sentence from memory cannot enter a quote.
// Returns null when no note can be grounded, leaving the
// geometry-built segments in place.
export function normalizeVerifiedNotes(
  raw: unknown,
  paragraphsIn: readonly ExtractedParagraph[],
  fallbackSegments: readonly PageSegment[]
): PageSegment[] | null {
  if (!raw || typeof raw !== 'object') return null
  const notesRaw = (raw as Record<string, unknown>).notes
  if (!Array.isArray(notesRaw)) return null
  const paragraphs = [...paragraphsIn].sort((a, b) => a.index - b.index)
  if (!paragraphs.length) return null
  const allText = paragraphs.map((p) => p.text).join('\n\n')

  const segments: PageSegment[] = []
  const unlocatedTakes: string[] = []
  for (const item of notesRaw) {
    if (!item || typeof item !== 'object') continue
    const note = item as Record<string, unknown>
    const quote = asText(note.quote ?? note.text)
    const noteTake = asText(note.take ?? note.marginalia)
    if (!quote) {
      if (noteTake) unlocatedTakes.push(noteTake)
      continue
    }
    let located = locatedTextSelection(allText, quote)
    if (!located) {
      const words = squash(quote).split(' ').filter(Boolean)
      const firstWords =
        asText(note.firstWords ?? note.first_words) || words.slice(0, 6).join(' ')
      const lastWords =
        asText(note.lastWords ?? note.last_words) || words.slice(-6).join(' ')
      if (firstWords && lastWords) {
        located = selectionFromFlankedAnchors(allText, firstWords, lastWords)
      }
    }
    if (!located) {
      if (noteTake) unlocatedTakes.push(noteTake)
      continue
    }
    const found: VerticalSelection = {
      selection: located,
      referenced: referencedParagraphs(paragraphs, located),
      bbox:
        normalizeBBox(note.bbox ?? note.box) ??
        selectionLineBBox(paragraphs, located) ??
        estimatedSelectionBBox(paragraphs, located),
    }
    if (!found.referenced.length) continue
    const passage = segmentFromVerticalSelection(
      paragraphs,
      found,
      { markBbox: null, markType: 'none' },
      { pageSource: true }
    )
    segments.push(passage)
    const take = noteTake
    if (take) {
      segments.push({
        kind: 'marginalia',
        text: take,
        bbox: passage.bbox,
        markBbox: null,
        markType: 'none',
        paragraphIndexes: passage.paragraphIndexes,
        continuesFromPrev: false,
        continuesToNext: false,
      })
    }
  }
  if (!segments.some((s) => s.kind === 'passage')) return null

  // Verification is the authority where it grounds a quote, but
  // it can miss a passage entirely. Keep geometry passages it
  // does not overlap, and let an ungrounded verified take repair
  // handwriting the earlier pass could only mark [illegible].
  const verifiedRanges = segments
    .filter((s) => s.kind === 'passage')
    .map((s) => locatedTextSelection(allText, s.text))
    .filter((r): r is FlankedSelection => r !== null)
  const verifiedTakes = new Set(
    segments
      .filter((s) => s.kind === 'marginalia')
      .map((s) => squash(s.text).toLowerCase())
  )
  const keptFallback: PageSegment[] = []
  for (const seg of fallbackSegments) {
    if (seg.continuationOnly) continue
    if (seg.kind === 'passage') {
      const located = locatedTextSelection(allText, seg.text)
      const overlaps =
        located != null &&
        verifiedRanges.some((r) => rangeOverlapRatio(located, r) >= 0.3)
      if (!overlaps) keptFallback.push(seg)
      continue
    }
    if (verifiedTakes.has(squash(seg.text).toLowerCase())) continue
    if (/\[illegible\]/i.test(seg.text) && unlocatedTakes.length) {
      keptFallback.push({ ...seg, text: unlocatedTakes.shift()! })
    } else {
      keptFallback.push(seg)
    }
  }
  segments.push(...keptFallback)

  // Keep the geometry builder's page-top sentence tail: a
  // verification note on this page does not replace the evidence
  // stitching needs to finish a selection from the previous page.
  const topCandidate = fallbackSegments.find((s) => s.continuationOnly)
  const hasTopSelection = segments.some(
    (s) => s.kind === 'passage' && s.startsAtFirstLine
  )
  const combined =
    topCandidate && !hasTopSelection ? [topCandidate, ...segments] : segments
  return sortSegmentsByPosition(dedupePassageSegments(combined))
}

export function normalizeExtraction(raw: unknown): NormalizedExtraction {
  const empty: NormalizedExtraction = { pageLabel: null, segments: [] }
  if (!raw || typeof raw !== 'object') return empty
  const r = raw as Record<string, unknown>
  const paragraphs = asParagraphs(r.paragraphs)
  const paragraphByIndex = new Map(paragraphs.map((p) => [p.index, p]))
  // Annotation-first raw has no model-chosen segments. Stored
  // pre-redesign raw has segments and takes the legacy path below.
  if (Array.isArray(r.annotations) && !Array.isArray(r.segments)) {
    const annotations = asAnnotations(r.annotations)
    const built = buildSegmentsFromAnnotations(annotations, paragraphs)
    const verified =
      r.verification != null
        ? normalizeVerifiedNotes(r.verification, paragraphs, built)
        : null
    return {
      pageLabel: asLabel(r.pageLabel ?? r.pageNumber ?? r.page),
      paragraphs,
      annotations,
      segments: verified ?? built,
    }
  }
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
    const synthesized = segmentFromVerticalSelection(
      paragraphsInOrder,
      found,
      {
        markBbox: mark.markBbox,
        markType: mark.markType,
        markSide: mark.markSide,
        markIndex,
      },
      { pageSource: true }
    )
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
    paragraphs: paragraphs.length ? paragraphs : undefined,
    segments,
  }
}

export type PageExtractor = (imagePath: string) => Promise<NormalizedExtraction>

// Every scan pass uses SCAN_MODEL at high detail. On the
// hard-page gate that matched original detail (24/26 segments,
// 26/26 covered) at about a tenth of the input tokens. Faint
// gutter pencil and one-line endpoint judgment remain the risk
// that downscaling can discard.
async function visionResponsesJson(
  prompt: string,
  imageDataUri: string,
  label: string,
  maxOutputTokens = 16000
): Promise<Record<string, unknown>> {
  const response = await openai.responses.create({
    model: SCAN_MODEL,
    reasoning: { effort: SCAN_REASONING_EFFORT },
    max_output_tokens: maxOutputTokens,
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: prompt },
          {
            type: 'input_image',
            image_url: imageDataUri,
            detail: SCAN_IMAGE_DETAIL,
          },
        ],
      },
    ],
  })
  const content = response.output_text ?? ''
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    const start = content.indexOf('{')
    const end = content.lastIndexOf('}')
    if (start < 0 || end <= start) {
      throw new Error(`Scan ${label} did not return valid JSON`)
    }
    parsed = JSON.parse(content.slice(start, end + 1))
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Scan ${label} did not return a JSON object`)
  }
  return parsed as Record<string, unknown>
}

export const extractPageWithVision: PageExtractor = async (imagePath) => {
  // Sniffed: non-image bytes fail the page locally (#405) instead of
  // surfacing as a provider 400.
  const imageDataUri = await imageFileAsDataUri(imagePath)
  // Annotation detection (whole pencil objects) and printed-text
  // OCR look at the same photograph but do not depend on each
  // other, so they run side by side. Verification still waits:
  // it is grounded in the OCR text and the geometry candidates
  // built from both. The merged raw object is what stored
  // batches re-normalize from.
  const [annotationRaw, ocrRaw] = await Promise.all([
    visionResponsesJson(
      SCAN_ANNOTATION_PROMPT,
      imageDataUri,
      'annotation detection',
      4000
    ),
    visionResponsesJson(SCAN_OCR_PROMPT, imageDataUri, 'OCR'),
  ])
  if (!Array.isArray(annotationRaw.annotations)) {
    throw new Error('Scan annotation detection did not return an annotations array')
  }
  if (!Array.isArray(ocrRaw.paragraphs)) {
    throw new Error('Scan OCR did not return a paragraphs array')
  }
  const raw = {
    pageLabel: ocrRaw.pageLabel ?? ocrRaw.pageNumber ?? ocrRaw.page ?? null,
    annotations: annotationRaw.annotations,
    paragraphs: ocrRaw.paragraphs,
  }
  const normalized = normalizeExtraction(raw)
  // Text-first verification over the geometry candidates. A
  // failure here (model unavailable, bad JSON) keeps the
  // geometry result rather than failing the page.
  if (normalized.paragraphs?.length && annotationRaw.annotations.length) {
    try {
      const verification = await visionResponsesJson(
        scanVerificationPrompt(normalized.paragraphs, normalized.segments),
        imageDataUri,
        'verification'
      )
      const rawWithVerification = { ...raw, verification }
      return { ...normalizeExtraction(rawWithVerification), raw: rawWithVerification }
    } catch (err) {
      console.error(
        'scan verification failed',
        err instanceof Error ? err.message : err
      )
    }
  }
  return { ...normalized, raw }
}
