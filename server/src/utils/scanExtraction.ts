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
import type { BBox, ExtractedParagraph, PageSegment } from './scanStitch.js'

const openai = new OpenAI({
  apiKey: config.secrets.openaikey,
  timeout: 60_000,
  maxRetries: 3,
})

// Segmentation and faint pencil are where mini models fail; plain
// OCR elsewhere stays on gpt-4o-mini.
export const SCAN_MODEL = 'gpt-4o'

export const SCAN_EXTRACTION_PROMPT = [
  'You are reading a photograph of one page from a printed book that a reader has annotated in pencil.',
  'Reply with a single JSON object, no markdown, of this shape:',
  '{"pageLabel": string|null,',
  '"paragraphs": [{"index": int, "text": string, "textBbox": {"x": int, "y": int, "width": int, "height": int}, "startsMidParagraph": bool, "endsMidParagraph": bool}],',
  '"segments": [{"kind": "passage"|"marginalia", "text": string, "markType": "margin-bracket"|"margin-line"|"underline"|"highlight"|"other"|"none", "wholeParagraph": bool, "paragraphIndexes": [int], "textBbox": {"x": int, "y": int, "width": int, "height": int}, "markBbox": {"x": int, "y": int, "width": int, "height": int}|null, "continuesFromPrev": bool, "continuesToNext": bool}]}',
  'pageLabel is the printed page number visible on the page (usually a corner), exactly as printed, or null if none is visible.',
  'First divide the page into its printed paragraphs, in reading order, excluding running heads and the page number. Transcribe each paragraph exactly once in "paragraphs"; startsMidParagraph / endsMidParagraph say whether that paragraph began before this page or finishes after it.',
  'All coordinates are on a 0-1000 grid over the WHOLE uncropped photograph, including anything visible around the page (x,y = top-left). A textBbox must tightly enclose ALL the printed words it names, from the leftmost word of the first line to the rightmost word of the last line. A markBbox must enclose ONLY the pencil strokes. Never swap them: a skinny box around a margin line is a markBbox, not a textBbox.',
  'Then report the marked passages. READER CONVENTION — a pencil bracket or vertical line in either margin means WHOLE PARAGRAPH PLEASE: for such a mark set markType to "margin-bracket" (or "margin-line"), wholeParagraph to true, and list every paragraph index the mark runs beside, even if the pencil line itself only flanks part of a paragraph. The included text starts at that paragraph\'s first word visible on this page, never mid-paragraph at the height where the pencil happens to start.',
  'Underlining or highlighting instead selects exactly the marked words (wholeParagraph false). One segment per separately marked passage, in reading order. For a segment tied to paragraphIndexes, its own "text" may be empty; the paragraph text is used.',
  'If nothing is marked, produce one wholeParagraph segment per paragraph, each with its paragraphIndexes set.',
  'Set continuesFromPrev when the selected text or its paragraph began on an earlier page, and continuesToNext when it runs off the bottom of this page.',
  'Marginalia: each handwritten note (often faint pencil in margins or between lines) is its own segment with kind "marginalia", its textBbox around the handwriting, and paragraphIndexes naming the printed paragraph it comments on when that is clear. Skip marks that are not words (lines, ticks, stars). Write [illegible] for a handwritten word you cannot read.',
  'Join lines broken by the page width and rejoin hyphenated words. Before answering, check that every textBbox actually contains the first and last words of its text; if you cannot locate the words on the page, set that box to null rather than guessing.',
].join(' ')

export interface NormalizedExtraction {
  pageLabel: string | null
  segments: PageSegment[]
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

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

function asParagraphs(raw: unknown): ExtractedParagraph[] {
  if (!Array.isArray(raw)) return []
  const paragraphs: ExtractedParagraph[] = []
  raw.forEach((item, position) => {
    if (!item || typeof item !== 'object') return
    const p = item as Record<string, unknown>
    const text = asText(p.text)
    if (!text) return
    const index = num(p.index)
    paragraphs.push({
      index: index != null && Number.isInteger(index) && index >= 0 ? index : position,
      text,
      bbox: normalizeBBox(p.textBbox ?? p.bbox ?? p.box),
      startsMidParagraph: Boolean(p.startsMidParagraph ?? p.starts_mid_paragraph),
      endsMidParagraph: Boolean(p.endsMidParagraph ?? p.ends_mid_paragraph),
    })
  })
  return paragraphs
}

export function normalizeExtraction(raw: unknown): NormalizedExtraction {
  const empty: NormalizedExtraction = { pageLabel: null, segments: [] }
  if (!raw || typeof raw !== 'object') return empty
  const r = raw as Record<string, unknown>
  const paragraphs = asParagraphs(r.paragraphs)
  const paragraphByIndex = new Map(paragraphs.map((p) => [p.index, p]))
  const list = Array.isArray(r.segments) ? r.segments : []
  const segments: PageSegment[] = []

  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    const kind = s.kind === 'marginalia' || s.type === 'marginalia' ? 'marginalia' : 'passage'
    const markType = asMarkType(s.markType ?? s.mark_type ?? s.selectionType ?? s.selection)
    const wholeParagraph =
      typeof s.wholeParagraph === 'boolean'
        ? s.wholeParagraph
        : s.selectionScope === 'whole-paragraph' ||
          s.selection_scope === 'whole-paragraph' ||
          markType === 'margin-bracket' ||
          markType === 'margin-line'
    const paragraphIndexes = asParagraphIndexes(
      s.paragraphIndexes ?? s.paragraph_indices ?? s.paragraphIndex ?? s.paragraph_index
    )
    const referenced = paragraphIndexes
      .map((i) => paragraphByIndex.get(i))
      .filter((p): p is ExtractedParagraph => p !== undefined)

    const modelText = asText(s.text)
    let text = modelText
    if (referenced.length && (wholeParagraph || !text)) {
      text = referenced.map((p) => p.text).join('\n\n')
    }
    if (!text) continue

    // Paragraph geometry replaces a segment box only when the
    // paragraph text itself is the selection. An underline inside
    // a paragraph, and handwriting tied to one, keep their own.
    const paragraphBox =
      kind === 'passage' && (wholeParagraph || !modelText)
        ? unionBBoxes(referenced.map((p) => p.bbox))
        : null
    const namedTextBox = normalizeBBox(s.textBbox ?? s.textBox ?? s.printedTextBbox)
    let markBbox = normalizeBBox(s.markBbox ?? s.markBox)
    // The old one-box shape stays readable, but a sliver of a box
    // for a long passage is a pencil mark, not the words — never
    // let it become the crop/overlay box.
    let legacyBox = normalizeBBox(s.bbox ?? s.box)
    if (!markBbox && !namedTextBox && legacyBox && legacyBox.width <= 0.04 && text.length > 40) {
      markBbox = legacyBox
      legacyBox = null
    }
    const bbox = paragraphBox ?? namedTextBox ?? legacyBox

    segments.push({
      kind,
      text,
      bbox,
      markBbox,
      markType,
      wholeParagraph,
      paragraphIndexes,
      continuesFromPrev: Boolean(
        s.continuesFromPrev ?? s.continues_from_prev ?? referenced[0]?.startsMidParagraph
      ),
      continuesToNext: Boolean(
        s.continuesToNext ??
          s.continues_to_next ??
          referenced[referenced.length - 1]?.endsMidParagraph
      ),
    })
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
            image_url: { url: imageDataUri },
          },
        ],
      },
    ],
    model: SCAN_MODEL,
    response_format: { type: 'json_object' },
    max_tokens: 8000,
  })
  const content = completion.choices[0]?.message.content ?? ''
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error('Scan extraction did not return valid JSON')
  }
  return normalizeExtraction(parsed)
}
