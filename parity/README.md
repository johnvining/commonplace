# Parity fixtures (U0)

Deterministic seed data and golden API payloads for the parity harness
(see `PARITY_ARCHITECTURE_PLAN.md` §3 U0 and §4). Generated files — do not
hand-edit; regenerate instead.

## Regenerate

```sh
cd server && npm run build && node scripts/export-fixtures.mjs
```

This boots an in-memory Mongo and the compiled app, seeds through the real
API (`server/scripts/parity-seed-core.mjs`, following `server/test/setup.js`
patterns), and rewrites `fixtures.json` + `golden/*.json`.

## Run the seeded server standalone

```sh
cd server && npm run build && node scripts/parity-seed.mjs --serve          # :3000
cd server && node scripts/parity-seed.mjs --serve --port 3210               # other port
```

Login: `commonplace` / `testpass`. The database is in-memory and vanishes
when the process exits. Point the native apps at it with the launch
arguments `-UITesting -UITestServerURL http://localhost:3000/api`
(see `native/Sources/CommonplaceApp/UITestSupport.swift`).

## What's seeded (stable keys in `fixtures.json`)

Long/short/empty/image notes, a starred note, an overdue-review note
(fixed dates: reviewed 2026-01-01, due 2026-01-08), a BC year (-384 on
Aristotle and on the long note), a work with separate
authors/editors/translators, an empty pile, a main pile named
`Piece: Parity Piece` (exercises the pile-name prefix split) with a
running writing timer (`2026-01-15T09:00:00Z`) and one logged 45-minute
reading entry, retired and merged-alias nick fixtures, two confirmed
pins, and one client-side pending pin op (`pin-pending-op.json`) —
pending pins exist only in a client queue, never on the server.

Names, texts, years, and the dates in `fixedDates` are identical on every
run. Mongo `_id`s, nick keys, image filename prefixes, and server-set
timestamps (e.g. a retired nick's `retiredAt`) vary per run, so consumers
must resolve entities through the manifest keys, not literal ids. The
OpenAI key is blank during seeding, so no embedding/OCR work runs.

## Consumers

- `server/test/paritySeed.test.js` — seeds in-process (via `setup.js`) and
  asserts the dataset + export shapes.
- `site/test/parityFixtures.test.tsx` — reads the committed files.
- `native/Tests/CommonplaceKitTests/ParityFixtureDecodingTests.swift` —
  decodes every golden payload into the Kit models.

If an API shape changes deliberately, regenerate and update the asserting
tests in the same commit.
