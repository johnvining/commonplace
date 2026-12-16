import fs from 'fs/promises'
import { Types } from 'mongoose'
import PdfFile from './pdf.model.js'
import PdfChunk from './pdfChunk.model.js'
import config from '../../config/index.js'
import { pdfPathForHash } from '../../utils/pdfStorage.js'
import { chunkPageText, pageTextFromItems } from '../../utils/pdfText.js'
import { generateBatchEmbeddings, hashContent } from '../../utils/embeddings.js'
import { replacePdfChunksInCache } from '../../utils/pdfChunkCache.js'

// Index an attached PDF's own text layer for search: extract per
// page with pdfjs, chunk, embed (text-embedding-3-small, 256
// dimensions — the same model and size as note embeddings, so a
// query embedding ranks both), and store the chunks in pdfChunks.
// No OCR anywhere: a page with no text layer contributes nothing,
// and a fully scanned PDF indexes to zero chunks.
//
// Idempotent: chunk hashes are compared with the stored set, so
// re-indexing an unchanged file makes no embedding calls. Without
// an OpenAI key the chunks are still stored (keyword search works)
// with empty embeddings, and a later pass with a key fills them in.

export interface PdfIndexResult {
  pdfId: string
  pages: number
  pagesWithText: number
  chunks: number
  chars: number
  embedded: number
  unchanged: boolean
  dryRun: boolean
}

export interface PdfIndexAllResult {
  pdfs: number
  indexed: number
  unchanged: number
  failed: number
  pages: number
  pagesWithText: number
  chunks: number
  chars: number
  embedded: number
  // Rough pre-flight numbers for the embedding bill:
  // text-embedding-3-small is $0.02 per 1M tokens, English text
  // runs about 4 chars per token.
  estimatedTokens: number
  estimatedCostUsd: number
  dryRun: boolean
  failures: { pdfId: string; error: string }[]
}

const EMBED_BATCH = 64
// A page with less text than this is a scan, a plate, or a blank —
// its scraps (a folio number, a caption fragment) are not passages.
const MIN_PAGE_CHARS = 40

interface ExtractedChunk {
  page: number
  chunkIndex: number
  text: string
  hash: string
}

async function extractChunks(sha256: string): Promise<{
  pages: number
  pagesWithText: number
  chunks: ExtractedChunk[]
  chars: number
}> {
  const bytes = await fs.readFile(pdfPathForHash(config.pdfStorePath, sha256))
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  })
  const doc = await loadingTask.promise
  const chunks: ExtractedChunk[] = []
  let pagesWithText = 0
  let chars = 0
  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum)
      const textContent = await page.getTextContent()
      const text = pageTextFromItems(textContent.items as any[])
      if (text.length < MIN_PAGE_CHARS) continue
      pagesWithText++
      chars += text.length
      chunkPageText(text).forEach((chunkText, chunkIndex) => {
        chunks.push({
          page: pageNum,
          chunkIndex,
          text: chunkText,
          hash: hashContent(chunkText),
        })
      })
    }
  } finally {
    await loadingTask.destroy().catch(() => {})
  }
  return { pages: doc.numPages, pagesWithText, chunks, chars }
}

export async function indexPdfText(
  pdfId: string,
  opts: { dryRun?: boolean } = {}
): Promise<PdfIndexResult> {
  const dryRun = opts.dryRun === true
  if (!Types.ObjectId.isValid(pdfId)) throw new Error('Invalid pdf id')
  const pdf = await PdfFile.findById(pdfId).select('sha256').lean()
  if (!pdf) throw new Error('PDF not found')

  const { pages, pagesWithText, chunks, chars } = await extractChunks(pdf.sha256)
  const result: PdfIndexResult = {
    pdfId,
    pages,
    pagesWithText,
    chunks: chunks.length,
    chars,
    embedded: 0,
    unchanged: false,
    dryRun,
  }
  if (dryRun) return result

  const existing = await PdfChunk.find({ pdf: pdf._id })
    .select('embeddingHash embedding')
    .lean()
  const existingHashes = existing.map((c) => c.embeddingHash).sort()
  const newHashes = chunks.map((c) => c.hash).sort()
  const sameChunks =
    existingHashes.length === newHashes.length &&
    existingHashes.every((h, i) => h === newHashes[i])
  const allEmbedded = existing.every((c) => (c.embedding as number[])?.length > 0)
  if (sameChunks && (allEmbedded || !config.secrets.openaikey)) {
    result.unchanged = true
    await PdfFile.updateOne(
      { _id: pdf._id },
      {
        $set: {
          textIndexedAt: new Date(),
          textChunkCount: chunks.length,
          textCharCount: chars,
        },
      },
      { timestamps: false }
    )
    return result
  }

  // Embed before touching the stored index, so a failed embedding
  // pass leaves the previous chunks searchable.
  let embeddings: number[][] = chunks.map(() => [])
  if (config.secrets.openaikey && chunks.length) {
    embeddings = []
    for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
      const batch = chunks.slice(i, i + EMBED_BATCH)
      embeddings.push(...(await generateBatchEmbeddings(batch.map((c) => c.text))))
    }
    result.embedded = chunks.length
  }

  await PdfChunk.deleteMany({ pdf: pdf._id })
  const docs = chunks.map((chunk, i) => ({
    _id: new Types.ObjectId(),
    pdf: pdf._id,
    page: chunk.page,
    chunkIndex: chunk.chunkIndex,
    text: chunk.text,
    embedding: embeddings[i] ?? [],
    embeddingHash: chunk.hash,
  }))
  if (docs.length) await PdfChunk.insertMany(docs)
  await PdfFile.updateOne(
    { _id: pdf._id },
    {
      $set: {
        textIndexedAt: new Date(),
        textChunkCount: chunks.length,
        textCharCount: chars,
      },
    },
    { timestamps: false }
  )
  replacePdfChunksInCache(
    pdfId,
    docs.map((d) => ({ id: String(d._id), page: d.page, embedding: d.embedding }))
  )
  return result
}

// Backfill / re-index pass over attached PDFs, one at a time so a
// big book's extraction never piles up beside another's. By
// default only PDFs never indexed (or indexed to no chunks before
// this feature existed — textIndexedAt is the marker) are touched;
// force re-checks every file, which is still free for unchanged
// chunks. dryRun extracts and counts only: no writes, no embedding
// calls, and the result carries the estimated embedding cost.
export async function indexAllPdfText(
  opts: { dryRun?: boolean; force?: boolean; limit?: number } = {}
): Promise<PdfIndexAllResult> {
  const dryRun = opts.dryRun === true
  const filter = opts.force ? {} : { textIndexedAt: null }
  const query = PdfFile.find(filter).select('_id').sort({ createdAt: 1 }).lean()
  if (opts.limit && opts.limit > 0) query.limit(opts.limit)
  const pdfs = await query

  const total: PdfIndexAllResult = {
    pdfs: pdfs.length,
    indexed: 0,
    unchanged: 0,
    failed: 0,
    pages: 0,
    pagesWithText: 0,
    chunks: 0,
    chars: 0,
    embedded: 0,
    estimatedTokens: 0,
    estimatedCostUsd: 0,
    dryRun,
    failures: [],
  }
  for (const pdf of pdfs) {
    try {
      const r = await indexPdfText(String(pdf._id), { dryRun })
      total.indexed++
      if (r.unchanged) total.unchanged++
      total.pages += r.pages
      total.pagesWithText += r.pagesWithText
      total.chunks += r.chunks
      total.chars += r.chars
      total.embedded += r.embedded
    } catch (e: any) {
      total.failed++
      total.failures.push({
        pdfId: String(pdf._id),
        error: e?.message || String(e),
      })
      console.error('[pdf-search] index failed for', String(pdf._id), e)
    }
  }
  total.estimatedTokens = Math.round(total.chars / 4)
  total.estimatedCostUsd =
    Math.round((total.estimatedTokens / 1_000_000) * 0.02 * 10000) / 10000
  return total
}

// Upload-time indexing: background, never blocks or fails the
// upload, like highlight matching beside it.
export function indexPdfTextInBackground(pdfId: string) {
  void indexPdfText(pdfId)
    .then((r) => {
      if (!r.unchanged) {
        console.log(
          `pdf text index: ${r.chunks} chunks from ${r.pagesWithText}/${r.pages} pages (pdf ${pdfId})`
        )
      }
    })
    .catch((e) => console.error('pdf text index failed', e))
}
