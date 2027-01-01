import { describe, expect, it } from 'vitest'
import {
  PDF_IMPORT_MESSAGE,
  assertBulkImportText,
  looksLikePdfOrBinary,
} from '../src/utils/importGuard.js'

// Synthetic PDF-syntax fixture only — no real PDF, no user data.
const SYNTHETIC_PDF = [
  '%PDF-1.4',
  '1 0 obj',
  '<< /Type /Catalog /Length 123 /Filter /FlateDecode >>',
  'endobj',
  '2 0 obj',
  '<< /Length 45 /Filter /FlateDecode >>',
  'stream',
  'endobj',
  'xref',
  'trailer',
  'startxref',
  '%%EOF',
].join('\n')

const SYNTHETIC_PDF_NO_HEADER = [
  '1 0 obj',
  '<< /Type /Catalog /Length 123 /Filter /FlateDecode >>',
  'endobj',
  '2 0 obj',
  '<< /Length 45 >>',
  'endobj',
  'startxref',
  '%%EOF',
].join('\n')

describe('importGuard (pure)', () => {
  it('refuses a payload starting %PDF-', () => {
    expect(looksLikePdfOrBinary(SYNTHETIC_PDF)?.reason).toBe('pdf-header')
    expect(looksLikePdfOrBinary('%PDF-1.7\nanything')?.message).toBe(PDF_IMPORT_MESSAGE)
    expect(PDF_IMPORT_MESSAGE).toMatch(/looks like a PDF file/)
    expect(PDF_IMPORT_MESSAGE).toMatch(/Add PDF/)
  })

  it('refuses many lines of PDF syntax even without the header', () => {
    expect(looksLikePdfOrBinary(SYNTHETIC_PDF_NO_HEADER)?.reason).toBe('pdf-syntax')
  })

  it('refuses binary-looking payloads with NUL/control chars', () => {
    const binary = 'line one\x00\x01\x02\x03 more \x7f\x0b\x0c binary \x00\x01\x02'
    expect(looksLikePdfOrBinary(binary)?.reason).toBe('binary-controls')
    const decoded = 'abc' + '�'.repeat(20) + 'def'
    expect(looksLikePdfOrBinary(decoded)?.reason).toBe('binary-replacement')
  })

  it('assertBulkImportText throws a 400 naming Add PDF', () => {
    expect(() => assertBulkImportText(SYNTHETIC_PDF)).toThrowError(/Add PDF/)
    try {
      assertBulkImportText(SYNTHETIC_PDF)
      expect.unreachable()
    } catch (e) {
      expect(e).toMatchObject({ status: 400 })
    }
  })

  it('passes plain multi-line notes, including a note about PDFs', () => {
    expect(looksLikePdfOrBinary('first quote\nsecond quote\nthird quote\n')).toBeNull()
    expect(looksLikePdfOrBinary('The /Filter key matters in one 0 obj discussion\nendobj is a marker\nplain text')).toBeNull()
    expect(looksLikePdfOrBinary('')).toBeNull()
    expect(looksLikePdfOrBinary(undefined)).toBeNull()
    expect(looksLikePdfOrBinary(null)).toBeNull()
  })

  it('passes legit CSV, Instapaper TSV and Kindle fixtures', () => {
    const csv = [
      'Aristotle,Book A title,quote one,Some Work,,,,,,,',
      'Plato,Book B title,quote "two, with comma",Other Work,,,,,,,',
    ].join('\n')
    expect(looksLikePdfOrBinary(csv)).toBeNull()

    const tsv = 'Article 1\tParagraph one\thttps://x.com/1\t\tTitle 1\nArticle 2\t"line one\nline two"\thttps://x.com/2\t\tTitle 2'
    expect(looksLikePdfOrBinary(tsv)).toBeNull()

    const clippings = [
      'Meditations (Marcus Aurelius)',
      '- Your Highlight on Page 3 | Location 40-42 | Added on Friday, 1 January 2021 09:00:00',
      '',
      'Begin the morning by saying to thyself.',
      '==========',
    ].join('\n')
    expect(looksLikePdfOrBinary(clippings)).toBeNull()

    const notebookHtml = '<div class="bookTitle">Meditations</div><div class="noteText">Begin the morning &amp; say it.</div>'
    expect(looksLikePdfOrBinary(notebookHtml)).toBeNull()
  })

  it('passes unicode text with accents and smart quotes', () => {
    expect(looksLikePdfOrBinary('café — “résumé” naïve\nsecond líne with émojis 🎉')).toBeNull()
  })
})
