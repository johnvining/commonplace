import PdfChunk from '../resources/pdf/pdfChunk.model.js'

// In-memory view of PDF chunk embeddings for semantic search,
// mirroring embeddingCache.ts for notes. Indexing keeps it current
// through replacePdfChunks/removePdfChunks; it also reloads every
// RELOAD_MS, in the background, to pick up writes from other
// processes (the backfill CLI).
const RELOAD_MS = 10 * 60 * 1000

export interface CachedPdfChunk {
  pdfId: string
  page: number
  embedding: number[]
}

type Cache = Map<string, CachedPdfChunk>

let cache: Cache | null = null
let loadedAt = 0
let loadPromise: Promise<Cache> | null = null

async function loadAll(): Promise<Cache> {
  const docs = await PdfChunk.find(
    { embedding: { $exists: true, $ne: [] } },
    { embedding: 1, pdf: 1, page: 1 }
  )
    .lean()
    .exec()
  const map: Cache = new Map()
  for (const doc of docs) {
    map.set(String(doc._id), {
      pdfId: String(doc.pdf),
      page: doc.page,
      embedding: doc.embedding as number[],
    })
  }
  return map
}

function reload(): Promise<Cache> {
  if (!loadPromise) {
    loadPromise = loadAll()
      .then((m) => {
        cache = m
        loadedAt = Date.now()
        return m
      })
      .finally(() => {
        loadPromise = null
      })
  }
  return loadPromise
}

export async function getPdfChunkCache(): Promise<Cache> {
  if (!cache) return reload()
  if (Date.now() - loadedAt > RELOAD_MS) {
    reload().catch((e) => console.error('[pdf-search] chunk cache reload failed', e))
  }
  return cache
}

// Swap one PDF's cached chunks for its freshly indexed set.
export function replacePdfChunksInCache(
  pdfId: string,
  chunks: { id: string; page: number; embedding: number[] }[]
): void {
  if (!cache) return
  for (const [id, entry] of cache) {
    if (entry.pdfId === pdfId) cache.delete(id)
  }
  for (const chunk of chunks) {
    if (chunk.embedding.length) {
      cache.set(chunk.id, { pdfId, page: chunk.page, embedding: chunk.embedding })
    }
  }
}

export function removePdfChunksFromCache(pdfId: string): void {
  if (!cache) return
  for (const [id, entry] of cache) {
    if (entry.pdfId === pdfId) cache.delete(id)
  }
}
