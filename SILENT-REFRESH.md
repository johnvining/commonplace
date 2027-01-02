# Silent auto-refresh

Every surface that shows server data refreshes itself silently.
No surface needs a manual Refresh button for data freshness; the
standalone-app Refresh button remains only as a bundle-reload
fallback.

## Contract

- Poll every 45 seconds while the surface is active (30-60s range).
  Skip while hidden/backgrounded; catch up on return. Never overlap
  cycles; a failed cycle keeps the stale data and says nothing.
- Publish only on change: identical data does not re-render.
- No loading UI, and no layout, selection, or focus shift. Selection
  and focus are remapped by id after a publish.
- Skip a cycle while editing, confirming, picking, or while a text
  selection is active. Defer a cycle that would remove the focused
  row or replace a scrolled article body.
- First paint is final order (2026-12-29 audit): no view paints a
  cached, local, previous-record, or partial list and then
  replaces it with a different list or order. Lists wait for
  their data (or paint the cache only in the settled order),
  every server/client sort ends in a unique tiebreaker, only the
  latest in-flight request for a list may publish, and routes
  remount per pathname so a previous record never paints under a
  new URL.
- Entity pages hold their first paint (#641): Author, Work, and
  Pile paint nothing until every section that sits above another
  section has settled (Author: header/nick, works, credits,
  notes-about, and the author-only notes chained after works;
  Work: header, scans, and PDFs above the note list; Pile:
  header and time summary, with the note list also waiting for
  the works list above it). A failed fetch settles as its empty
  section, so the page never waits forever. Silent polls after
  that first paint publish only on change, as above.
- No poll loader mutates (#667): a silent-refresh loader makes no
  mutating Database call except the allowlist in
  `site/test/silentRefreshGuard.test.tsx` (the sidebar pin-outbox
  sync, and the note loader's once-per-visit counted open behind
  its per-visit guard). The guard walks every poll loader and
  fails on any other mutating call, so an open count or write can
  never be re-wired into a poll path unnoticed. The server caps
  counted opens at one per record per America/Chicago day
  (`server/test/openedGuard.test.js`).

## Coverage

Web: shared poll in `site/silentRefresh.ts`, applied to note lists
(home/recent, entity, Find/Filter/File/Flip card/Read/Note/Author
notes), pile/author/work/idea lists, sidebar pins/recents/
maintenance count, Stats, Read Later queue, Timeline, Time,
Pile/Idea/Author/Work/Read headers, Find results, Maintenance
tasks, and article/PDF highlights and metadata.

Not given a general poll, by design: Flip deck order/session (the
current card's notes poll; the deck does not reshuffle under
rating), search overlay/typeahead and QuickBar (on-demand queries),
import/load forms and Settings (form surfaces), ScanReview (already
polls extraction), timer surfaces (already poll faster), widgets
(background schedule), TTS preparation (already polls).

Native Mac and iOS surfaces follow the same contract; that work is
tracked in its own per-platform issues and compiles in Xcode
before pushing.
