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
