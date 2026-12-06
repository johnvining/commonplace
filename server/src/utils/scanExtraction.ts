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
import type { BBox, PageSegment } from './scanStitch.js'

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
  '{"pageLabel": string|null, "segments": [{"kind": "passage"|"marginalia", "text": string,',
  '"bbox": {"x": int, "y": int, "width": int, "height": int}, "continuesFromPrev": bool, "continuesToNext": bool}]}',
  'pageLabel is the printed page number visible on the page (usually a corner), exactly as printed, or null if none is visible.',
  'bbox coordinates are on a 0-1000 grid over the whole image (x,y = top-left).',
  'Passages: if any printed passages are marked (pencil brackets in the margin, underlining, highlighting, a vertical line beside the text), transcribe ONLY the marked passages, one segment per separately marked passage, in reading order.',
  'If nothing is marked, transcribe all the printed body text, one segment per paragraph.',
  'Set continuesFromPrev when a marked passage clearly begins mid-passage at the top of the page (the bracket started on the previous page), and continuesToNext when it runs off the bottom.',
  'Marginalia: each handwritten note (often faint pencil in margins or between lines) is its own segment with kind "marginalia". Skip marks that are not words (lines, ticks, stars). Write [illegible] for a handwritten word you cannot read.',
  'Join lines broken by the page width and rejoin hyphenated words. Segments are in reading order.',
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

export function normalizeExtraction(raw: unknown): NormalizedExtraction {
  const empty: NormalizedExtraction = { pageLabel: null, segments: [] }
  if (!raw || typeof raw !== 'object') return empty
  const r = raw as Record<string, unknown>
  const list = Array.isArray(r.segments) ? r.segments : []
  const segments: PageSegment[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    const text = typeof s.text === 'string' ? s.text.trim() : ''
    if (!text) continue
    segments.push({
      kind: s.kind === 'marginalia' || s.type === 'marginalia' ? 'marginalia' : 'passage',
      text,
      bbox: normalizeBBox(s.bbox ?? s.box),
      continuesFromPrev: Boolean(s.continuesFromPrev ?? s.continues_from_prev),
      continuesToNext: Boolean(s.continuesToNext ?? s.continues_to_next),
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
    max_tokens: 4000,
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
