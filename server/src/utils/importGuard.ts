// Guardrail for bulk note imports: a PDF (or any binary file) pasted
// or sent as if it were text notes must be refused whole, before any
// note is created. The RCA was a PDF's raw syntax landing as hundreds
// of one-line notes. Legit text imports (plain lines, CSV, Instapaper
// TSV, Kindle HTML / My Clippings) never look like this: they carry no
// NUL/control bytes, no %PDF- header, and at most an incidental mention
// of PDF syntax — so thresholds require several independent hits.

export const PDF_IMPORT_MESSAGE =
  'This looks like a PDF file, not text notes — no notes were imported. ' +
  'Attach the PDF with Add PDF instead, or export/copy its text and import that.'

export type ImportRefusalReason = 'pdf-header' | 'binary-controls' | 'pdf-syntax' | 'binary-replacement'

export interface ImportRefusal {
  reason: ImportRefusalReason
  message: string
}

const CONTROL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g
const REPLACEMENT_RE = /\uFFFD/g

// One PDF-syntax hit per line: object markers, stream dictionaries.
const PDF_SYNTAX_RES = [
  /^\s*\d+\s+\d+\s+obj\b/, // "12 0 obj"
  /\bendobj\b/,
  /\/Filter\b/,
  /\/Length\b/,
  /\bstartxref\b/,
  /^%%EOF\b/,
  /^\s*xref\b/,
  /\/Type\s*\/\w+/,
]

function countMatches(text: string, re: RegExp): number {
  return (text.match(re) ?? []).length
}

export function looksLikePdfOrBinary(input: unknown): ImportRefusal | null {
  if (typeof input !== 'string' || input.length === 0) return null

  // PDF header at the start (allowing a BOM / leading blank lines from
  // a copy-paste).
  const head = input.replace(/^\uFEFF/, '').trimStart() // strip BOM
  if (head.startsWith('%PDF-')) return { reason: 'pdf-header', message: PDF_IMPORT_MESSAGE }

  // Binary-looking bytes decoded as text: control chars (incl. NUL)
  // above a small ratio. Tab/LF/CR are ordinary text and excluded.
  const controls = countMatches(input, CONTROL_RE)
  if (controls >= 3 && controls / input.length > 0.01) {
    return { reason: 'binary-controls', message: PDF_IMPORT_MESSAGE }
  }
  // Lossy UTF-8 decoding of binary leaves U+FFFD clusters.
  const replacements = countMatches(input, REPLACEMENT_RE)
  if (replacements >= 10 && replacements / input.length > 0.01) {
    return { reason: 'binary-replacement', message: PDF_IMPORT_MESSAGE }
  }

  // Many lines of raw PDF syntax. A note *about* PDFs may mention one
  // marker; a dumped PDF carries them line after line.
  const lines = input.split(/\r?\n/)
  const nonEmpty = lines.filter((l) => l.trim()).length || 1
  let syntaxLines = 0
  for (const line of lines) {
    if (PDF_SYNTAX_RES.some((re) => re.test(line))) syntaxLines++
  }
  if (syntaxLines >= 3 && syntaxLines / nonEmpty >= 0.05) {
    return { reason: 'pdf-syntax', message: PDF_IMPORT_MESSAGE }
  }

  return null
}

// Throws a 400 (honored by asyncWrapper) when the payload looks like a
// PDF/binary file; otherwise returns silently. Call before creating
// any note so a refusal creates zero notes.
export function assertBulkImportText(input: unknown): void {
  const refusal = looksLikePdfOrBinary(input)
  if (refusal) {
    throw Object.assign(new Error(refusal.message), { status: 400 })
  }
}
