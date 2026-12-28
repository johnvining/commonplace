// Registry of data stores: canonical vs regenerable (#624).
// Pure data + pure planning; backup and rebuild tooling should
// read their rules from here (see DERIVED_STORES.md).
//
// Regenerable does not mean free: rebuilding pdfchunks re-embeds
// (embedding cost) and rebuilding the TTS cache re-renders audio
// (synthesis cost). Whether backups actually exclude regenerable
// stores is an owner decision; the flag below only makes it
// possible, default off.

export type StoreKind = 'canonical' | 'regenerable'

export interface DerivedStore {
  name: string
  kind: StoreKind
  /** Where it lives: a Mongo collection or a named volume. */
  location: string
  /** What it is derived from; null for canonical stores. */
  derivedFrom: string | null
  /** Rebuild command; null for canonical stores. */
  rebuild: string | null
  /** Cost/risk note for rebuilding. */
  rebuildNote: string
  /** Mongo collection a backup may exclude for this store, if any. */
  backupCollection?: string
  /** Named volume a backup may exclude for this store, if any. */
  backupVolume?: string
}

export const DERIVED_STORES: DerivedStore[] = [
  {
    name: 'mongo collections (notes, works, articles, ...)',
    kind: 'canonical',
    location: 'mongo database',
    derivedFrom: null,
    rebuild: null,
    rebuildNote: 'The record itself; restore from backup.',
  },
  {
    name: 'image-store volume',
    kind: 'canonical',
    location: 'image-store volume (PDF bytes, scans, note images)',
    derivedFrom: null,
    rebuild: null,
    rebuildNote:
      'Uploaded bytes exist nowhere else; never exclude from backup.',
  },
  {
    name: 'pdfchunks collection',
    kind: 'regenerable',
    location: 'mongo collection pdfchunks',
    derivedFrom: 'PDF bytes in image-store (text layer, chunked + embedded)',
    rebuild: 'npm run index-pdf-text -- --apply --force',
    rebuildNote:
      'Dry-run by default without --apply; re-embedding costs per chunk. Scanned PDFs index to zero chunks (no OCR).',
    backupCollection: 'pdfchunks',
  },
  {
    name: 'tts-cache volume',
    kind: 'regenerable',
    location: 'tts-cache volume (rendered audio + alignment)',
    derivedFrom: 'Article markdown via the TTS render pipeline',
    rebuild:
      'Re-renders on demand (Listen/Prepare) and via ensureTtsBuffer (auto-prepare buffer) when enabled; no batch re-render command by design',
    rebuildNote:
      'Re-rendering re-bills synthesis; a cold cache means first listens wait and cost again.',
    backupVolume: 'tts-cache',
  },
  {
    name: 'note embeddings',
    kind: 'regenerable',
    location: 'notes.embedding / embeddingHash',
    derivedFrom: 'Note text + work/author names',
    rebuild:
      'refreshStaleEmbeddings re-embeds stale notes; scheduleEmbeddingRefresh runs it on server startup and after note writes',
    rebuildNote: 'Small; travels with the canonical notes collection.',
  },
]

export const BACKUP_EXCLUDE_ENV = 'BACKUP_EXCLUDE_REGENERABLE'

export interface BackupExclusionPlan {
  excludeCollections: string[]
  excludeVolumes: string[]
}

/**
 * Which regenerable stores a backup may skip. Only when the flag
 * is exactly "1"; canonical stores are never excluded, whatever
 * the flag says.
 */
export function regenerableStores(): DerivedStore[] {
  return DERIVED_STORES.filter((s) => s.kind === 'regenerable')
}

export function backupExclusionPlan(
  env: Record<string, string | undefined>
): BackupExclusionPlan {
  if (env[BACKUP_EXCLUDE_ENV] !== '1') {
    return { excludeCollections: [], excludeVolumes: [] }
  }
  const regenerable = regenerableStores()
  return {
    excludeCollections: regenerable
      .map((s) => s.backupCollection)
      .filter((v): v is string => Boolean(v)),
    excludeVolumes: regenerable
      .map((s) => s.backupVolume)
      .filter((v): v is string => Boolean(v)),
  }
}

/** mongodump flags for a plan, e.g. --excludeCollection=pdfchunks. */
export function mongodumpExcludeArgs(plan: BackupExclusionPlan): string[] {
  return plan.excludeCollections.map((c) => `--excludeCollection=${c}`)
}
