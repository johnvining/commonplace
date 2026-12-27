# Field registry: canonical, derived, deprecated

Storage duplication audit follow-up (#623). One canonical home per
fact; everything else is derived on read, an explicitly invalidated
cache, or deprecated. No bulk data deletion: removing a deprecated
field from stored documents needs its own migration with
before/after counts.

| Field | Class | Canonical source / rule |
| --- | --- | --- |
| `articles.highlights[].text` | deprecated copy | The highlight's Note text. New anchors do not store it; the article serializer derives `text` from the note (`utils/articleDerived.ts`), falling back to the stored copy only when the note is gone. |
| `articles.position` | canonical | The one reading/listening spot (char offset + anchor). |
| `articles.progress`, `articles.tts.positionSeconds` | derived cache | Derived from `position` on every position write (`articlePosition.controllers.ts`) so queue lists stay cheap; the full serializer derives `position.progress`/`positionSeconds` on read. |
| `articles.wordCount`, `articles.readingMinutes` | derived cache | Recomputed in the same write by every markdown writer; `readingMinutes` is a pure function of `wordCount`. List payloads must not load body text per row. |
| `works.ideas` | canonical | Work-level idea filing is a live feature (web work page, native models) even though stored data is currently empty; ideas on a work's notes are a separate, note-level filing. Not a mirror. |
| `pdffiles.work` | absent | No such field in the schema and no writer; `pdffiles.works[]` is canonical. Any legacy stored value is inert and removal is migration-only. |
| `pdffiles.highlights[].quote` | anchor geometry | The PDF anchor's own quote snapshot, used to draw/search the mark on the page; the Note remains the record of the quote text. |
| `notes.authors`, `notes.piles` | canonical | A note's own filing. Notes without a work have no other home for these; highlight creation snapshots work authors onto the new note as provenance, after which the note's fields are edited independently. Not mirrors. |
| `editionitems` story fields (`title`, `url`, `markdown`, `wordCount`, ...) | canonical for unlinked items | Most edition items have no linked article/work, so the item is the only record of the story. `article`/`work` refs, when present, link the saved copy; the item fields remain the edition's snapshot of what was ranked and shown. |
| note counts on works/ideas/piles/authors | derived on read | `utils/noteCounts.ts`; never stored. This is the pattern new counts follow. |

Rules for new fields:

- Derive on read by default.
- Persist a derived value only as a named cache with its
  invalidation write identified here and in the schema comment.
- Deprecating a field means: stop writing it, derive reads from
  the canonical source, keep the stored value as fallback until a
  counted migration removes it.
