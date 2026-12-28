# Derived stores: registry, rebuild, backup exclusion

Follow-up to the storage duplication audit (#624). The registry
in code is `server/src/utils/derivedStores.ts`; this file is the
operator summary. Field-level canonical/derived rules live in
FIELD_REGISTRY.md.

| Store | Kind | Derived from | Rebuild |
| --- | --- | --- | --- |
| Mongo collections (notes, works, articles, ...) | canonical | — | restore from backup |
| `image-store` volume (PDF bytes, scans, note images) | canonical | — | restore from backup; uploaded bytes exist nowhere else |
| `pdfchunks` collection | regenerable | PDF bytes in image-store | `npm run index-pdf-text -- --apply --force` in the server container (dry-run counts + cost estimate without `--apply`) |
| `tts-cache` volume | regenerable | article markdown | re-renders on Listen/Prepare and via `ensureTtsBuffer`; no batch re-render by design, because that would re-bill every article at once |
| note embeddings | regenerable | note text + names | `refreshStaleEmbeddings`, run by `scheduleEmbeddingRefresh` on startup and after note writes |

Regenerable is not free: rebuilding pdfchunks re-embeds every
chunk, and rebuilding the TTS cache re-bills audio synthesis and
makes first listens wait. That cost is why both are backed up by
default.

## Backup exclusion flag

Backups include everything by default. The pure plan in
`server/src/utils/derivedStores.ts` (`backupExclusionPlan`,
covered by `server/test/derivedStores.test.js`) is the contract
a backup job consumes:

    BACKUP_EXCLUDE_REGENERABLE=1

Only the exact value `1` turns exclusion on. With it on, the plan
excludes only regenerable stores: `pdfchunks` from Mongo (see
`mongodumpExcludeArgs` for the `--excludeCollection=` flags) and
the `tts-cache` volume from volume snapshots. Note embeddings
travel with the canonical notes collection and are not excluded.
Canonical stores (the rest of Mongo, `image-store`) are never
excluded, whatever the flag says.

The daily backup job lives outside this repo, so wiring the flag
into it is an operator step: read the plan's collections/volumes
for that run, and record exclusion in the snapshot manifest so a
restore knows the derived stores must be rebuilt.

Whether to actually turn exclusion on is an owner decision,
tracked outside this registry.
