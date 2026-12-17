import { createHash } from 'crypto'
import { createReadStream } from 'fs'
import path from 'path'

// Pure helpers for PDF file storage + highlight anchors. Kept free of
// Mongo/Express so they can be unit-tested without a database.
//
// Storage rule: the original PDF bytes are immutable and addressed by
// content hash — <root>/ab/cd/<sha256>.pdf — so the same bytes are
// stored once no matter how many Works link to them, and a file on
// disk can always be verified against its name. Highlights are never
// written into the PDF; they live in Mongo (see pdf.model.ts) and
// clients draw them as an overlay.

export const PDF_MAX_BYTES = 200 * 1024 * 1024
export const PDF_DEFAULT_COLOR = 'yellow'

const SHA256_RE = /^[0-9a-f]{64}$/

export function isSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_RE.test(value)
}

// Every real PDF starts with "%PDF-" (some producers prepend junk
// before it, but we only accept clean files — a trial-version limit).
export function hasPdfMagic(bytes: Buffer | Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  )
}

export function sha256OfBuffer(bytes: Buffer | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk as Buffer))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

// Sharded by the first two hash byte-pairs so no directory holds
// every file. Throws on a malformed hash: the hash becomes a path,
// so it must never carry separators or dots from user input.
export function pdfPathForHash(root: string, sha256: string): string {
  if (!isSha256(sha256)) throw new Error('Invalid sha256')
  return path.join(root, sha256.slice(0, 2), sha256.slice(2, 4), `${sha256}.pdf`)
}

// Cheap page count from raw bytes: count "/Type /Page" objects that
// are not the "/Pages" tree node. Works for uncompressed object
// tables; returns null when the structure is compressed (the web
// viewer reports the true count after opening the file).
export function countPdfPages(bytes: Buffer): number | null {
  const text = bytes.toString('latin1')
  // The page tree root declares /Count. Counting /Type /Page
  // objects double-counts linearized files (the Jacobs scan:
  // 56 counted, 28 real). Take the largest /Count on a /Pages
  // node; fall back to object counting only if none is readable
  // (compressed object streams), and the viewer corrects it on
  // first open either way.
  let best: number | null = null
  const patterns = [
    /\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g,
    /\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g,
  ]
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const n = Number(match[1])
      if (n > 0 && (best === null || n > best)) best = n
    }
  }
  if (best !== null) return best
  const matches = text.match(/\/Type\s*\/Page(?![a-zA-Z])/g)
  return matches && matches.length > 0 ? matches.length : null
}

// HTTP Range parsing for file streaming (PDF.js fetches by range).
// Returns {start, end} inclusive, 'invalid' for a malformed or
// unsatisfiable header, or null when there is no Range header.
export type ByteRange = { start: number; end: number }

export function parseByteRange(
  header: string | undefined,
  size: number
): ByteRange | 'invalid' | null {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || size <= 0) return 'invalid'
  const [, first, last] = match
  if (first === '' && last === '') return 'invalid'
  if (first === '') {
    // Suffix range: last N bytes.
    const suffix = Number(last)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(first)
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1)
  if (!Number.isSafeInteger(start) || start >= size || end < start) {
    return 'invalid'
  }
  return { start, end }
}

// --- Highlight anchor validation -------------------------------------
// An anchor is one page plus one normalized rectangle per line of the
// selection (0-1 page coordinates, origin top-left as drawn), so the
// mark is exact at any zoom on any client.

export interface PdfRect {
  x: number
  y: number
  w: number
  h: number
}

export interface PdfHighlightInput {
  page: number
  rects: PdfRect[]
  quote: string
  color: string
  // 'text' = selected from the text layer; 'ocr' = a dragged image
  // region read by OCR (the path for scans and figures).
  kind: 'text' | 'ocr'
  // Pin-to-append: which piece of a multi-mark Note this anchor is.
  piece?: number
}

const MAX_RECTS = 200
const MAX_QUOTE_CHARS = 20000
const EPS = 0.001

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function validateRect(rect: unknown): PdfRect | null {
  if (!rect || typeof rect !== 'object') return null
  const { x, y, w, h } = rect as Record<string, unknown>
  if (![x, y, w, h].every(isFiniteNumber)) return null
  const r = { x: x as number, y: y as number, w: w as number, h: h as number }
  if (r.w <= 0 || r.h <= 0) return null
  if (r.x < -EPS || r.y < -EPS) return null
  if (r.x + r.w > 1 + EPS || r.y + r.h > 1 + EPS) return null
  // Clamp float dust from client geometry into range.
  const cx = Math.min(1, Math.max(0, r.x))
  const cy = Math.min(1, Math.max(0, r.y))
  return {
    x: cx,
    y: cy,
    w: Math.min(1 - cx, r.w),
    h: Math.min(1 - cy, r.h),
  }
}

// Returns the cleaned input, or an error message string.
export function validateHighlightInput(
  body: unknown
): PdfHighlightInput | string {
  if (!body || typeof body !== 'object') return 'Highlight body is required'
  const b = body as Record<string, unknown>
  const page = b.page
  if (!isFiniteNumber(page) || !Number.isInteger(page) || page < 1) {
    return 'page must be an integer >= 1'
  }
  const kind = b.kind === 'ocr' ? 'ocr' : 'text'
  const quote = typeof b.quote === 'string' ? b.quote.trim() : ''
  // An OCR anchor may carry no quote yet (OCR read nothing); the
  // image on its Note is the record. Text highlights need a quote.
  if (!quote && kind !== 'ocr') return 'quote is required'
  if (quote.length > MAX_QUOTE_CHARS) return 'quote is too long'
  if (!Array.isArray(b.rects) || b.rects.length === 0) {
    return 'rects must be a non-empty array'
  }
  if (b.rects.length > MAX_RECTS) return 'too many rects'
  const rects: PdfRect[] = []
  for (const raw of b.rects) {
    const rect = validateRect(raw)
    if (!rect) return 'each rect must be {x,y,w,h} within 0-1'
    rects.push(rect)
  }
  const color =
    typeof b.color === 'string' && /^[a-z]{1,20}$/.test(b.color)
      ? b.color
      : PDF_DEFAULT_COLOR
  const piece =
    isFiniteNumber(b.piece) && Number.isInteger(b.piece) && b.piece >= 0
      ? b.piece
      : undefined
  return { page, rects, quote, color, kind, piece }
}

// Reading position, synced across devices: the page last read and
// when. Clients stamp each save with their own clock; the latest
// stamp wins, so a device that merely opens the PDF (and re-sends
// the position it resumed at, with its original stamp) never
// outranks a device that is actively reading. updatedAt is epoch
// milliseconds on the wire (an ISO string is also accepted); 0
// means "age unknown" — a position carried over from a client that
// kept it locally before sync existed — and loses to any stamped
// position.
export interface PdfReadingPosition {
  page: number
  updatedAt: Date
}

// Returns the cleaned input, or an error message string. The page
// is clamped to the known page count; a stamp from the future
// (client clock skew) is clamped to now so it cannot win forever.
export function validateReadingPositionInput(
  body: unknown,
  { pageCount, now = Date.now() }: { pageCount?: number | null; now?: number } = {}
): PdfReadingPosition | string {
  if (!body || typeof body !== 'object') return 'Position body is required'
  const b = body as Record<string, unknown>
  const page = b.page
  if (
    !isFiniteNumber(page) ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 100000
  ) {
    return 'page must be an integer >= 1'
  }
  let updatedAtMs = now
  if (b.updatedAt !== undefined && b.updatedAt !== null) {
    const parsed =
      typeof b.updatedAt === 'number'
        ? b.updatedAt
        : typeof b.updatedAt === 'string'
          ? Date.parse(b.updatedAt)
          : NaN
    if (!Number.isFinite(parsed) || parsed < 0) {
      return 'updatedAt must be epoch milliseconds or an ISO date string'
    }
    updatedAtMs = Math.min(parsed, now)
  }
  return {
    page:
      pageCount && pageCount >= 1 ? Math.min(page, pageCount) : page,
    updatedAt: new Date(updatedAtMs),
  }
}

// Latest stamp wins; ties go to the incoming write (two saves in
// the same millisecond are the same reader paging fast).
export function shouldApplyReadingPosition(
  existing: PdfReadingPosition | null | undefined,
  incoming: PdfReadingPosition
): boolean {
  if (!existing) return true
  return incoming.updatedAt.getTime() >= new Date(existing.updatedAt).getTime()
}

// Same page, same quote, near-identical rects = the same highlight
// selected twice; the create endpoint returns the existing one.
export function isSameHighlight(
  a: { page: number; quote: string; rects: PdfRect[]; kind?: string },
  b: { page: number; quote: string; rects: PdfRect[]; kind?: string }
): boolean {
  if ((a.kind ?? 'text') !== (b.kind ?? 'text')) return false
  if (a.page !== b.page || a.quote !== b.quote) return false
  if (a.rects.length !== b.rects.length) return false
  return a.rects.every((r, i) => {
    const s = b.rects[i]
    return (
      Math.abs(r.x - s.x) < 0.002 &&
      Math.abs(r.y - s.y) < 0.002 &&
      Math.abs(r.w - s.w) < 0.002 &&
      Math.abs(r.h - s.h) < 0.002
    )
  })
}
