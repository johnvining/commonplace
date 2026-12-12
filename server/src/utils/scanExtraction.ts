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
import sharp from 'sharp'
import config from '../config'
import { downscaledImageFileAsDataUri, imageFileAsDataUri } from './imageSniff.js'
import type {
  AnnotationKind,
  BBox,
  ExtractedAnnotation,
  ExtractedLine,
  ExtractedParagraph,
  PageSegment,
} from './scanStitch.js'

let _openai: OpenAI | null = null
const openaiClient = (): OpenAI => {
  if (!_openai) {
    _openai = new OpenAI({
      apiKey: config.secrets.openaikey,
      timeout: 240_000,
      maxRetries: 3,
    })
  }
  return _openai
}

let _meta: OpenAI | null = null
const metaClient = (): OpenAI => {
  if (!_meta) {
    _meta = new OpenAI({
      apiKey: config.secrets.metakey,
      baseURL: 'https://api.meta.ai/v1',
      timeout: 240_000,
      maxRetries: 3,
    })
  }
  return _meta
}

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

// Cheaper Meta model under test for this job. Nothing live calls
// it: only scripts/scan-model-eval.mjs does, until representative
// pages show its final passages match Sol.
export const META_SCAN_MODEL = 'muse-ember-1.1'

export function resolveMetaEvalTarget(
  modelOverride: string | undefined,
  hasKey: boolean
): { model: string } {
  if (!hasKey) {
    throw new Error('Set MODEL_API_KEY in server/.env to run the Meta scan eval')
  }
  return { model: modelOverride?.trim() || META_SCAN_MODEL }
}

interface VisionTarget {
  client: OpenAI
  model: string
  // 'original' is an OpenAI image-detail value; the Meta target
  // sends 'high'. At 'auto' the eval merged printed lines on a
  // skewed page, which would break bracket-to-line mapping.
  detail: 'original' | 'high'
  // Also inventory full-height margin strips and merge. Opt-in
  // per target because it costs two extra annotation calls.
  marginCrops?: boolean
}

const liveTarget = (): VisionTarget => ({
  client: openaiClient(),
  model: SCAN_MODEL,
  detail: SCAN_IMAGE_DETAIL,
})

const metaEvalTarget = (modelOverride?: string): VisionTarget => {
  // Resolve first so a missing key fails with the setup message,
  // not the SDK's missing-credentials error.
  const { model } = resolveMetaEvalTarget(
    modelOverride,
    Boolean(config.secrets.metakey)
  )
  return { client: metaClient(), model, detail: 'high', marginCrops: true }
}

export const MAX_SCAN_FEEDBACK_CHARS = 2000

export interface ScanExtractionOptions {
  feedback?: string
  // Eval/downsample tests: override the target's image detail and
  // optionally send a locally downscaled copy for full-page calls.
  imageDetail?: 'original' | 'high'
  downscaleMaxDimension?: number
}

export function normalizeScanFeedback(feedback?: string | null): string {
  return typeof feedback === 'string'
    ? feedback.trim().slice(0, MAX_SCAN_FEEDBACK_CHARS)
    : ''
}

// Reader corrections focus a rescan, but they are not evidence of a
// stroke or of printed words. Every stage gets the same bounded
// framing so one pass cannot turn feedback into a new source text.
export function withUserFeedback(prompt: string, feedback?: string | null): string {
  const clean = normalizeScanFeedback(feedback)
  if (!clean) return prompt
  return [
    prompt,
    '',
    'Reader feedback for this page (use it to focus your inspection):',
    clean,
    '',
    'The reader knows this page, but feedback never creates a mark or printed words. If feedback conflicts with visible print or strokes, trust the photograph and the JSON contract above.',
  ].join('\n')
}

export function scanVerificationPrompt(
  paragraphs: readonly ExtractedParagraph[],
  candidates: readonly PageSegment[],
  feedback?: string
): string {
  const ocr = paragraphs
    .map((p) => `[Paragraph ${p.index}] ${p.text}`)
    .join('\n\n')
  const candidateList = candidates
    .map(
      (s, i) =>
        `[Candidate ${i}] ${s.kind} paragraphs=${(s.paragraphIndexes ?? []).join(',') || '?'}: ${s.text.slice(0, 200)}`
    )
    .join('\n')
  const basePrompt = [
    'You are verifying notes from a photograph of one printed book page annotated in pen or pencil. Work through the steps in order. Do not write any note until Step 1 and Step 2 are done.',
    'STEP 1 — COUNT THE MARKS. Scan the left margin from top to bottom, then the right margin from top to bottom, then the text for underline, highlight, circling, and brackets drawn around words inside the text. List each reader mark as M1, M2, and so on in reading order. A marked section may sit on the left of the text block, on the right, or inside the text, and its mark may be a full margin bracket, a vertical or double line, corner ticks at its top and bottom with little or no stroke between (like a square bracket in the margin), an underline, highlighter, in-text open and close brackets or a circle around words, or handwriting — in dark pen or faint pencil, both count the same. For each mark, fix in mind its kind, the printed line its top sits beside, and the printed line its bottom sits beside. A bracket is one whole stroke from its top tick to its bottom tick, however many lines or paragraphs lie between, and a pair of corner ticks is that same one bracket: a lone tick usually pairs with another tick further down the same margin, so find its pair before counting any tick as a complete mark. Printed speaker labels that stick into the margin, paragraph indents, italics, drop capitals, and printed brackets inside quotations are print, not marks. Dog-ears, folds, fingers, pens lying on the page, page edges, spine shadows, and text from the facing page are not marks. An important-looking paragraph with no visible stroke beside it is NOT marked.',
    'STEP 2 — MATCH CANDIDATES TO MARKS. The CANDIDATES below were built by measuring marks on this same photograph, so start from them, not from a fresh reading. Match each candidate to the one mark from Step 1 at the same height. A candidate matches a mark only when the stroke itself runs beside the candidate\'s own quoted lines; a candidate from the paragraph just above or below the stroke does NOT match it — that neighbouring paragraph is the most common trap on these pages. Text continuing from the previous page at this page top is a note only when a stroke on THIS page flanks it. Keep a candidate when its mark is real; correct only its first or last sentence when the stroke plainly starts or ends one sentence off. Drop a candidate only when no mark from Step 1 sits beside its lines. Add a note only when a mark from Step 1 has no candidate at its height. When matching is done, notes and marks must be equal in number: one mark with handwriting at its height is one note whose take is that handwriting.',
    'STEP 3 — SET EACH QUOTE FROM ITS OWN MARK. A bracket or line selects the printed lines it runs beside, widened only to the sentences touched by its first and last lines. The quote runs from the first touched sentence through the last, including every sentence between, even across a paragraph break: never quote only the first or last sentence of a long bracket. Never widen into the paragraph above or below the stroke, even when that paragraph reads like a better note. Never move a note to a neighbouring paragraph. A sentence may begin halfway through a printed line: choose the sentence the stroke actually flanks. When the stroke starts at a paragraph’s first line, the quote starts with that line’s first printed word, including a printed speaker label such as RR: or CSP:. Handwriting with no separate stroke selects the sentence or sentences at its own height. In-text brackets and circles select only the words they enclose, widened to the sentence holding them. Do not merge separate marks, and do not split one mark into several notes.',
    'Every quote must be copied exactly from the OCR TEXT below, character for character apart from whitespace. Never complete a sentence from memory, another edition, or general knowledge. If a marked sentence runs off this page, end the quote at the last word present in the OCR TEXT.',
    'STEP 4 — CHECK BEFORE REPLYING. For each note you are about to send, name its mark number from Step 1 and confirm the stroke is visible beside the first quoted line. Delete any note whose mark you cannot point to. Merge any two notes that point to the same mark. Add a note for any mark still without one. If a bracket spans more than three printed lines but its quote holds only one or two sentences, find the bottom tick again and extend the quote to it. The take holds only handwritten words at that height, copied exactly; when there is no handwriting the take is "". Never put a summary, a mark description, or your own comment in take. Only then reply.',
    'Reply with one JSON object only, marks and verdicts first so the counting and matching come before the notes: {"marks":[{"id":"M1","kind":string,"topLine":string,"bottomLine":string}],"verdicts":[{"candidate":int,"action":"keep"|"drop"}],"notes":[{"quote":string,"take":string,"firstWords":string,"lastWords":string,"mark":"M1","candidate":int|null,"bbox":{"x":int,"y":int,"width":int,"height":int},"confidence":"high"|"medium"|"low"}]}. topLine and bottomLine are the first few words of the printed lines the stroke starts and ends beside. Give one verdict for every candidate, in candidate order: "keep" only when a stroke from Step 1 runs beside that candidate\'s own quoted lines, otherwise "drop" — a dropped candidate will not be recovered later, so drop only when you are sure no stroke flanks its lines. Coordinates use a 0-1000 grid over the whole photograph and are approximate.',
    '',
    'OCR TEXT:',
    ocr,
    '',
    'CANDIDATES:',
    candidateList || '(none)',
  ].join('\n')
  return withUserFeedback(basePrompt, feedback)
}

export const SCAN_ANNOTATION_PROMPT = [
  'You are inspecting a photograph of one printed book page only for reader annotation in pen or pencil. Do not transcribe the printed book text and do not decide passages or notes.',
  'A marked section may be shown in any of these forms, on the left of the text block, on the right, or inside the text: (a) a full margin bracket — a vertical stroke with a tick at its top end and a tick at its bottom end; (b) a plain vertical line, or a double line, in either margin; (c) corner ticks alone — a short horizontal tick beside the first marked line and a matching short tick beside the last marked line, with little or no vertical stroke between them, like the top and bottom of a square bracket drawn in the margin; (d) an underline under printed words; (e) highlighter over printed words; (f) open and close brackets, or a circle, drawn around words inside the text itself; (g) handwriting in either margin. Marks may be dark pen or faint pencil; both count the same.',
  'Reply with a single JSON object, no markdown, of this shape:',
  '{"annotations": [{"kind": "margin-bracket"|"margin-line"|"underline"|"highlight"|"handwriting"|"other", "side": "left"|"right"|"inside"|null, "bbox": {"x": int, "y": int, "width": int, "height": int}, "endpointTop": int, "endpointBottom": int, "endpointTopText": string, "endpointBottomText": string, "evidence": string, "text": string|null, "selectedText": string|null}]}',
  'Coordinates are on a 0-1000 grid over the WHOLE uncropped photograph (x,y = top-left). First locate the page and its printed text block, then sweep the whole left edge, the whole right edge, and the text interior. Sweep each edge in thirds — top, middle, bottom — and finish one third before moving to the next, so no stretch of margin is skipped. Both edges matter: the outer margin and the inner gutter beside the spine may be on either side depending on whether the page is left- or right-hand, and a stroke just inside the text block or in a column gutter counts too.',
  'Inventory every pen or pencil annotation as one whole object. A bracket is one object from its top tick to its bottom tick, and so is a pair of corner ticks with no stroke between them: report a matching top and bottom tick on the same side as one margin-bracket whose ends are those ticks, never as two marks. A vertical line is one object from its first visible stroke to its last; a handwritten note is one object even when its words are stacked or written at an angle. Do not split a bracket or line into per-line fragments. A stroke broken by less than one printed line is still one object; a clear blank line separates two objects. Report strokes on both sides even if they appear to flank the same text.',
  'For a margin-bracket or margin-line, bbox encloses only the complete mark object, side says which side of the text block it is on, endpointTop is the y of its actual top end or top tick, and endpointBottom is the y of its actual bottom end or bottom tick. Judge endpoints against printed line heights, not paragraph boundaries: endpointTopText is the first few printed words of the line the top end sits beside, and endpointBottomText is the first few printed words of the line the bottom end sits beside. A top tick beside a paragraph opening selects from that line, never from the paragraph above it. For underline, highlight, or in-text brackets and circles (kind "other" for circles and in-text brackets), bbox encloses the marked printed words and the stroke around them, and selectedText is exactly the enclosed printed words, no more. For handwriting, bbox encloses all its words and text is your transcription: read it letter by letter, never write the same handwritten note twice under two readings, and use [illegible] only for a word whose letters you truly cannot make out. Two short parallel strokes with dots beneath them are handwritten "!!"; the same strokes without dots at a line end are one margin-line mark, not handwriting. In "evidence", name what the stroke looks like and where it sits in a few words, for example "dark vertical stroke, left margin, six lines tall". If the only evidence is that a paragraph looks important, do not report a mark there. Printed speaker labels that stick into the margin (like "RR:"), paragraph indents, italics, and drop capitals are print, not marks.',
  'Do not inventory dog-ears, folded corners, page edges, the spine, shadows, fingers, pens lying on the page, printed rules, printed brackets that are part of the printed text (like "[is]" in a quotation), printed marginal numbers, or text from the facing page. A fold line is not a pen or pencil bracket. If part of a mark is hidden by curvature or a thumb, report the visible whole object and endpoints you can actually see rather than inventing hidden parts. Before answering, sweep both margins again from top to bottom so a faint object in either gutter is not missed.',
].join(' ')

export const SCAN_OCR_PROMPT = [
  'You are transcribing one photographed printed book page. Ignore all pen and pencil annotation and handwriting. Do not decide what the reader selected and do not report passages.',
  'Reply with a single JSON object, no markdown, of this shape:',
  '{"pageLabel": string|null, "paragraphs": [{"index": int, "text": string, "textBbox": {"x": int, "y": int, "width": int, "height": int}, "lines": [{"text": string, "textBbox": {"x": int, "y": int, "width": int, "height": int}}], "startsMidParagraph": bool, "endsMidParagraph": bool}]}',
  'pageLabel is the printed page number visible on the page, exactly as printed, or null if none is visible. Coordinates are on a 0-1000 grid over the WHOLE uncropped photograph (x,y = top-left), never relative to a page crop.',
  'Divide the page into printed paragraphs in reading order, excluding running heads and the page number. Transcribe each paragraph exactly once, joining lines broken by page width and rejoining hyphenated words. startsMidParagraph and endsMidParagraph say only whether that paragraph began before this page or finishes after it.',
  'Each paragraph\'s "lines" split that same transcription into the portion printed on each physical line, in order, each with a tight box around that line\'s printed words. Concatenating the line texts with spaces must reproduce "text" exactly: assign a word hyphenated over a line break wholly to the portion for the line where it starts, and do not repeat its tail in the next line\'s portion. Read every line once in order; when one sentence holds two similar phrases in a row, copy both in full instead of merging them into one. Before answering, check that line boxes are in top-to-bottom reading order and that no handwritten words have entered the transcription.',
].join(' ')

export interface NormalizedExtraction {
  pageLabel: string | null
  segments: PageSegment[]
  paragraphs?: ExtractedParagraph[]
  annotations?: ExtractedAnnotation[]
  // Machine-checkable quality doubts raised in normalization
  // (merged lines, lines/text mismatch, edge-clipped boxes...).
  // Present only when a check fired, so stored shapes stay stable.
  doubts?: string[]
  // True when the cascade extractor fell back to the second model.
  escalated?: boolean
  model?: string
  pipeline?: string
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
const SUPERSCRIPT_DIGITS: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
  '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
  '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
}
const LIGATURES: Record<string, string> = {
  'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st',
}

// Matching-only canonical form. Models disagree on surface style —
// one writes footnote 20, another ²⁰; one keeps the printed ﬁ
// ligature, another writes fi. Fold those here so anchor lookups
// find the same words either way; stored text keeps its own style.
const squash = (s: string) =>
  s
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉]/g, (c) => SUPERSCRIPT_DIGITS[c] ?? c)
    .replace(/[ﬀﬁﬂﬃﬄﬅﬆ]/g, (c) => LIGATURES[c] ?? c)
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

function allLocatedTextSelections(paragraphText: string, text: string): FlankedSelection[] {
  const flat = squash(paragraphText)
  const needle = squash(text)
  if (!flat || !needle) return []
  const haystack = flat.toLowerCase()
  const target = needle.toLowerCase()
  const found: FlankedSelection[] = []
  let from = 0
  while (from < haystack.length) {
    const start = haystack.indexOf(target, from)
    if (start < 0) break
    const end = start + needle.length
    found.push({ text: flat.slice(start, end), start, end, source: flat })
    from = start + Math.max(1, needle.length)
  }
  return found
}

// Inline marks often enclose a phrase that occurs more than once.
// The mark's own box chooses among copies, instead of the first
// matching words anywhere on the page.
function locatedTextSelectionNear(
  paragraphs: readonly ExtractedParagraph[],
  paragraphText: string,
  text: string,
  bbox: BBox | null
): FlankedSelection | null {
  const found = allLocatedTextSelections(paragraphText, text)
  if (!found.length) return null
  if (found.length === 1 || !bbox) return found[0]
  let best = found[0]
  let bestScore = Number.NEGATIVE_INFINITY
  for (const selection of found) {
    const box =
      selectionLineBBox(paragraphs, selection) ??
      estimatedSelectionBBox(paragraphs, selection)
    let score = -selection.start / 1_000_000
    if (box) {
      const smaller = Math.min(boxArea(box), boxArea(bbox))
      const overlap = smaller > 0 ? intersectionArea(box, bbox) / smaller : 0
      const gap = Math.max(
        0,
        Math.max(box.y - (bbox.y + bbox.height), bbox.y - (box.y + box.height))
      )
      score = overlap * 10 - gap
    }
    if (score > bestScore) {
      bestScore = score
      best = selection
    }
  }
  return best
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

// Endpoint line anchors are a second, semantic reading of where
// a stroke begins and ends. When OCR line boxes drift far enough
// that the y-span selects different lines, the anchored lines are
// the better geometry candidate; normalization still records the
// conflict as a doubt for routing and review.
function selectionFromEndpointAnchors(
  paragraphs: readonly ExtractedParagraph[],
  annotation: ExtractedAnnotation,
  span: BBox
): VerticalSelection | null {
  if (!annotation.endpointTopText && !annotation.endpointBottomText) return null
  const lines = mappedLines(paragraphs)
  if (!lines.length) return null
  const spanIndexes = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => verticalOverlap(line.bbox, span) >= line.bbox.height * 0.5)
    .map(({ index }) => index)
  if (!spanIndexes.length) return null
  const firstSpanLine = spanIndexes[0]
  const lastSpanLine = spanIndexes[spanIndexes.length - 1]
  const findAnchorLine = (anchor: string | undefined, near: number): number | null => {
    const phrase = squash(anchor ?? '').toLowerCase()
    if (!phrase) return null
    const candidates: number[] = []
    lines.forEach((line, index) => {
      if (line.text.toLowerCase().includes(phrase)) candidates.push(index)
    })
    if (!candidates.length) return null
    return candidates.sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0]
  }
  const anchoredTop = findAnchorLine(annotation.endpointTopText, firstSpanLine)
  const anchoredBottom = findAnchorLine(annotation.endpointBottomText, lastSpanLine)
  if (anchoredTop == null && anchoredBottom == null) return null
  const top = anchoredTop ?? firstSpanLine
  const bottom = anchoredBottom ?? lastSpanLine
  if (bottom < top) return null
  if (Math.abs(top - firstSpanLine) <= 1 && Math.abs(bottom - lastSpanLine) <= 1) {
    return null
  }
  const flat = squash(paragraphs.map((paragraph) => paragraph.text).join('\n\n'))
  const selection = snapRangeToSentences(flat, lines[top].start, lines[bottom].end)
  if (!selection) return null
  const firstWords = lines[top].text.split(' ').filter(Boolean).slice(0, 5).join(' ')
  const lastWords = lines[bottom].text.split(' ').filter(Boolean).slice(-5).join(' ')
  return {
    selection,
    referenced: referencedParagraphs(paragraphs, selection),
    bbox:
      selectionLineBBox(paragraphs, selection) ??
      estimatedSelectionBBox(paragraphs, selection),
    firstFlankedText: firstWords || undefined,
    lastFlankedText: lastWords || undefined,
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

// --- Model-output guards -------------------------------------------
// Small models mostly fail in checkable ways: two print lines
// merged into one record, line texts that no longer rejoin to the
// paragraph, shuffled order, boxes clipped by the photo edge. The
// OCR prompt already promises exact line joins and reading order,
// so normalization can enforce that contract in code: repair what
// is mechanically repairable and record a doubt for the rest. A
// doubt changes nothing by itself; the cascade and review decide.
const canonChars = (s: string) => squash(s).toLowerCase().replace(/[\s-]/g, '')

function medianOf(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function splitByCharShares(text: string, parts: number): string[] {
  const words = text.split(' ').filter(Boolean)
  if (words.length <= parts) return words
  const target = (text.length + 1) / parts
  const out: string[] = []
  let current: string[] = []
  let length = 0
  for (const word of words) {
    current.push(word)
    length += word.length + 1
    if (length >= target && out.length < parts - 1) {
      out.push(current.join(' '))
      current = []
      length = 0
    }
  }
  if (current.length) out.push(current.join(' '))
  return out
}

const round6 = (n: number) => Math.round(n * 1_000_000) / 1_000_000

function splitMergedLine(line: ExtractedLine, parts: number): ExtractedLine[] {
  const texts = splitByCharShares(line.text, parts)
  return texts.map((text, i) => ({
    text,
    bbox: line.bbox
      ? {
          x: line.bbox.x,
          y: round6(line.bbox.y + (line.bbox.height * i) / texts.length),
          width: line.bbox.width,
          height: round6(line.bbox.height / texts.length),
        }
      : null,
  }))
}

const matchWord = (w: string) => squash(w).toLowerCase().replace(/-+$/, '')

// Re-cut the paragraph's own words at each line's tail. Returns
// null unless every tail is found in order, so a failed rebuild
// never replaces model lines with different guesswork.
function rebuildLineTexts(paragraph: ExtractedParagraph, lines: ExtractedLine[]): string[] | null {
  const origWords = paragraph.text.trim().split(/\s+/).filter(Boolean)
  const paraMatch = origWords.map(matchWord)
  const cuts: number[] = []
  let cursor = 0
  for (let i = 0; i < lines.length - 1; i++) {
    const lineWords = squash(lines[i].text)
      .toLowerCase()
      .split(' ')
      .filter(Boolean)
      .map((w) => w.replace(/-+$/, ''))
    let found = -1
    // Two words minimum: a one-word tail like "the" matches in
    // many places, and cutting at the wrong one would silently
    // move words between lines while claiming a repair.
    for (const tailLen of [3, 2]) {
      if (tailLen > lineWords.length) continue
      const tail = lineWords.slice(-tailLen)
      for (let j = cursor; j + tailLen <= paraMatch.length; j++) {
        if (tail.every((w, k) => paraMatch[j + k] === w)) {
          found = j + tailLen
          break
        }
      }
      if (found >= 0) break
    }
    if (found <= cursor) return null
    cuts.push(found)
    cursor = found
  }
  if (cursor >= origWords.length) return null
  const rebuilt: string[] = []
  let start = 0
  for (const cut of [...cuts, origWords.length]) {
    rebuilt.push(origWords.slice(start, cut).join(' '))
    start = cut
  }
  return rebuilt
}

function validateParagraphLines(paragraphs: ExtractedParagraph[]): {
  paragraphs: ExtractedParagraph[]
  doubts: string[]
} {
  const doubts = new Set<string>()
  const medianHeight = medianOf(
    paragraphs
      .flatMap((p) => p.lines ?? [])
      .map((l) => l.bbox?.height ?? 0)
      .filter((h) => h > 0)
  )
  const checked = paragraphs.map((paragraph) => {
    let lines = paragraph.lines ?? []
    if (!lines.length) {
      if (paragraph.text.length > 200) doubts.add('missing-lines')
      return paragraph
    }
    if (lines.filter((l) => !l.bbox).length > lines.length / 2) {
      doubts.add('missing-line-boxes')
    }
    if (
      lines.every((l) => l.bbox) &&
      lines.some((l, i) => i > 0 && (l.bbox?.y ?? 0) < (lines[i - 1].bbox?.y ?? 0) - 0.001)
    ) {
      lines = [...lines].sort(
        (a, b) => (a.bbox?.y ?? 0) - (b.bbox?.y ?? 0) || (a.bbox?.x ?? 0) - (b.bbox?.x ?? 0)
      )
      doubts.add('line-order')
    }
    if (medianHeight) {
      lines = lines.flatMap((line) => {
        if (!line.bbox || line.bbox.height < 1.7 * medianHeight) return [line]
        const parts = Math.min(4, Math.max(2, Math.round(line.bbox.height / medianHeight)))
        doubts.add('merged-lines')
        return splitMergedLine(line, parts)
      })
    }
    if (
      lines.some(
        (l) => l.bbox && (l.bbox.x <= 0.005 || l.bbox.x + l.bbox.width >= 0.995)
      )
    ) {
      doubts.add('edge-clipped')
    }
    const joined = lines.map((l) => l.text).join(' ')
    if (canonChars(joined) !== canonChars(paragraph.text)) {
      const rebuilt = rebuildLineTexts(paragraph, lines)
      if (rebuilt) {
        lines = lines.map((l, i) => ({ ...l, text: rebuilt[i] }))
        doubts.add('lines-rebuilt')
      } else {
        doubts.add('lines-text-mismatch')
      }
    }
    return lines === paragraph.lines ? paragraph : { ...paragraph, lines }
  })
  // Paragraph order is reading order on these one-column pages.
  // Strong box overlap, or a later paragraph whose lines sit
  // above an earlier paragraph's lines, means the OCR geometry
  // has drifted enough that mark heights cannot be trusted.
  const ordered = [...checked].sort((a, b) => a.index - b.index)
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1].bbox
    const curr = ordered[i].bbox
    if (!prev || !curr) continue
    const overlapY =
      Math.min(prev.y + prev.height, curr.y + curr.height) - Math.max(prev.y, curr.y)
    if (overlapY > 0.25 * Math.min(prev.height, curr.height)) {
      doubts.add('paragraph-overlap')
      break
    }
  }
  let previousLineY = Number.NEGATIVE_INFINITY
  for (const paragraph of ordered) {
    for (const line of paragraph.lines ?? []) {
      if (!line.bbox) continue
      if (line.bbox.y + 0.001 < previousLineY) doubts.add('paragraph-overlap')
      previousLineY = Math.max(previousLineY, line.bbox.y)
    }
  }
  return { paragraphs: checked, doubts: [...doubts] }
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
      endpointTopText: asText(a.endpointTopText ?? a.endpoint_top_text) || undefined,
      endpointBottomText:
        asText(a.endpointBottomText ?? a.endpoint_bottom_text) || undefined,
      evidence: asText(a.evidence) || undefined,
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
      const found =
        selectionFromEndpointAnchors(paragraphs, annotation, span) ??
        selectionForVerticalSpan(paragraphs, span)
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
        ? locatedTextSelectionNear(
            paragraphs,
            allText,
            annotation.selectedText,
            annotation.bbox
          )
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
      // Inline "other" objects (circles and in-text brackets) use
      // their box height when selectedText is missing or unlocated.
      const marginLike =
        annotation.kind === 'other' &&
        span &&
        (annotation.side === 'left' || annotation.side === 'right') &&
        span.height > span.width * 1.5
      if (!span) continue
      const found = selectionForVerticalSpan(paragraphs, span)
      if (!found || !found.referenced.length) continue
      segments.push(
        segmentFromVerticalSelection(
          paragraphs,
          found,
          {
            markBbox: annotation.bbox,
            markType:
              annotation.kind === 'other'
                ? marginLike
                  ? 'margin-line'
                  : 'underline'
                : annotation.kind,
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
    const overlappingPassage = annotation.bbox
      ? segments.find(
          (seg) =>
            seg.kind === 'passage' &&
            !seg.continuationOnly &&
            seg.markBbox &&
            verticalOverlap(annotation.bbox!, seg.markBbox) >=
              annotation.bbox!.height * 0.25
        )
      : undefined
    const covered =
      Boolean(overlappingPassage) ||
      (found != null &&
        segments.some((seg) => {
          if (seg.kind !== 'passage' || seg.continuationOnly) return false
          const located = locatedTextSelection(allText, seg.text)
          return located ? rangeOverlapRatio(located, found.selection) >= 0.5 : false
        }))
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
      paragraphIndexes:
        overlappingPassage?.paragraphIndexes ??
        found?.referenced.map((p) => p.index) ??
        [],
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
    const candidateIndex = num(note.candidate)
    const candidateSegment =
      candidateIndex != null &&
      Number.isInteger(candidateIndex) &&
      candidateIndex >= 0 &&
      candidateIndex < fallbackSegments.length
        ? fallbackSegments[candidateIndex]
        : undefined
    let located = locatedTextSelectionNear(
      paragraphs,
      allText,
      quote,
      candidateSegment?.bbox ?? candidateSegment?.markBbox ?? normalizeBBox(note.bbox ?? note.box)
    )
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
    const referenced = referencedParagraphs(paragraphs, located)
    const noteBox = normalizeBBox(note.bbox ?? note.box)
    const referencedBox = unionBBoxes(referenced.map((p) => p.bbox))
    const plausibleNoteBox =
      noteBox &&
      noteBox.width >= 0.04 &&
      (!referencedBox ||
        intersectionArea(noteBox, referencedBox) / Math.max(0.000001, boxArea(noteBox)) >= 0.2)
        ? noteBox
        : null
    const found: VerticalSelection = {
      selection: located,
      referenced,
      bbox:
        selectionLineBBox(paragraphs, located) ??
        estimatedSelectionBBox(paragraphs, located) ??
        plausibleNoteBox,
    }
    if (!found.referenced.length) continue
    const passage = segmentFromVerticalSelection(
      paragraphs,
      found,
      candidateSegment?.kind === 'passage'
        ? {
            markBbox: candidateSegment.markBbox ?? null,
            markType: candidateSegment.markType,
            markSide: candidateSegment.markSide,
            markIndex: candidateSegment.markIndex,
          }
        : { markBbox: null, markType: 'none' },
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
  // does not overlap (unless its verdicts dropped them: a mapped
  // passage can sit in the wrong paragraph, and only the check
  // pass saw that no stroke flanks it), and let an ungrounded
  // verified take repair handwriting marked [illegible].
  const verifiedRanges = segments
    .filter((s) => s.kind === 'passage')
    .map((s) => locatedTextSelection(allText, s.text))
    .filter((r): r is FlankedSelection => r !== null)
  const verifiedTakes = new Set(
    segments
      .filter((s) => s.kind === 'marginalia')
      .map((s) => squash(s.text).toLowerCase())
  )
  // Per-candidate verdicts from the check pass (newer prompt).
  // Stored raw recorded before verdicts existed has none, and
  // then recovery behaves exactly as it did before.
  const droppedCandidates = new Set<number>()
  const verdictsRaw = (raw as Record<string, unknown>).verdicts
  if (Array.isArray(verdictsRaw)) {
    for (const item of verdictsRaw) {
      if (!item || typeof item !== 'object') continue
      const v = item as Record<string, unknown>
      const candidate = num(v.candidate)
      if (
        candidate != null &&
        Number.isInteger(candidate) &&
        candidate >= 0 &&
        candidate < fallbackSegments.length &&
        typeof v.action === 'string' &&
        v.action.toLowerCase() === 'drop'
      ) {
        droppedCandidates.add(candidate)
      }
    }
  }
  const keptFallback: PageSegment[] = []
  for (let segIndex = 0; segIndex < fallbackSegments.length; segIndex++) {
    const seg = fallbackSegments[segIndex]
    if (droppedCandidates.has(segIndex)) continue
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
  // The page-top tail is stitching evidence, not a note, so a
  // drop verdict aimed at notes must not remove it.
  const topCandidate = fallbackSegments.find((s) => s.continuationOnly)
  const hasTopSelection = segments.some(
    (s) => s.kind === 'passage' && s.startsAtFirstLine
  )
  const combined =
    topCandidate && !hasTopSelection ? [topCandidate, ...segments] : segments
  return sortSegmentsByPosition(dedupePassageSegments(combined))
}

function locateSegmentRange(
  paragraphs: readonly ExtractedParagraph[],
  segment: PageSegment
): FlankedSelection | null {
  const allText = paragraphs.map((p) => p.text).join('\n\n')
  const found = allLocatedTextSelections(allText, segment.text)
  if (!found.length) return locatedTextSelection(allText, segment.text)
  if (found.length === 1) return found[0]
  let best = found[0]
  let bestScore = Number.NEGATIVE_INFINITY
  for (const selection of found) {
    const refs = referencedParagraphs(paragraphs, selection).map((p) => p.index)
    let score = refs.some((index) => (segment.paragraphIndexes ?? []).includes(index))
      ? 10
      : 0
    const box =
      selectionLineBBox(paragraphs, selection) ??
      estimatedSelectionBBox(paragraphs, selection)
    if (box && segment.bbox) {
      const smaller = Math.min(boxArea(box), boxArea(segment.bbox))
      if (smaller > 0) score += (intersectionArea(box, segment.bbox) / smaller) * 5
      score -= Math.max(
        0,
        Math.max(
          box.y - (segment.bbox.y + segment.bbox.height),
          segment.bbox.y - (box.y + box.height)
        )
      )
    }
    if (score > bestScore) {
      bestScore = score
      best = selection
    }
  }
  return best
}

function segmentFlankedLineIndexes(
  paragraphs: readonly ExtractedParagraph[],
  segment: PageSegment,
  lines: MappedLine[] = mappedLines(paragraphs)
): { first: number; last: number } | null {
  if (!lines.length) return null
  if (segment.markBbox) {
    const flanked = lines
      .map((line, index) => ({ line, index }))
      .filter(
        ({ line }) => verticalOverlap(line.bbox, segment.markBbox!) >= line.bbox.height * 0.5
      )
      .map(({ index }) => index)
    if (flanked.length) {
      return { first: flanked[0], last: flanked[flanked.length - 1] }
    }
  }
  const range = locateSegmentRange(paragraphs, segment)
  if (!range) return null
  let first = lines.findIndex((line) => line.end > range.start)
  let last = -1
  lines.forEach((line, index) => {
    if (line.start < range.end) last = index
  })
  if (first < 0 || last < first) return null
  const findAnchor = (anchor: string | undefined, near: number): number | null => {
    const phrase = squash(anchor ?? '').toLowerCase()
    if (!phrase) return null
    const candidates: number[] = []
    lines.forEach((line, index) => {
      if (line.text.toLowerCase().includes(phrase)) candidates.push(index)
    })
    if (!candidates.length) return null
    return candidates.sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0]
  }
  first = findAnchor(segment.firstFlankedText, first) ?? first
  last = findAnchor(segment.lastFlankedText, last) ?? last
  return last >= first ? { first, last } : null
}

function segmentQualityDoubts(
  paragraphs: readonly ExtractedParagraph[],
  annotations: readonly ExtractedAnnotation[],
  built: readonly PageSegment[],
  finalSegments: readonly PageSegment[]
): string[] {
  const doubts = new Set<string>()
  const paragraphByIndex = new Map(paragraphs.map((p) => [p.index, p]))
  if (
    finalSegments.some(
      (segment) => segment.kind === 'marginalia' && /\[illegible\]/i.test(segment.text)
    )
  ) {
    doubts.add('handwriting-illegible')
  }

  for (const segment of finalSegments) {
    if (segment.kind !== 'passage' || segment.continuationOnly || !segment.bbox) continue
    if (segment.text.length > 40 && segment.bbox.width < 0.04) {
      doubts.add('bad-selection-box')
      continue
    }
    const referencedBox = unionBBoxes(
      (segment.paragraphIndexes ?? [])
        .map((index) => paragraphByIndex.get(index)?.bbox ?? null)
    )
    if (
      referencedBox &&
      boxArea(segment.bbox) > 0 &&
      intersectionArea(segment.bbox, referencedBox) / boxArea(segment.bbox) < 0.2
    ) {
      doubts.add('bad-selection-box')
    }
  }

  const ranges = finalSegments
    .filter((segment) => segment.kind === 'passage' && !segment.continuationOnly)
    .map((segment) => locateSegmentRange(paragraphs, segment))
    .filter((range): range is FlankedSelection => range !== null)
  for (let i = 0; i < ranges.length; i++) {
    for (let j = i + 1; j < ranges.length; j++) {
      const shorter = Math.min(
        ranges[i].end - ranges[i].start,
        ranges[j].end - ranges[j].start
      )
      if (shorter >= 40 && rangeOverlapRatio(ranges[i], ranges[j]) >= 0.8) {
        doubts.add('overlapping-passages')
      }
    }
  }

  const lines = mappedLines(paragraphs)
  const findAnchorLine = (anchor: string | undefined, near: number): number | null => {
    const phrase = squash(anchor ?? '').toLowerCase()
    if (!phrase) return null
    const candidates: number[] = []
    lines.forEach((line, index) => {
      const text = line.text.toLowerCase()
      if (text.startsWith(phrase) || text.includes(phrase)) candidates.push(index)
    })
    if (!candidates.length) return null
    return candidates.sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0]
  }
  for (const annotation of annotations) {
    if (!annotation.bbox && annotation.kind !== 'underline') {
      doubts.add('missing-annotation-geometry')
    }
    if (
      (annotation.kind === 'margin-bracket' || annotation.kind === 'margin-line') &&
      lines.length
    ) {
      const span = annotationSpan(annotation)
      if (span) {
        const spanIndexes = lines
          .map((line, index) => ({ line, index }))
          .filter(({ line }) => verticalOverlap(line.bbox, span) >= line.bbox.height * 0.5)
          .map(({ index }) => index)
        if (spanIndexes.length) {
          const first = spanIndexes[0]
          const last = spanIndexes[spanIndexes.length - 1]
          const top = findAnchorLine(annotation.endpointTopText, first)
          const bottom = findAnchorLine(annotation.endpointBottomText, last)
          if (
            (top != null && Math.abs(top - first) > 1) ||
            (bottom != null && Math.abs(bottom - last) > 1)
          ) {
            doubts.add('endpoint-anchor-conflict')
          }
        }
      }
    }

    const represented = [...built, ...finalSegments].some((segment) => {
      if (segment.markIndex === annotation.index) return true
      if (
        annotation.bbox &&
        segment.markBbox &&
        overlapOfSmaller(segment.markBbox, annotation.bbox) >= 0.35
      ) {
        return true
      }
      if (annotation.kind === 'handwriting') {
        return segment.kind === 'marginalia' && segment.text === annotation.text
      }
      const span = annotationSpan(annotation)
      return Boolean(
        span &&
          segment.kind === 'passage' &&
          segment.bbox &&
          verticalOverlap(segment.bbox, span) >= span.height * 0.5
      )
    })
    if (!represented) doubts.add('unmapped-annotation')
  }
  return [...doubts]
}

export interface ScanCropCheck {
  candidate: number
  strokeVisible: boolean
  startDeltaLines: number
  endDeltaLines: number
  confidence?: string
}

function asCropChecks(raw: unknown): Map<number, ScanCropCheck> {
  const checks = new Map<number, ScanCropCheck>()
  if (!Array.isArray(raw)) return checks
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const check = item as Record<string, unknown>
    const candidate = num(check.candidate)
    if (candidate == null || !Number.isInteger(candidate) || candidate < 0) continue
    const clampDelta = (value: unknown) => {
      const parsed = num(value)
      return parsed == null ? 0 : Math.max(-3, Math.min(3, Math.round(parsed)))
    }
    checks.set(candidate, {
      candidate,
      strokeVisible: check.strokeVisible !== false,
      startDeltaLines: clampDelta(check.startDeltaLines),
      endDeltaLines: clampDelta(check.endDeltaLines),
      confidence: typeof check.confidence === 'string' ? check.confidence : undefined,
    })
  }
  return checks
}

// Stored per-candidate crop verdicts are applied by line geometry.
// The model never supplies replacement quote text here: code cuts
// the OCR range, snaps it to sentences, and derives the crop box.
export function applyCropChecks(
  paragraphsIn: readonly ExtractedParagraph[],
  segments: readonly PageSegment[],
  rawChecks: unknown
): { segments: PageSegment[]; doubts: string[] } {
  const paragraphs = [...paragraphsIn].sort((a, b) => a.index - b.index)
  const checks = asCropChecks(rawChecks)
  const doubts = new Set<string>()
  const lines = mappedLines(paragraphs)
  const out: PageSegment[] = []

  segments.forEach((segment, candidate) => {
    if (segment.kind !== 'passage' || segment.continuationOnly) {
      out.push(segment)
      return
    }
    const check = checks.get(candidate)
    if (!check) {
      doubts.add('missing-crop-check')
      out.push(segment)
      return
    }
    if (check.confidence && check.confidence.toLowerCase() !== 'high') {
      doubts.add('crop-check-uncertain')
      out.push(segment)
      return
    }
    if (!check.strokeVisible) {
      doubts.add('crop-check-dropped-candidate')
      return
    }
    if (check.startDeltaLines === 0 && check.endDeltaLines === 0) {
      out.push(segment)
      return
    }
    const range = locateSegmentRange(paragraphs, segment)
    if (!range || !lines.length) {
      doubts.add('crop-check-unapplied')
      out.push(segment)
      return
    }
    const flanked = segmentFlankedLineIndexes(paragraphs, segment, lines)
    const firstLine = flanked?.first ?? -1
    const lastLine = flanked?.last ?? -1
    if (firstLine < 0 || lastLine < firstLine) {
      doubts.add('crop-check-unapplied')
      out.push(segment)
      return
    }
    const newFirst = Math.max(0, Math.min(lines.length - 1, firstLine + check.startDeltaLines))
    const newLast = Math.max(
      newFirst,
      Math.min(lines.length - 1, lastLine + check.endDeltaLines)
    )
    const selection = snapRangeToSentences(
      range.source,
      lines[newFirst].start,
      lines[newLast].end
    )
    if (!selection) {
      doubts.add('crop-check-unapplied')
      out.push(segment)
      return
    }
    const firstWords = lines[newFirst].text.split(' ').filter(Boolean).slice(0, 5).join(' ')
    const lastWords = lines[newLast].text.split(' ').filter(Boolean).slice(-5).join(' ')
    const found: VerticalSelection = {
      selection,
      referenced: referencedParagraphs(paragraphs, selection),
      bbox:
        selectionLineBBox(paragraphs, selection) ??
        estimatedSelectionBBox(paragraphs, selection),
      firstFlankedText: firstWords || undefined,
      lastFlankedText: lastWords || undefined,
    }
    out.push(
      segmentFromVerticalSelection(
        paragraphs,
        found,
        {
          markBbox: segment.markBbox ?? null,
          markType: segment.markType,
          markSide: segment.markSide,
          markIndex: segment.markIndex,
        },
        { pageSource: true }
      )
    )
  })
  return {
    segments: sortSegmentsByPosition(dedupePassageSegments(out)),
    doubts: [...doubts],
  }
}

export function normalizeExtraction(raw: unknown): NormalizedExtraction {
  const empty: NormalizedExtraction = { pageLabel: null, segments: [] }
  if (!raw || typeof raw !== 'object') return empty
  const r = raw as Record<string, unknown>
  const checkedParagraphs = validateParagraphLines(asParagraphs(r.paragraphs))
  const paragraphs = checkedParagraphs.paragraphs
  const doubts = [...checkedParagraphs.doubts]
  if (typeof r.verificationError === 'string' && r.verificationError.trim()) {
    doubts.push('verification-failed')
  }
  const model = asText(r.model) || undefined
  const pipeline = asText(r.pipeline) || undefined
  const withDoubts = () => (doubts.length ? { doubts: [...new Set(doubts)] } : {})
  const paragraphByIndex = new Map(paragraphs.map((p) => [p.index, p]))
  // Annotation-first raw has no model-chosen segments. Stored
  // pre-redesign raw has segments and takes the legacy path below.
  if (Array.isArray(r.annotations) && !Array.isArray(r.segments)) {
    const annotations = mergeAnnotationLists([
      asAnnotations(r.annotations),
    ]) as ExtractedAnnotation[]
    const built = buildSegmentsFromAnnotations(annotations, paragraphs)
    const cropChecked = Array.isArray(r.cropChecks)
      ? applyCropChecks(paragraphs, built, r.cropChecks)
      : null
    if (cropChecked) doubts.push(...cropChecked.doubts)
    const verified =
      !cropChecked && r.verification != null
        ? normalizeVerifiedNotes(r.verification, paragraphs, built)
        : null
    const finalSegments = cropChecked?.segments ?? verified ?? built
    // A check pass that dropped a geometry passage no verified
    // note covers, or added a note no geometry passage covers,
    // disagreed with the measured marks about what is selected.
    // Surface that as a doubt so the cascade can escalate the
    // page: the worst small-model failures are confident swaps.
    // Routine drops (strip duplicates, page-top tails whose text
    // a kept note already covers) do not count.
    if (verified && r.verification && typeof r.verification === 'object') {
      const v = r.verification as Record<string, unknown>
      const head = (t: string) => squash(t).slice(0, 60)
      const builtPassages = built.filter((s) => s.kind === 'passage')
      const verifiedTexts = verified
        .filter((s) => s.kind === 'passage')
        .map((s) => squash(s.text))
      const builtTexts = builtPassages.map((s) => squash(s.text))
      const covered = (text: string, pool: string[]) =>
        pool.some((p) => p.includes(head(text)) || text.length > 0 && squash(text).includes(head(p)))
      const droppedUncovered =
        Array.isArray(v.verdicts) &&
        v.verdicts.some((item) => {
          if (!item || typeof item !== 'object') return false
          const rec = item as Record<string, unknown>
          if (String(rec.action).toLowerCase() !== 'drop') return false
          const idx = num(rec.candidate)
          const seg = idx != null ? built[idx] : undefined
          return (
            seg?.kind === 'passage' && !covered(seg.text, verifiedTexts)
          )
        })
      const addedUncovered =
        Array.isArray(v.notes) &&
        v.notes.some((item) => {
          if (!item || typeof item !== 'object') return false
          const rec = item as Record<string, unknown>
          if (!('candidate' in rec) || rec.candidate != null) return false
          const quote = typeof rec.quote === 'string' ? rec.quote : ''
          return quote.length > 0 && !covered(quote, builtTexts)
        })
      const noteCandidates = Array.isArray(v.notes)
        ? v.notes.flatMap((item) => {
            if (!item || typeof item !== 'object') return []
            const candidate = num((item as Record<string, unknown>).candidate)
            return candidate != null && Number.isInteger(candidate) ? [candidate] : []
          })
        : []
      const duplicateCandidate = new Set(noteCandidates).size !== noteCandidates.length
      const candidateMismatch =
        Array.isArray(v.notes) &&
        v.notes.some((item) => {
          if (!item || typeof item !== 'object') return false
          const rec = item as Record<string, unknown>
          const candidate = num(rec.candidate)
          const seg = candidate != null ? built[candidate] : undefined
          const quote = typeof rec.quote === 'string' ? rec.quote : ''
          return seg?.kind === 'passage' && quote.length > 0 && !covered(quote, [seg.text])
        })
      const incompleteVerdicts =
        Array.isArray(v.verdicts) && v.verdicts.length !== built.length
      if (
        droppedUncovered ||
        addedUncovered ||
        duplicateCandidate ||
        candidateMismatch ||
        incompleteVerdicts
      ) {
        doubts.push('verification-overrode-geometry')
      }
      // The check pass rating its own note below high is the
      // clearest "unsure" signal available; medium counts, since
      // models almost never volunteer low.
      const unsure =
        Array.isArray(v.notes) &&
        v.notes.some((item) => {
          if (!item || typeof item !== 'object') return false
          const c = (item as Record<string, unknown>).confidence
          return typeof c === 'string' && c.toLowerCase() !== 'high'
        })
      if (unsure) doubts.push('verification-low-confidence')
    }
    // Crowded pages (several mark kinds, repeated highlighting)
    // are where small models mix strokes up, whatever the check
    // pass decided. Flag them for the stronger model too.
    {
      const kinds = new Set(annotations.map((a) => a.kind))
      const highlights = annotations.filter((a) => a.kind === 'highlight').length
      if (kinds.size >= 3 || highlights >= 2) doubts.push('complex-page')
    }
    doubts.push(...segmentQualityDoubts(paragraphs, annotations, built, finalSegments))
    return {
      pageLabel: asLabel(r.pageLabel ?? r.pageNumber ?? r.page),
      paragraphs,
      annotations,
      segments: finalSegments,
      ...(model ? { model } : {}),
      ...(pipeline ? { pipeline } : {}),
      ...withDoubts(),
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
    ...(model ? { model } : {}),
    ...(pipeline ? { pipeline } : {}),
    ...withDoubts(),
  }
}

export type PageExtractor = (
  imagePath: string,
  options?: ScanExtractionOptions
) => Promise<NormalizedExtraction>

// Every live scan pass uses SCAN_MODEL at high detail. On the
// hard-page gate that matched original detail (24/26 segments,
// 26/26 covered) at about a tenth of the input tokens. Faint
// gutter pencil and one-line endpoint judgment remain the risk
// that downscaling can discard, so eval arms can still request
// original detail through ScanExtractionOptions.
async function visionResponsesJson(
  prompt: string,
  imageDataUri: string,
  label: string,
  maxOutputTokens: number,
  target: VisionTarget,
  reasoningEffort: 'low' | 'medium' = SCAN_REASONING_EFFORT
): Promise<Record<string, unknown>> {
  // One retry is for a malformed or truncated JSON reply only.
  // Provider/network failures already have SDK retries and should
  // not multiply spend here.
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await target.client.responses.create({
      model: target.model,
      reasoning: { effort: reasoningEffort },
      max_output_tokens: maxOutputTokens,
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: prompt },
            {
              type: 'input_image',
              image_url: imageDataUri,
              // The installed SDK types predate original detail;
              // the API accepts it for this model when an eval
              // arm requests it.
              detail: target.detail as unknown as 'high',
            },
          ],
        },
      ],
    })
    const usage = (
      response as { usage?: { input_tokens?: number; output_tokens?: number } }
    ).usage
    if (usage) {
      console.log(
        `scan ${label}: model=${target.model} input=${usage.input_tokens ?? '?'} output=${usage.output_tokens ?? '?'}`
      )
    }
    const content = response.output_text ?? ''
    let parsed: unknown
    try {
      try {
        parsed = JSON.parse(content)
      } catch {
        const start = content.indexOf('{')
        const end = content.lastIndexOf('}')
        if (start < 0 || end <= start) throw new SyntaxError('no JSON object')
        parsed = JSON.parse(content.slice(start, end + 1))
      }
    } catch {
      if (attempt === 0) continue
      throw new Error(`Scan ${label} did not return valid JSON`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (attempt === 0) continue
      throw new Error(`Scan ${label} did not return a JSON object`)
    }
    return parsed as Record<string, unknown>
  }
  throw new Error(`Scan ${label} did not return valid JSON`)
}

// --- Margin-strip annotation boost (opt-in targets) ----------------
// A faint stroke in a gutter is a few pixels across in a whole-page
// view. Targets that opt in also inventory the left and right
// margin strips at full size, and code remaps those boxes back
// onto the whole-photo grid and drops duplicate strokes, so the
// model only has to see marks, not keep global coordinates exact.
export interface MarginStrip {
  side: 'left' | 'right'
  /** Left edge of the strip as a 0–1 fraction of photo width. */
  x: number
  /** Strip width as a 0–1 fraction of photo width. */
  w: number
}

const STRIP_BOX_KEYS = ['bbox', 'box', 'textBbox', 'markBbox'] as const

function remapStripBox(box: Record<string, unknown>, strip: MarginStrip): Record<string, unknown> {
  const x = num(box.x)
  const width = num(box.width)
  if (x == null || width == null) return box
  const toFrac = (v: number) => (v > 1.5 ? v / 1000 : v)
  const fromFrac = (v: number, like: number) => (like > 1.5 ? Math.round(v * 1000) : v)
  return {
    ...box,
    x: fromFrac(strip.x + toFrac(x) * strip.w, x),
    width: fromFrac(toFrac(width) * strip.w, width),
  }
}

export function remapStripAnnotations(
  rawAnnotations: unknown[],
  strip: MarginStrip
): Record<string, unknown>[] {
  return rawAnnotations.map((item) => {
    if (!item || typeof item !== 'object') return item as Record<string, unknown>
    const a = { ...(item as Record<string, unknown>) }
    for (const key of STRIP_BOX_KEYS) {
      const box = a[key]
      if (box && typeof box === 'object' && !Array.isArray(box)) {
        a[key] = remapStripBox(box as Record<string, unknown>, strip)
      }
    }
    // Left/right inside a strip says nothing about the text block,
    // so the whole-photo side must come from the whole-page pass.
    a.side = undefined
    a.markSide = undefined
    return a
  })
}

function rawAnnotationBox(item: unknown): BBox | null {
  if (!item || typeof item !== 'object') return null
  const a = item as Record<string, unknown>
  return normalizeBBox(a.bbox ?? a.box ?? a.markBbox ?? a.textBbox)
}

export function mergeAnnotationLists(lists: unknown[][]): unknown[] {
  const kept: unknown[] = []
  const keptKeys: Array<{
    kind: string | undefined
    box: BBox
    text?: string
    selectedText?: string
    keptIndex: number
  }> = []
  for (const item of lists.flat()) {
    const a =
      item && typeof item === 'object' ? (item as Record<string, unknown>) : null
    const rawKind = a ? asAnnotationKind(a.kind ?? a.type ?? a.markType ?? a.mark_type) : undefined
    // The same stroke is often named bracket by one pass and line
    // by another; for duplicate detection they are one kind.
    const kind =
      rawKind === 'margin-bracket' || rawKind === 'margin-line'
        ? 'margin-stroke'
        : rawKind
    const text = a ? squash(asText(a.text)).toLowerCase() || undefined : undefined
    const selectedText = a
      ? squash(asText(a.selectedText ?? a.selected_text)).toLowerCase() || undefined
      : undefined
    const box = rawAnnotationBox(item)
    if (kind && box) {
      const duplicateKey = keptKeys.find((k) => {
        if (k.kind !== kind) return false
        const overlapY =
          Math.min(k.box.y + k.box.height, box.y + box.height) -
          Math.max(k.box.y, box.y)
        const overlapX =
          Math.min(k.box.x + k.box.width, box.x + box.width) -
          Math.max(k.box.x, box.x)
        if (overlapX <= 0 || overlapY <= 0) return false
        // Strip and whole-page passes can place the same short
        // handwritten mark a few lines apart. Identical text in
        // overlapping boxes is the same marginalium, not two takes.
        if (kind === 'handwriting' && text && k.text === text) return true
        // A strip can report only a clipped fragment of the same
        // underline the whole page reported in full.
        if (
          (kind === 'underline' || kind === 'highlight' || kind === 'other') &&
          selectedText &&
          k.selectedText &&
          Math.min(selectedText.length, k.selectedText.length) >= 8 &&
          (selectedText.includes(k.selectedText) || k.selectedText.includes(selectedText))
        ) {
          return true
        }
        return overlapY >= 0.6 * Math.min(k.box.height, box.height)
      })
      if (duplicateKey) {
        if (
          selectedText &&
          duplicateKey.selectedText &&
          selectedText.length > duplicateKey.selectedText.length
        ) {
          kept[duplicateKey.keptIndex] = item
          duplicateKey.box = box
          duplicateKey.selectedText = selectedText
          duplicateKey.text = text
        }
        continue
      }
      keptKeys.push({ kind, box, text, selectedText, keptIndex: kept.length })
    }
    kept.push(item)
  }
  return kept
}

const MARGIN_STRIPS: MarginStrip[] = [
  { side: 'left', x: 0, w: 0.35 },
  { side: 'right', x: 0.65, w: 0.35 },
]

async function marginStripDataUris(
  imagePath: string
): Promise<Array<{ strip: MarginStrip; dataUri: string }>> {
  const oriented = await sharp(imagePath).rotate().toBuffer()
  const meta = await sharp(oriented).metadata()
  if (!meta.width || !meta.height) throw new Error('no image dimensions')
  const out: Array<{ strip: MarginStrip; dataUri: string }> = []
  for (const strip of MARGIN_STRIPS) {
    const left = Math.floor(strip.x * meta.width)
    const width = Math.min(meta.width - left, Math.ceil(strip.w * meta.width))
    const buffer = await sharp(oriented)
      .extract({ left, top: 0, width, height: meta.height })
      .jpeg()
      .toBuffer()
    out.push({ strip, dataUri: `data:image/jpeg;base64,${buffer.toString('base64')}` })
  }
  return out
}

// --- Focused crops ---------------------------------------------------
// Guarded stages re-check one paragraph, mark, handwritten note, or
// folio at a time. Crops are in displayed coordinates, so EXIF
// rotation is baked in before any box is measured.
async function orientedImage(imagePath: string): Promise<{
  buffer: Buffer
  width: number
  height: number
}> {
  const buffer = await sharp(imagePath).rotate().toBuffer()
  const meta = await sharp(buffer).metadata()
  if (!meta.width || !meta.height) throw new Error('no image dimensions')
  return { buffer, width: meta.width, height: meta.height }
}

function clampCropBox(box: BBox, padX = 0.02, padY = 0.02): BBox {
  const x = clamp01(box.x - padX)
  const y = clamp01(box.y - padY)
  const right = clamp01(box.x + box.width + padX)
  const bottom = clamp01(box.y + box.height + padY)
  return {
    x: round6(x),
    y: round6(y),
    width: round6(Math.max(0.005, right - x)),
    height: round6(Math.max(0.005, bottom - y)),
  }
}

async function cropBuffer(imagePath: string, box: BBox): Promise<Buffer> {
  const { buffer, width, height } = await orientedImage(imagePath)
  const left = Math.max(0, Math.floor(box.x * width))
  const top = Math.max(0, Math.floor(box.y * height))
  const cropWidth = Math.min(width - left, Math.max(1, Math.ceil(box.width * width)))
  const cropHeight = Math.min(height - top, Math.max(1, Math.ceil(box.height * height)))
  return sharp(buffer)
    .extract({ left, top, width: cropWidth, height: cropHeight })
    .jpeg()
    .toBuffer()
}

async function cropDataUri(imagePath: string, box: BBox): Promise<string> {
  const buffer = await cropBuffer(imagePath, box)
  return `data:image/jpeg;base64,${buffer.toString('base64')}`
}

async function stackedCropDataUri(imagePath: string, boxes: BBox[]): Promise<string> {
  const buffers: Buffer[] = []
  for (const box of boxes) buffers.push(await cropBuffer(imagePath, box))
  const metas = await Promise.all(buffers.map((buffer) => sharp(buffer).metadata()))
  const width = Math.max(...metas.map((meta) => meta.width ?? 0))
  const separator = 12
  const height =
    metas.reduce((sum, meta) => sum + (meta.height ?? 0), 0) +
    separator * Math.max(0, buffers.length - 1)
  let top = 0
  const composite = buffers.map((input, index) => {
    const item = { input, left: 0, top }
    top += (metas[index].height ?? 0) + separator
    return item
  })
  const buffer = await sharp({
    create: { width, height, channels: 3, background: { r: 255, g: 255, b: 255 } },
  })
    .composite(composite)
    .jpeg()
    .toBuffer()
  return `data:image/jpeg;base64,${buffer.toString('base64')}`
}

function remapCropBox(rawBox: unknown, crop: BBox): Record<string, number> | undefined {
  const box = normalizeBBox(rawBox)
  if (!box) return undefined
  return {
    x: Math.round((crop.x + box.x * crop.width) * 1000),
    y: Math.round((crop.y + box.y * crop.height) * 1000),
    width: Math.round(box.width * crop.width * 1000),
    height: Math.round(box.height * crop.height * 1000),
  }
}

function remapRawParagraph(raw: unknown, crop: BBox): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const paragraph = { ...(raw as Record<string, unknown>) }
  paragraph.textBbox = remapCropBox(
    paragraph.textBbox ?? paragraph.bbox ?? paragraph.box,
    crop
  )
  if (Array.isArray(paragraph.lines)) {
    paragraph.lines = paragraph.lines.map((line) => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return line
      const item = { ...(line as Record<string, unknown>) }
      item.textBbox = remapCropBox(item.textBbox ?? item.bbox ?? item.box, crop)
      return item
    })
  }
  return paragraph
}

async function candidateCropDataUri(
  imagePath: string,
  segment: PageSegment
): Promise<string | null> {
  const union = unionBBoxes([segment.bbox, segment.markBbox ?? null])
  if (!union) return null
  const region = clampCropBox({ x: 0, y: union.y, width: 1, height: union.height }, 0, 0.035)
  if (region.height <= 0.38) return cropDataUri(imagePath, region)
  const top: BBox = { x: 0, y: region.y, width: 1, height: 0.18 }
  const bottom: BBox = {
    x: 0,
    y: Math.max(region.y, region.y + region.height - 0.18),
    width: 1,
    height: 0.18,
  }
  return stackedCropDataUri(imagePath, [top, bottom])
}

const STRIP_PROMPT_PREFIX =
  'This image is a full-height vertical strip cropped from one side of a page photo. Use the 0-1000 grid over THIS strip image. '

async function annotatePage(
  imagePath: string,
  imageDataUri: string,
  target: VisionTarget,
  feedback?: string
): Promise<Record<string, unknown>> {
  const whole = visionResponsesJson(
    withUserFeedback(SCAN_ANNOTATION_PROMPT, feedback),
    imageDataUri,
    'annotation detection',
    8000,
    target
  )
  if (!target.marginCrops) return whole
  let strips: Array<{ strip: MarginStrip; dataUri: string }> = []
  try {
    strips = await marginStripDataUris(imagePath)
  } catch (err) {
    console.error(
      'scan margin strips failed',
      err instanceof Error ? err.message : err
    )
  }
  const [wholeRaw, ...stripLists] = await Promise.all([
    whole,
    ...strips.map(({ strip, dataUri }) =>
      visionResponsesJson(
        withUserFeedback(STRIP_PROMPT_PREFIX + SCAN_ANNOTATION_PROMPT, feedback),
        dataUri,
        `annotation ${strip.side} strip`,
        8000,
        target
      )
        .then((r) =>
          Array.isArray(r.annotations) ? remapStripAnnotations(r.annotations, strip) : []
        )
        .catch((err) => {
          console.error(
            `scan annotation ${strip.side} strip failed`,
            err instanceof Error ? err.message : err
          )
          return [] as Record<string, unknown>[]
        })
    ),
  ])
  if (!Array.isArray(wholeRaw.annotations) || !stripLists.some((l) => l.length)) {
    return wholeRaw
  }
  return {
    ...wholeRaw,
    annotations: mergeAnnotationLists([wholeRaw.annotations, ...stripLists]),
  }
}

export function scanCandidateCropPrompt(
  segment: PageSegment,
  nearbyLines: readonly string[],
  feedback?: string
): string {
  const prompt = [
    'You are checking one candidate note in a full-width crop from one annotated book page. The crop may show the whole candidate region, or two stacked endpoint crops where the top part shows the beginning and the bottom part shows the end.',
    'Find the pen or pencil stroke, underline, highlight, in-text bracket or circle, or handwriting that selects this candidate. It must sit beside or around the candidate\'s own printed lines, not only beside the paragraph above or below.',
    'Compare the visible mark endpoints with the first and last flanked printed lines named below, before any widening to whole sentences. startDeltaLines is negative when the mark begins above the first flanked line, positive when it begins below that line, and 0 when it begins at that line. endDeltaLines is positive when the mark ends below the last flanked line, negative when it ends above that line, and 0 when it ends at that line. Use only -3 through 3.',
    'Reply with one JSON object only: {"strokeVisible": bool, "startDeltaLines": int, "endDeltaLines": int, "confidence": "high"|"medium"|"low"}. Use high only when both endpoints are clearly visible. Do not rewrite the quote.',
    '',
    `Candidate mark: ${segment.markType ?? 'unknown'} ${segment.markSide ?? ''}`.trim(),
    `First quoted line anchor: ${segment.firstFlankedText ?? '(none)'}`,
    `Last quoted line anchor: ${segment.lastFlankedText ?? '(none)'}`,
    `Candidate quote: ${segment.text.slice(0, 600)}`,
    '',
    'Nearby OCR lines:',
    nearbyLines.length ? nearbyLines.join('\n') : '(none)',
  ].join('\n')
  return withUserFeedback(prompt, feedback)
}

export function scanParagraphCropPrompt(index: number, feedback?: string): string {
  const prompt = [
    'You are transcribing one printed paragraph in this crop from a photographed book page. Ignore pen and pencil marks and handwriting. Do not decide what the reader selected.',
    'Reply with one JSON object only: {"paragraph": {"index": int, "text": string, "textBbox": {"x": int, "y": int, "width": int, "height": int}, "lines": [{"text": string, "textBbox": {"x": int, "y": int, "width": int, "height": int}}], "startsMidParagraph": bool, "endsMidParagraph": bool}}.',
    `Use index ${index}. Coordinates are on a 0-1000 grid over THIS crop. Split text into its physical printed lines in order. Joining the line texts with spaces must reproduce text exactly. Copy clipped fragments as fragments and never complete missing words from memory.`,
  ].join('\n')
  return withUserFeedback(prompt, feedback)
}

export const SCAN_HANDWRITING_CROP_PROMPT = [
  'Transcribe only the handwriting in this crop from an annotated book page. Ignore printed text and margin strokes.',
  'Read letter by letter. Use [illegible] only for a word whose letters truly cannot be made out. Two short parallel strokes with dots beneath them are "!!"; the same strokes without dots are not handwriting.',
  'Reply with one JSON object only: {"text": string, "confidence": "high"|"medium"|"low"}.',
].join('\n')

export const SCAN_FOLIO_CROP_PROMPT = [
  'This image stacks the top and bottom strips of one photographed book page. Find the printed page number or folio on the page itself. Ignore running heads, chapter numbers in the text, and numbers inside quotations.',
  'Reply with one JSON object only: {"pageLabel": string|null}. Copy the folio exactly as printed, or use null when no folio is visible.',
].join('\n')

const sameVisionTarget = (a: VisionTarget, b: VisionTarget): boolean =>
  a.model === b.model && a.client === b.client

function paragraphRereadScore(raw: unknown): number {
  const paragraphs = asParagraphs([raw])
  if (!paragraphs.length) return 99
  const checked = validateParagraphLines(paragraphs)
  const standing = checked.doubts.filter(
    (doubt) => doubt !== 'lines-rebuilt' && doubt !== 'line-order'
  )
  return standing.length + (paragraphs[0].bbox ? 0 : 2)
}

function doubtedRawParagraphPositions(rawParagraphs: unknown[]): number[] {
  const parsedAll = asParagraphs(rawParagraphs)
  const medianHeight = medianOf(
    parsedAll
      .flatMap((paragraph) => paragraph.lines ?? [])
      .map((line) => line.bbox?.height ?? 0)
      .filter((height) => height > 0)
  )
  const positions: number[] = []
  rawParagraphs.forEach((raw, position) => {
    const paragraph = asParagraphs([raw])[0]
    if (!paragraph?.bbox) return
    const lines = paragraph.lines ?? []
    let doubted = false
    if (!lines.length && paragraph.text.length > 200) doubted = true
    if (lines.length && lines.filter((line) => !line.bbox).length > lines.length / 2) {
      doubted = true
    }
    if (lines.some((line) => line.bbox && (line.bbox.x <= 0.005 || line.bbox.x + line.bbox.width >= 0.995))) {
      doubted = true
    }
    if (
      medianHeight &&
      lines.some((line) => line.bbox && line.bbox.height >= 1.7 * medianHeight)
    ) {
      doubted = true
    }
    if (
      lines.length &&
      canonChars(lines.map((line) => line.text).join(' ')) !== canonChars(paragraph.text) &&
      !rebuildLineTexts(paragraph, lines)
    ) {
      doubted = true
    }
    if (doubted) positions.push(position)
  })
  return positions
}

async function rereadDoubtedParagraphs(
  imagePath: string,
  rawParagraphs: unknown[],
  target: VisionTarget,
  strongTarget: VisionTarget | undefined,
  feedback?: string
): Promise<unknown[]> {
  const out = [...rawParagraphs]
  const positions = doubtedRawParagraphPositions(rawParagraphs).slice(0, 4)
  for (const position of positions) {
    const oldRaw = out[position]
    const oldParagraph = asParagraphs([oldRaw])[0]
    if (!oldParagraph?.bbox) continue
    const crop = clampCropBox(oldParagraph.bbox, 0.03, 0.015)
    let bestRaw = oldRaw
    let bestScore = paragraphRereadScore(oldRaw)
    const targets = [target]
    if (strongTarget && !sameVisionTarget(target, strongTarget)) targets.push(strongTarget)
    for (const currentTarget of targets) {
      try {
        const dataUri = await cropDataUri(imagePath, crop)
        const reply = await visionResponsesJson(
          scanParagraphCropPrompt(oldParagraph.index, feedback),
          dataUri,
          `paragraph ${oldParagraph.index} crop reread`,
          8000,
          currentTarget
        )
        const candidateRaw = remapRawParagraph(
          reply.paragraph ?? (Array.isArray(reply.paragraphs) ? reply.paragraphs[0] : null),
          crop
        )
        if (!candidateRaw) continue
        candidateRaw.index = oldParagraph.index
        const score = paragraphRereadScore(candidateRaw)
        if (score < bestScore) {
          bestRaw = candidateRaw
          bestScore = score
        }
        if (bestScore === 0) break
      } catch (err) {
        console.error(
          'scan paragraph crop reread failed',
          err instanceof Error ? err.message : err
        )
      }
    }
    out[position] = bestRaw
  }
  return out
}

async function rereadHandwritingAnnotations(
  imagePath: string,
  rawAnnotations: unknown[],
  target: VisionTarget,
  strongTarget: VisionTarget | undefined,
  feedback?: string
): Promise<unknown[]> {
  const out = rawAnnotations.map((item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? { ...(item as Record<string, unknown>) }
      : item
  )
  const illegibleCount = (text: string) => (text.match(/\[illegible\]/gi) ?? []).length
  let checked = 0
  for (const item of out) {
    if (checked >= 8) break
    const annotation = asAnnotations([item])[0]
    if (!annotation || annotation.kind !== 'handwriting' || !annotation.bbox) continue
    const oldText = annotation.text ?? ''
    const oldWeak = !oldText || illegibleCount(oldText) > 0
    const hasStrong = Boolean(
      strongTarget && !sameVisionTarget(target, strongTarget)
    )
    // A same-model crop reread is not evidence enough to replace
    // a clean whole-page handwriting reading. It is used for weak
    // readings, or as a disagreement check before strong review.
    if (!oldWeak && !hasStrong) continue
    checked++
    const readWith = async (
      currentTarget: VisionTarget
    ): Promise<{ text: string; confidence?: string } | null> => {
      try {
        const dataUri = await cropDataUri(
          imagePath,
          clampCropBox(annotation.bbox!, 0.05, 0.04)
        )
        const reply = await visionResponsesJson(
          withUserFeedback(SCAN_HANDWRITING_CROP_PROMPT, feedback),
          dataUri,
          'handwriting crop reread',
          4000,
          currentTarget,
          'low'
        )
        return {
          text: asText(reply.text),
          confidence: typeof reply.confidence === 'string' ? reply.confidence : undefined,
        }
      } catch (err) {
        console.error(
          'scan handwriting crop reread failed',
          err instanceof Error ? err.message : err
        )
        return null
      }
    }
    const primary = await readWith(target)
    let chosen = primary
    let chosenFromStrong = false
    const needsStrong =
      hasStrong &&
      (!primary?.text ||
        illegibleCount(primary.text) > 0 ||
        primary.confidence?.toLowerCase() !== 'high' ||
        (!oldWeak &&
          squash(primary.text).toLowerCase() !== squash(oldText).toLowerCase()))
    if (needsStrong) {
      const strong = await readWith(strongTarget!)
      if (
        strong?.text &&
        (!primary?.text || illegibleCount(strong.text) <= illegibleCount(primary.text))
      ) {
        chosen = strong
        chosenFromStrong = true
      }
    }
    if (
      chosen?.text &&
      (oldWeak
        ? illegibleCount(chosen.text) <= illegibleCount(oldText)
        : chosenFromStrong && chosen.confidence?.toLowerCase() === 'high') &&
      item &&
      typeof item === 'object' &&
      !Array.isArray(item)
    ) {
      ;(item as Record<string, unknown>).text = chosen.text
    }
  }
  return out
}

async function readFolioLabel(
  imagePath: string,
  target: VisionTarget,
  strongTarget: VisionTarget | undefined,
  feedback?: string
): Promise<string | null> {
  try {
    const dataUri = await stackedCropDataUri(imagePath, [
      { x: 0, y: 0, width: 1, height: 0.18 },
      { x: 0, y: 0.82, width: 1, height: 0.18 },
    ])
    const targets = [target]
    if (strongTarget && !sameVisionTarget(target, strongTarget)) targets.push(strongTarget)
    for (const currentTarget of targets) {
      const reply = await visionResponsesJson(
        withUserFeedback(SCAN_FOLIO_CROP_PROMPT, feedback),
        dataUri,
        'folio crop check',
        4000,
        currentTarget,
        'low'
      )
      const label = asLabel(reply.pageLabel ?? reply.pageNumber ?? reply.page)
      if (label) return label
    }
  } catch (err) {
    console.error('scan folio crop check failed', err instanceof Error ? err.message : err)
  }
  return null
}

function candidateNearbyLines(
  paragraphs: readonly ExtractedParagraph[],
  segment: PageSegment
): string[] {
  const lines = mappedLines(paragraphs)
  if (!lines.length) return []
  const flanked = segmentFlankedLineIndexes(paragraphs, segment, lines)
  let first = 0
  let last = Math.min(lines.length - 1, 5)
  if (flanked) {
    first = flanked.first
    last = flanked.last
  } else if (segment.bbox) {
    const overlapping = lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => verticalOverlap(line.bbox, segment.bbox!) > 0)
    if (overlapping.length) {
      first = overlapping[0].index
      last = overlapping[overlapping.length - 1].index
    }
  }
  return lines
    .slice(Math.max(0, first - 2), Math.min(lines.length, last + 3))
    .map((line, offset) => `L${Math.max(0, first - 2) + offset}: ${line.text}`)
}

function parseCropCheck(
  raw: Record<string, unknown>,
  candidate: number
): ScanCropCheck | null {
  if (typeof raw.strokeVisible !== 'boolean') return null
  const clampDelta = (value: unknown) => {
    const parsed = num(value)
    return parsed == null ? 0 : Math.max(-3, Math.min(3, Math.round(parsed)))
  }
  return {
    candidate,
    strokeVisible: raw.strokeVisible,
    startDeltaLines: clampDelta(raw.startDeltaLines),
    endDeltaLines: clampDelta(raw.endDeltaLines),
    confidence: typeof raw.confidence === 'string' ? raw.confidence : undefined,
  }
}

async function checkOneCandidate(
  imagePath: string,
  segment: PageSegment,
  candidate: number,
  paragraphs: readonly ExtractedParagraph[],
  target: VisionTarget,
  feedback?: string
): Promise<ScanCropCheck | null> {
  try {
    const dataUri = await candidateCropDataUri(imagePath, segment)
    if (!dataUri) return null
    const reply = await visionResponsesJson(
      scanCandidateCropPrompt(segment, candidateNearbyLines(paragraphs, segment), feedback),
      dataUri,
      `candidate ${candidate} crop check`,
      4000,
      target,
      'low'
    )
    return parseCropCheck(reply, candidate)
  } catch (err) {
    console.error(
      'scan candidate crop check failed',
      err instanceof Error ? err.message : err
    )
    return null
  }
}

async function runCandidateCropChecks(
  imagePath: string,
  normalized: NormalizedExtraction,
  target: VisionTarget,
  strongTarget: VisionTarget | undefined,
  feedback?: string
): Promise<ScanCropCheck[]> {
  const paragraphs = normalized.paragraphs ?? []
  const checks: ScanCropCheck[] = []
  for (const [candidate, segment] of normalized.segments.entries()) {
    if (segment.kind !== 'passage' || segment.continuationOnly) continue
    let check = await checkOneCandidate(
      imagePath,
      segment,
      candidate,
      paragraphs,
      target,
      feedback
    )
    const needsStrong =
      strongTarget &&
      !sameVisionTarget(target, strongTarget) &&
      (!check ||
        !check.strokeVisible ||
        check.startDeltaLines !== 0 ||
        check.endDeltaLines !== 0 ||
        check.confidence?.toLowerCase() !== 'high')
    if (needsStrong) {
      const strong = await checkOneCandidate(
        imagePath,
        segment,
        candidate,
        paragraphs,
        strongTarget,
        feedback
      )
      if (strong?.confidence?.toLowerCase() === 'high') {
        check = strong
      } else if (
        check &&
        strong &&
        check.strokeVisible === strong.strokeVisible &&
        check.startDeltaLines === strong.startDeltaLines &&
        check.endDeltaLines === strong.endDeltaLines
      ) {
        check = { ...check, confidence: 'medium' }
      } else if (strong) {
        check = {
          candidate,
          strokeVisible: true,
          startDeltaLines: 0,
          endDeltaLines: 0,
          confidence: 'medium',
        }
      }
    }
    if (check) checks.push(check)
  }
  return checks
}

async function extractPageBaseline(
  imagePath: string,
  target: VisionTarget,
  options?: ScanExtractionOptions
): Promise<NormalizedExtraction> {
  const effectiveTarget: VisionTarget = options?.imageDetail
    ? { ...target, detail: options.imageDetail }
    : target
  // Sniffed: non-image bytes fail the page locally (#405) instead of
  // surfacing as a provider 400.
  const imageDataUri = options?.downscaleMaxDimension
    ? await downscaledImageFileAsDataUri(imagePath, options.downscaleMaxDimension)
    : await imageFileAsDataUri(imagePath)
  // Annotation detection (whole pencil objects) and printed-text
  // OCR look at the same photograph but do not depend on each
  // other, so they run side by side. Verification still waits:
  // it is grounded in the OCR text and the geometry candidates
  // built from both. The merged raw object is what stored
  // batches re-normalize from.
  const feedback = normalizeScanFeedback(options?.feedback)
  const [annotationRaw, ocrRaw] = await Promise.all([
    annotatePage(imagePath, imageDataUri, effectiveTarget, feedback),
    visionResponsesJson(
      withUserFeedback(SCAN_OCR_PROMPT, feedback),
      imageDataUri,
      'OCR',
      16000,
      effectiveTarget
    ),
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
    model: target.model,
    pipeline: 'baseline',
    imageDetail: effectiveTarget.detail,
    ...(options?.downscaleMaxDimension
      ? { downscaleMaxDimension: options.downscaleMaxDimension }
      : {}),
  }
  const normalized = normalizeExtraction(raw)
  // Text-first verification over the geometry candidates. A
  // failure here (model unavailable, bad JSON) keeps the
  // geometry result rather than failing the page.
  if (normalized.paragraphs?.length && annotationRaw.annotations.length) {
    try {
      const verification = await visionResponsesJson(
        scanVerificationPrompt(normalized.paragraphs, normalized.segments, feedback),
        imageDataUri,
        'verification',
        16000,
        effectiveTarget
      )
      if (!Array.isArray(verification.notes)) {
        throw new Error('Scan verification did not return a notes array')
      }
      const rawWithVerification = { ...raw, verification }
      return { ...normalizeExtraction(rawWithVerification), raw: rawWithVerification }
    } catch (err) {
      console.error(
        'scan verification failed',
        err instanceof Error ? err.message : err
      )
      const rawWithError = {
        ...raw,
        verificationError: err instanceof Error ? err.message : String(err),
      }
      return { ...normalizeExtraction(rawWithError), raw: rawWithError }
    }
  }
  return { ...normalized, raw }
}

function isComplexAnnotationSet(rawAnnotations: unknown[]): boolean {
  const annotations = asAnnotations(rawAnnotations)
  const kinds = new Set(annotations.map((annotation) => annotation.kind))
  const highlights = annotations.filter((annotation) => annotation.kind === 'highlight').length
  return kinds.size >= 3 || highlights >= 2 || annotations.length >= 7
}

// Guarded test pipeline: annotation and OCR remain separate jobs,
// then deterministic geometry creates candidates. Focused crop
// rereads repair doubted paragraphs and handwriting, and each
// candidate gets a narrow crop verdict instead of a whole-page
// note rewrite. Crowded pages can be routed to the strong target
// immediately after the cheap annotation inventory.
async function extractPageGuarded(
  imagePath: string,
  target: VisionTarget,
  options?: ScanExtractionOptions & { strongTarget?: VisionTarget }
): Promise<NormalizedExtraction> {
  const feedback = normalizeScanFeedback(options?.feedback)
  const strongTarget =
    options?.strongTarget && !sameVisionTarget(target, options.strongTarget)
      ? options.strongTarget
      : undefined
  const imageDataUri = await imageFileAsDataUri(imagePath)
  const annotationRaw = await annotatePage(imagePath, imageDataUri, target, feedback)
  if (!Array.isArray(annotationRaw.annotations)) {
    throw new Error('Scan annotation detection did not return an annotations array')
  }
  if (strongTarget && isComplexAnnotationSet(annotationRaw.annotations)) {
    const strong = await extractPageBaseline(imagePath, strongTarget, { feedback })
    const raw =
      strong.raw && typeof strong.raw === 'object' && !Array.isArray(strong.raw)
        ? {
            ...(strong.raw as Record<string, unknown>),
            model: strongTarget.model,
            pipeline: 'guarded-cascade',
            preRouted: 'complex-page',
          }
        : strong.raw
    return {
      ...strong,
      raw,
      model: strongTarget.model,
      pipeline: 'guarded-cascade',
      escalated: true,
      doubts: [...new Set([...(strong.doubts ?? []), 'complex-page'])],
    }
  }

  const ocrRaw = await visionResponsesJson(
    withUserFeedback(SCAN_OCR_PROMPT, feedback),
    imageDataUri,
    'OCR',
    16000,
    target
  )
  if (!Array.isArray(ocrRaw.paragraphs)) {
    throw new Error('Scan OCR did not return a paragraphs array')
  }
  const paragraphs = await rereadDoubtedParagraphs(
    imagePath,
    ocrRaw.paragraphs,
    target,
    strongTarget,
    feedback
  )
  const annotations = await rereadHandwritingAnnotations(
    imagePath,
    annotationRaw.annotations,
    target,
    strongTarget,
    feedback
  )
  let raw: Record<string, unknown> = {
    pageLabel: ocrRaw.pageLabel ?? ocrRaw.pageNumber ?? ocrRaw.page ?? null,
    annotations,
    paragraphs,
    model: target.model,
    pipeline: strongTarget ? 'guarded-cascade' : 'guarded',
  }
  let normalized = normalizeExtraction(raw)
  if (!normalized.pageLabel) {
    const folio = await readFolioLabel(imagePath, target, strongTarget, feedback)
    if (folio) {
      raw = { ...raw, pageLabel: folio }
      normalized = normalizeExtraction(raw)
    }
  }
  if (annotations.length && normalized.paragraphs?.length) {
    const cropChecks = await runCandidateCropChecks(
      imagePath,
      normalized,
      target,
      strongTarget,
      feedback
    )
    const rawWithChecks = { ...raw, cropChecks }
    return { ...normalizeExtraction(rawWithChecks), raw: rawWithChecks }
  }
  return { ...normalized, raw }
}

export const extractPageWithVision: PageExtractor = (imagePath, options) =>
  extractPageBaseline(imagePath, liveTarget(), options)

// Test path for the decomposed architecture on the live model.
// Live routes do not call this yet.
export const extractPageWithGuardedVision: PageExtractor = (imagePath, options) =>
  extractPageGuarded(imagePath, liveTarget(), options)

// Eval only: same prompts and normalization as the live path, but
// every pass runs on the Meta model under test. Imported only by
// scripts/scan-model-eval.mjs; no live route uses it.
export const extractPageWithMetaEmber = (
  imagePath: string,
  modelOverride?: string,
  options?: ScanExtractionOptions
): Promise<NormalizedExtraction> =>
  extractPageBaseline(imagePath, metaEvalTarget(modelOverride), options)

// Eval only: the decomposed pipeline on Ember, with no strong
// local adjudicator. This isolates architecture gains from model
// fallback gains in head-to-head runs.
export const extractPageWithGuardedMetaEmber = (
  imagePath: string,
  modelOverride?: string,
  options?: ScanExtractionOptions
): Promise<NormalizedExtraction> =>
  extractPageGuarded(imagePath, metaEvalTarget(modelOverride), options)

// --- Cascade -------------------------------------------------------
// Cheap model first; a page it handles cleanly never pays for the
// strong model. Doubts from normalization, a hard error, or a stall
// past the deadline escalate that one page. The raced-out primary
// request is not cancelled (the SDK call runs on and may still
// bill), so the deadline bounds wait time, not spend.
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Cascade primary timed out after ${ms}ms (${label})`)),
      ms
    )
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

// Doubts that normalization already repaired with certainty:
// rebuilt lines are slices of the model's own paragraph text cut
// at its own line tails, and sorted lines keep their own boxes.
// Everything else leaves residual risk and escalates.
const REPAIRED_DOUBTS = new Set(['lines-rebuilt', 'line-order'])

export function makeCascadeExtractor(
  primary: PageExtractor,
  fallback: PageExtractor,
  timeoutMs = 180_000
): PageExtractor {
  return async (imagePath, options) => {
    try {
      const first = await withTimeout(primary(imagePath, options), timeoutMs, imagePath)
      if (first.escalated) return first
      const standing = (first.doubts ?? []).filter((d) => !REPAIRED_DOUBTS.has(d))
      if (!standing.length) return first
      console.log(`scan cascade: escalating on doubts [${standing.join(', ')}]`)
    } catch (err) {
      console.log(
        `scan cascade: escalating on error (${err instanceof Error ? err.message : err})`
      )
    }
    const second = await fallback(imagePath, options)
    return { ...second, escalated: true }
  }
}

// Eval/opt-in: Ember first, Sol on doubt. Live routes still use
// extractPageWithVision; flipping them is a separate decision.
export const extractPageWithCascade = (
  imagePath: string,
  modelOverride?: string,
  options?: ScanExtractionOptions
): Promise<NormalizedExtraction> =>
  makeCascadeExtractor(
    (p, opts) => extractPageBaseline(p, metaEvalTarget(modelOverride), opts),
    extractPageWithVision
  )(imagePath, options)

// Eval/opt-in guarded cascade: Ember crop stages first, Sol for
// local adjudication and crowded pages, then whole-page Sol only
// when standing doubts remain after those local checks.
export const extractPageWithGuardedCascade = (
  imagePath: string,
  modelOverride?: string,
  options?: ScanExtractionOptions
): Promise<NormalizedExtraction> =>
  makeCascadeExtractor(
    (p, opts) =>
      extractPageGuarded(p, metaEvalTarget(modelOverride), {
        ...opts,
        strongTarget: liveTarget(),
      }),
    extractPageWithVision,
    240_000
  )(imagePath, options)
