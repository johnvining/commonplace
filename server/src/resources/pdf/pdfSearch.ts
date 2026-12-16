import PdfFile from './pdf.model.js'
import PdfChunk from './pdfChunk.model.js'
import Work from '../work/work.model.js'
import { cosineSimilarity } from '../../utils/embeddings.js'
import { getPdfChunkCache } from '../../utils/pdfChunkCache.js'
import {
  chunkCoveredByHighlight,
  rankPdfChunks,
  snippetForQuery,
  type PdfChunkCandidate,
} from '../../utils/pdfText.js'
import { escapeRegexInput, sanitizeSearchInput } from '../../utils/searchInput.js'

// Search inside attached PDFs' text layers (see pdfTextIndex.ts),
// for the unified find search. Same hybrid shape as note search —
// Mongo $text + exact phrase for keyword, cosine over chunk
// embeddings for semantic. The caller weights passages below notes
// and actively highlighted material at equal relevance, and a
// passage already held as a highlight Note is suppressed entirely
// in favour of that Note.

export interface PdfSearchResult {
  _id: string
  pdfId: string
  page: number
  filename: string
  snippet: string
  work: {
    _id: string
    name?: string
    year?: number | null
    authors: { _id: string; name?: string }[]
  } | null
  _semantic: boolean
  _hybridScore: number
}

const SEMANTIC_MIN = 0.38
const KEYWORD_LIMIT = 50

export async function searchPdfChunks(
  rawQuery: string,
  queryEmbedding: number[] | null,
  limit = 10
): Promise<PdfSearchResult[]> {
  const query = sanitizeSearchInput(rawQuery).trim()
  if (!query) return []
  const phrase = query.replace(/"/g, '').trim()

  const [textHits, phraseHits] = await Promise.all([
    PdfChunk.find(
      { $text: { $search: query.replace(/\\/g, '\\\\') } },
      { score: { $meta: 'textScore' } }
    )
      .select('-embedding')
      .sort({ score: { $meta: 'textScore' } })
      .limit(KEYWORD_LIMIT)
      .lean()
      .exec() as Promise<any[]>,
    phrase
      ? (PdfChunk.find({ text: new RegExp(escapeRegexInput(phrase), 'i') })
          .select('-embedding')
          .limit(KEYWORD_LIMIT)
          .lean()
          .exec() as Promise<any[]>)
      : Promise.resolve([] as any[]),
  ])

  const maxText = Math.max(1, ...textHits.map((c) => c.score || 0))
  const chunksById = new Map<string, any>()
  const candidates = new Map<string, PdfChunkCandidate>()
  const addCandidate = (chunk: any, keyword: number, semantic: number) => {
    const id = String(chunk._id ?? chunk.id)
    if (chunk.text) chunksById.set(id, chunk)
    const prev = candidates.get(id)
    candidates.set(id, {
      id,
      pdfId: String(chunk.pdf ?? chunk.pdfId),
      page: chunk.page,
      keyword: Math.max(prev?.keyword ?? 0, keyword),
      semantic: Math.max(prev?.semantic ?? 0, semantic),
    })
  }
  for (const c of textHits) addCandidate(c, (c.score || 0) / maxText, 0)
  // Exact phrase hits outrank text scores, as in note search.
  for (const c of phraseHits) addCandidate(c, 1, 0)

  if (queryEmbedding) {
    const cache = await getPdfChunkCache()
    for (const [id, entry] of cache) {
      if (entry.embedding.length !== queryEmbedding.length) continue
      const score = cosineSimilarity(queryEmbedding, entry.embedding)
      if (score >= SEMANTIC_MIN) {
        addCandidate({ id, pdfId: entry.pdfId, page: entry.page }, 0, score)
      }
    }
  }

  // Rank with headroom: highlight suppression below can drop some.
  const ranked = rankPdfChunks([...candidates.values()], { limit: limit * 3 })
  if (!ranked.length) return []

  const missingIds = ranked.map((r) => r.id).filter((id) => !chunksById.has(id))
  if (missingIds.length) {
    const docs = await PdfChunk.find({ _id: { $in: missingIds } })
      .select('-embedding')
      .lean()
      .exec()
    for (const doc of docs) chunksById.set(String(doc._id), doc)
  }

  const pdfIds = [...new Set(ranked.map((r) => r.pdfId))]
  const pdfs = await PdfFile.find({ _id: { $in: pdfIds } })
    .select('filename works highlights')
    .lean()
    .exec()
  const pdfById = new Map(pdfs.map((p) => [String(p._id), p]))

  const workIds = [
    ...new Set(pdfs.flatMap((p) => (p.works ?? []).map(String))),
  ]
  const works = workIds.length
    ? await Work.find({ _id: { $in: workIds } })
        .select('name year authors')
        .populate('authors', 'name')
        .lean()
        .exec()
    : []
  const workById = new Map(works.map((w: any) => [String(w._id), w]))

  const results: PdfSearchResult[] = []
  const perPdf = new Map<string, number>()
  for (const r of ranked) {
    const chunk = chunksById.get(r.id)
    const pdf = pdfById.get(r.pdfId)
    if (!chunk || !pdf) continue
    // Already a highlight Note on this file: the Note result is
    // the one to show, never the raw passage under it.
    const quotes = (pdf.highlights ?? [])
      .filter((h) => h.page === r.page)
      .map((h) => h.quote)
    if (chunkCoveredByHighlight(chunk.text, quotes)) continue
    if ((perPdf.get(r.pdfId) ?? 0) >= 2) continue
    perPdf.set(r.pdfId, (perPdf.get(r.pdfId) ?? 0) + 1)

    const work: any = (pdf.works ?? [])
      .map((w) => workById.get(String(w)))
      .find(Boolean)
    results.push({
      _id: r.id,
      pdfId: r.pdfId,
      page: r.page,
      filename: pdf.filename,
      snippet: snippetForQuery(chunk.text, query),
      work: work
        ? {
            _id: String(work._id),
            name: work.name,
            year: work.year ?? null,
            authors: (work.authors ?? []).map((a: any) => ({
              _id: String(a._id),
              name: a.name,
            })),
          }
        : null,
      _semantic: r.semanticOnly,
      _hybridScore: r.hybrid,
    })
    if (results.length >= limit) break
  }
  return results
}
