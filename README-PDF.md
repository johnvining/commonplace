# PDF storage + highlighting (test version)

Branch `feat/pdf-annotations`. Server + web only. Not pushed, not
deployed — review locally first.

A PDF is an attachment to a Work, like Article text. There is no
separate PDF library. The original bytes are immutable on the
server filesystem; highlights live in Mongo as Note anchors and are
drawn over the page by the client. Nothing is ever written into the
PDF file.

## Run the trial locally

Needs a local Mongo you already have (this branch adds no test or
dev database tooling). From the repo root:

```sh
cd server && npm ci
npm run dev   # API on :3000; PDFs go in <imageStorePath>/pdfs
cd ../site && npm ci && npm run dev       # Parcel dev server
```

Sign in, open any Work, use **Add PDF** (picker or drag-and-drop),
then **Read PDF**. Select text on a page: the highlight and its Note
are created at once, with the article-reader bar (take / ideas /
piles / undo). Click an existing mark to edit or delete it.
Cmd/Ctrl+Z undoes a just-made highlight while the bar is up.

**Draw** turns page drags into freehand ink: the first stroke on a
page creates a mark + Note at once, further strokes on that page
join the same mark until Done, Draw off, or a stroke on another
page. Typed marginalia goes in the bar's take (the space under the
mark, shown in the Highlights panel and on the Note). There is no
handwriting recognition; the strokes themselves are the record.

## Environment

| Var | Default | Meaning |
|---|---|---|
| `PDF_STORE_PATH` | `<imageStorePath>/pdfs` | Where PDF bytes live: same volume and backup as note images (like `scans/`). `devconfig`/`prodconfig` may set `pdfStorePath` instead; the env var wins. |

Upload cap is 200 MB (`PDF_MAX_BYTES` in
`server/src/utils/pdfStorage.ts`). The pdf router carries its own
upload middleware; image uploads keep their 20 MB cap.

## Data model

Bytes: `<PDF_STORE_PATH>/ab/cd/<sha256>.pdf` — content-addressed,
sharded by hash prefix, stored once per distinct file.

Mongo `pdfFiles` (one doc per distinct bytes per user):

- `sha256`, `filename`, `size`, `pageCount` (best-effort at upload;
  the viewer reports the true count on open), `works[]`, `user`
- `highlights[]`: `{ note, work, page, rects[{x,y,w,h}], quote,
  color, kind, strokes?, createdAt }` — rects are normalized 0–1
  page coordinates, one per line of the selection. `kind` is
  `text`, `ocr` (dragged region), or `ink` (freehand: `strokes[]`
  of `{points[{x,y}], width}`, width as a fraction of page width,
  quote empty, and `rects` holds the strokes' bounding box for
  panel/chip code; clients paint the strokes, never the box). The
  Note holds the quote as its text plus take/ideas/piles, filed
  under the Work with `Note.page` set, so highlights search and
  embed like any note. For ink, marginalia is the Note's take.
- `readingPosition`: `{ page, updatedAt }` or null — where reading
  stopped, synced across devices. Clients stamp each save with
  their own clock; the latest stamp wins and a stale write is
  refused (`applied: false`, winning position returned), so
  merely opening a PDF never outranks a device actively reading
  it. `updatedAt: 0` means age unknown (a position seeded from a
  client's pre-sync local store) and loses to any stamped one.

Uploading the same bytes again returns the existing record
(`existed: true`) and links the Work if new. Deleting a PDF record
keeps its highlight Notes and unlinks the bytes only when no other
record references the same hash. Deleting a highlight deletes its
Note too (`?deleteNote=0` keeps the Note, removing only the mark).

## Endpoints (auth required, same as article endpoints)

| Method | Path | Does |
|---|---|---|
| POST | `/api/pdf` | Multipart `pdf=<file>`, `workId=<id>`. Validates `%PDF-` magic + size. |
| GET | `/api/pdf/by-work/:workId` | PDFs attached to a Work. |
| GET | `/api/pdf/:id` | Metadata + linked Work names. |
| PUT | `/api/pdf/:id` | `{pageCount}` — viewer reports true count. |
| GET | `/api/pdf/:id/file` | Bytes with Range + ETag (ETag = sha256). |
| GET | `/api/pdf/:id/position` | `{position: {page, updatedAt} \| null}`. Also on the record from `GET /api/pdf/:id`. |
| PUT | `/api/pdf/:id/position` | `{page, updatedAt?}` — epoch ms or ISO; omitted = server now. Returns `{position, applied}`; latest stamp wins. |
| DELETE | `/api/pdf/:id` | Record + anchors; Notes kept. |
| GET | `/api/pdf/:id/highlights` | Anchors in page order, with Note take/ideas/piles. |
| POST | `/api/pdf/:id/highlight` | `{page, rects, quote, color?, kind?, strokes?, workId?, take?, ideaIds?, newIdeaNames?, pileIds?, newPileNames?}` — creates Note + anchor. Same passage again returns `existed: true` (ink marks are never deduped). `kind: 'ink'` carries `strokes` instead of a quote; `rects` is derived server-side. |
| PUT | `/api/pdf/:id/highlight/:highlightId` | `{quote?, noteId?, strokes?}` — fill/edit an OCR quote, repoint the anchor at another Note, or grow an ink mark (full stroke list; bounding rect re-derived). |
| DELETE | `/api/pdf/:id/highlight/:highlightId` | Anchor + its Note. |
| POST | `/api/pdf/index-text` | `{pdfId?, dryRun?, force?, limit?}` — chunk + embed text layers for search. `dryRun` defaults true (counts + cost estimate only). |

## Search inside PDFs

The file's own text layer is chunked per page and embedded
(`text-embedding-3-small`, 256 dimensions, the same as notes) into
Mongo `pdfChunks` on upload, in the background. No OCR: a scanned
PDF with no text layer indexes to zero chunks and contributes
nothing. Backfill for older attachments:
`cd server && npm run index-pdf-text` (dry-run counts and cost
estimate; `-- --apply` writes, `--force` re-checks every file —
unchanged chunks are never re-embedded).

Unified find search (`POST /api/note/unified-search`) returns PDF
passages as `type: "pdf"` results, hybrid keyword + semantic like
notes, in the same ranked list. Weighting, not a partition: a
relevant passage surfaces, but at equal relevance a note outranks
raw PDF text (weight 0.55) and a note that is an active highlight
outranks both (weight 1.25). A passage already held as a highlight
Note is suppressed in favour of that Note. The web find view links
each passage into the reader at its page.

## Web viewer

`/pdf/:id`, lazy-loaded (PDF.js is its own ~480 KB chunk + worker;
the rest of the site does not pay for it). Fit-width by default,
zoom buttons, page indicator, link back to the Work, Original opens
the raw file. Pages render lazily near the viewport (canvas +
transparent text layer, devicePixelRatio capped at 2); PDF.js
fetches byte ranges, so page 1 does not wait for a whole book.
Highlight overlay is optimistic: the mark shows before the server
answers. Reading position resumes from the server copy (latest
stamp against this browser's stamped local copy, which is the
fallback when a save fails and the seed pushed up on first open);
saves are debounced and flushed on page hide, and the reader
never polls, so a position saved on another device applies on
next open rather than yanking this one mid-session.

## Deferred (not in this version)

- iOS / Mac clients (PDFKit drawing the same anchor JSON)
- OCR for scanned PDFs (no text layer = no selection yet)
- Underline, sticky comments; ink colors/widths, eraser
- Export with standard `/Highlight` annotations baked into a copy,
  and import of existing PDF annotations
- Highlights list/filter in the reader
- Pre-download of current-reading PDFs for offline

## Known limits

- A selection that crosses a page break anchors to the start page
  only; the quote still carries the full selected text.
- Rendered pages are kept in the DOM once rendered; a very long
  document scrolled end-to-end holds many canvases. Fine for
  papers, watch it on a 1,000-page scan.
- PDFs whose fonts are not embedded may render with substitute
  fonts: PDF.js standard-font data is not bundled yet. Most papers
  and books embed their fonts.
- One highlight color (yellow). The schema carries `color` for
  import/later use; meaning goes in ideas and piles.
- Deleting a highlight Note from its Note page leaves the anchor;
  the highlights list filters those out rather than deleting them.
- No linearization on ingest; range requests still work, but a
  linearized file would open faster on a slow link.
