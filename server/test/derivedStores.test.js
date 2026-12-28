// Pure tests for the derived-stores registry (#624): no setup.js,
// no Mongo, no network, never mongodb-memory-server.
import { describe, expect, it } from 'vitest'
import {
  BACKUP_EXCLUDE_ENV,
  DERIVED_STORES,
  backupExclusionPlan,
  mongodumpExcludeArgs,
  regenerableStores,
} from '../src/utils/derivedStores.js'

const byName = Object.fromEntries(DERIVED_STORES.map((s) => [s.name, s]))

describe('DERIVED_STORES registry', () => {
  it('marks image-store canonical and pdfchunks/tts-cache regenerable', () => {
    expect(byName['image-store volume'].kind).toBe('canonical')
    expect(byName['pdfchunks collection'].kind).toBe('regenerable')
    expect(byName['tts-cache volume'].kind).toBe('regenerable')
    expect(byName['note embeddings'].kind).toBe('regenerable')
  })

  it('covers the audited stores: pdfchunks, tts-cache, image-store', () => {
    const names = DERIVED_STORES.map((s) => s.name).join(' ')
    expect(names).toContain('pdfchunks')
    expect(names).toContain('tts-cache')
    expect(names).toContain('image-store')
  })

  it('gives every regenerable store a source and a rebuild path', () => {
    for (const store of DERIVED_STORES) {
      if (store.kind === 'regenerable') {
        expect(store.derivedFrom).toBeTruthy()
        expect(store.rebuild).toBeTruthy()
      } else {
        expect(store.rebuild).toBeNull()
        expect(store.backupCollection).toBeUndefined()
        expect(store.backupVolume).toBeUndefined()
      }
    }
  })

  it('names a tested rebuild command/path per regenerable store', () => {
    expect(byName['pdfchunks collection'].rebuild).toBe(
      'npm run index-pdf-text -- --apply --force'
    )
    expect(byName['tts-cache volume'].rebuild).toContain('ensureTtsBuffer')
    expect(byName['note embeddings'].rebuild).toContain(
      'refreshStaleEmbeddings'
    )
    expect(regenerableStores().map((s) => s.name)).toEqual([
      'pdfchunks collection',
      'tts-cache volume',
      'note embeddings',
    ])
  })
})

describe('backupExclusionPlan', () => {
  it('excludes nothing by default or for non-"1" flag values', () => {
    const empty = { excludeCollections: [], excludeVolumes: [] }
    expect(backupExclusionPlan({})).toEqual(empty)
    expect(backupExclusionPlan({ [BACKUP_EXCLUDE_ENV]: '0' })).toEqual(empty)
    expect(backupExclusionPlan({ [BACKUP_EXCLUDE_ENV]: 'true' })).toEqual(empty)
    expect(backupExclusionPlan({ [BACKUP_EXCLUDE_ENV]: '' })).toEqual(empty)
  })

  it('excludes only regenerable stores when the flag is 1', () => {
    const plan = backupExclusionPlan({ [BACKUP_EXCLUDE_ENV]: '1' })
    expect(plan.excludeCollections).toEqual(['pdfchunks'])
    expect(plan.excludeVolumes).toEqual(['tts-cache'])
    expect(plan.excludeVolumes).not.toContain('image-store')
    // Note embeddings travel with the canonical notes collection.
    expect(plan.excludeCollections).not.toContain('notes')
  })

  it('derives the plan from regenerable registry entries only', () => {
    const plan = backupExclusionPlan({ [BACKUP_EXCLUDE_ENV]: '1' })
    const allowed = new Set(
      regenerableStores().flatMap((s) =>
        [s.backupCollection, s.backupVolume].filter(Boolean)
      )
    )
    for (const name of [...plan.excludeCollections, ...plan.excludeVolumes]) {
      expect(allowed.has(name)).toBe(true)
    }
  })

  it('renders mongodump exclude args from the plan', () => {
    expect(mongodumpExcludeArgs({ excludeCollections: [], excludeVolumes: [] })).toEqual([])
    expect(
      mongodumpExcludeArgs(backupExclusionPlan({ [BACKUP_EXCLUDE_ENV]: '1' }))
    ).toEqual(['--excludeCollection=pdfchunks'])
  })
})
