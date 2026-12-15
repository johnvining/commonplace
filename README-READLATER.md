# Read later (Instapaper clone) — one-shot build, uncommitted

Local copy only, base commit `1d2fd68` (see `BASE_COMMIT.txt`). **No commit,
no push, no deploy, no production writes.** This copy has no `.git`.

## What was built

Save a URL, read it later inside Commonplace, highlight passages into real
Notes on a real Work. Article body is stored as **Markdown** and rendered
through the existing `renderMarkdown` (`site/safeMarkdown.ts`), so reader
typography is Commonplace's own (`$reading_font` serif, ~38em measure,
18px/1.6; theme variables, dark mode included).

- Queue page `/articles`: save box, bookmarklet, `?save=<url>` auto-save,
  Unread/Archive/All tabs, progress bars, highlight counts, failed-fetch
  errors shown on the row.
- Reader `/article/:id`: body with saved highlights wrapped in `<mark>`
  (click → the Note), text selection (mouse + touch) opens a bar with
  take field + inline Ideas/Piles pill inputs; Highlight creates the Note
  at once. Scroll progress saved (throttled) and restored. Failed/partial
  fetch shows error + paste-text box + Refetch. Work piles/ideas editable
  in the header via the existing pill components. A v0 Listen button uses
  browser `speechSynthesis` over paragraph chunks.
- Sidebar: compact "Read later" link after Time/Timeline.

## Queue state = piles (John's refinement)

No `state` field on the Article. The Work's pile membership is the truth:

- `Read Later` pile = to read; `Read Later: Archive` pile = archived;
  neither = out of queue (derived `state: null` in API responses).
- Piles are found-or-created **by name** on save/archive actions (reads
  only look up). Rename risk: renaming either pile in the pile UI breaks
  the lookup — the next save creates a fresh pile with the old name and
  the renamed pile's articles drop out of the queue view (data intact).
- Deliberately NOT `Status: To Read` (the book pile).
- Manual pile edits in the normal pile UI stay consistent automatically.
- If a work is in both piles (hand edit), `unread` wins.

## Fetch strategy and limits

Server-side (`server/src/utils/articleFetch.ts`): fetch with manual
redirects (max 5, each hop re-validated), 15s timeout, 5MB cap,
html/xhtml/text only, browser-like UA. Extract with Mozilla Readability
over linkedom, convert to Markdown with turndown (relative links/images
absolutized). Fallbacks: JSON-LD `articleBody` (wins when longer), then
og:description/meta + title (`fetchStatus: 'partial'`). Total failure
still saves a shell (`fetchStatus: 'failed'`) so paste/refetch can fix it.
`POST /api/article` also accepts supplied `{url, html}` or
`{url, text, title}` — the same extraction path, for future
bookmarklet-with-content / share extension / email-in.

Limits: paywalls, JS-rendered pages, and bot walls (403/429 seen live,
WSJ 401) will fail or come back partial on server fetch. Mitigations in
place: paste box, refetch, and the logged-in bookmarklet below, which
posts the rendered DOM from a browser where the reader is signed in.

### SSRF

http/https only, no URL credentials, localhost/`*.local`/`*.internal`
rejected, hostname resolved via DNS (injectable for tests) and **every**
answer checked: loopback, RFC1918, link-local incl. 169.254.169.254
metadata, CGNAT 100.64/10, 198.18/15 benchmark, TEST-NET, multicast,
reserved, IPv6 loopback/ULA/link-local/multicast/v4-mapped. Redirect hops
re-checked; a redirect to a metadata address is never dialed (tested).
Non-public URL → HTTP 400, nothing saved.

Residual risks / notes:

- **DNS rebinding TOCTOU**: the check resolves, then `fetch` re-resolves
  unpinned. Closing this needs an IP-pinning HTTP agent.
- **198.18.0.0/15 is blocked.** This VM's DNS fake-IPs into that range
  (example.com → 198.18.111.103), so live saves from here 400 with the
  default resolver. If the mini's DNS ever does the same, all saves fail;
  dropping that one range is the fix. Flagged, not silently allowed.

## Data model

`Article`: `work` (ObjectId, unique), `url`, `canonicalUrl`, `title`,
`byline`, `siteName`, `excerpt`, `markdown`, `wordCount`,
`readingMinutes`, `progress` 0..1, `savedAt`, `fetchedAt`,
`fetchStatus` ok|partial|failed, `fetchError`,
`highlights [{note, text, prefix, suffix, createdAt}]`, timestamps.
Indexes: url, canonicalUrl, savedAt. Highlights are anchors to real
Notes; deleting a highlight mark keeps the Note, deleting the Article
keeps Work, Notes, and pile memberships.

Dedupe: normalized URL (utm/tracking params, fragment, `www.`, default
port, trailing slash stripped; params sorted). Re-saving returns
`existed: true`, moves the work back to `Read Later`, bumps `savedAt`.

## API (behind existing auth + requireXhr, except the bookmarklet save)

- `POST /api/article` `{url}` | `{url, html}` | `{url, text, title}` →
  201 article, or 200 with `existed: true`. Creates Work (title or
  hostname, canonical URL, year if found, author find-or-create from
  byline with leading "By" stripped) + Article. Work.summary is
  John's own field and is never generated or filled from the excerpt
  (excerpt stays on the Article); an existing summary is left alone.
- `GET /api/article?state=unread|archived|all` — pile-filtered list, no
  markdown, `highlightCount`, derived `state`, newest `savedAt` first.
- `GET /api/article/:id` — full, plus `workPiles`/`workIdeas`.
- `PUT /api/article/:id` — `state` (moves piles), `progress`,
  `markdown` (paste fix; recomputes counts, status ok), `title`
  (syncs Work name).
- `POST /api/article/:id/refetch` — failure keeps old text, sets error.
- `DELETE /api/article/:id` — article only.
- `POST /api/article/:id/highlight`
  `{text, prefix, suffix, take, ideaIds, newIdeaNames, pileIds, newPileNames}`
  → creates Note (work's authors/year, canonical URL, take, ideas/piles
  with find-or-create for new names). Exact-text duplicate returns the
  existing highlight, applies nothing.
- `DELETE /api/article/:id/highlight/:highlightId` — mark only.
  `?deleteNote=1` (undo) also deletes that highlight's own note.
- `GET /api/article/by-work/:workId` — article summary for a work, or
  200 `{data:null}` when none (Work/read-notes pages link to reader).
- `POST /api/article/save-token` — create/rotate the scoped bookmarklet
  token; plaintext (`cpsave_…`) returned once, prior token deleted.
  `GET` returns status only (exists/createdAt/lastUsedAt), `DELETE`
  revokes.
- `POST /api/article/save` — **public** bookmarklet endpoint (own CORS,
  30/hour/IP rate limit, `X-Commonplace-Save-Token` header required).
  `{url, html}` | `{url}` | `{url, text, title}` →
  `{ok, title, state, existed, keptExisting, articleId, readerPath}`;
  errors `{ok:false, message}`. Re-saving with html/text upgrades a
  failed/partial shell in place when the new extraction is better
  (status rank, then word count); a worse extraction keeps the stored
  body and reports `keptExisting: true`.

Plain REST/JSON throughout, so a future iOS reading app needs no new API.

## Reader refinements (Dec 14, 2026)

- `/article/:id` is distraction-free: no sidebar, no top toolbar;
  minimal reader header only. Other routes unchanged.
- Highlight on select: a settled selection creates the note at once.
  The bar after offers Undo (mark + note deleted, Cmd/Ctrl+Z too),
  take, ideas, and piles on the new note; it idle-dismisses if
  untouched. Failed highlights keep the selection with a Retry.
- Bookmarklet block collapses to one line ("Bookmarklet ready ·
  created … · last used … · Manage") once a token exists; the big
  create/drag block shows only with no token, right after creation,
  or under Manage.
- Work page and read-notes page show "Read article" (vs "Read
  notes") when the work has an article; failed shells say
  "(no text yet)", partial text says so.
- Work.summary is never written by article save (see API above).

## Voice synthesis (eventual)

No TTS service. `markdownToPlainText` exists on both sides
(`server/src/utils/articleFetch.ts`, `site/articleText.ts`) returning
`{text, paragraphs[]}`. The reader's v0 Listen button feeds paragraphs
(title first) to `speechSynthesis`. Later options: server TTS with cached
audio per article, highlight-while-listening (needs word/paragraph timing
— paragraph-level is easy, word-level needs boundary events or alignment),
resume position synced with `progress`.

## Files

Added: `server/src/utils/articleFetch.ts` (590),
`server/src/resources/article/{article.model,article.controllers,article.router}.ts`
(95/446/33), `server/src/turndown.d.ts` (21),
`server/test/articleFetch.test.js` (252), `site/Articles.tsx` (321),
`site/Article.tsx` (803), `site/articleHighlights.ts` (147),
`site/articleText.ts` (89), `site/test/articleHighlights.test.tsx` (79),
`site/test/articleText.test.tsx` (53), this file.
Bookmarklet save added: `server/src/utils/saveToken.ts`,
`server/src/resources/article/saveToken.model.ts`,
`server/test/articleSaveToken.test.js`, `site/articleBookmarklet.ts`,
`site/test/articleBookmarklet.test.tsx`; changed article
controllers/router, `server.ts`, `requireXhr.ts`, `rateLimits.ts`,
`articleFetch.ts` (isBetterExtraction), `Articles.tsx`, `Database.ts`,
styles.

Changed: `server/src/server.ts` (+2: import + route),
`server/package.json`/`package-lock.json` (deps below),
`site/Database.ts` (571→718), `site/App.tsx` (+10 lazy routes),
`site/Sidebar.tsx` (+3 link), `site/style.scss` (2786→2951) +
`site/style.css` regenerated with `./node_modules/.bin/sass style.scss
style.css` (`index.html` serves the compiled CSS; `npm run sass` is the
watch form). `site/package-lock.json` timestamp updated by an early
`npm install`; no site deps added.

Deps added (server, via `npm install --ignore-scripts` — ignore-scripts
is what prevents the mongodb-memory-server postinstall download):
`@mozilla/readability ^0.6.0`, `linkedom ^0.18.15`, `turndown ^7.2.5`.
Readability+linkedom worked; no jsdom fallback needed.

## Verification done

- `npx vitest run test/articleFetch.test.js` (server): **27/27 passed**.
  Pure file — imports only the extractor, no `setup.js`/MongoMemoryServer
  (note: `tweetFetch.test.js` does import setup; this one does not, and
  `vitest.config.js` has no setupFiles). Full suite never run.
- Site pure tests: **15/15 passed** (highlight occurrence finding 9,
  plain-text 6).
- Bookmarklet save (added later): server `test/articleSaveToken.test.js`
  **6/6** (token format/hash/verify incl. cpat_ rejection,
  better-extraction rules), site `test/articleBookmarklet.test.tsx`
  **4/4** (endpoint/header/strip list/size fallback/escaping/parse).
  Bookmarklet also run once in a jsdom simulation: strips
  script/button/comments, keeps meta + text, posts with token header,
  overlay shows Saved + Open. Server typecheck still 16 baseline, site
  typecheck clean, site build exit 0 (Articles chunk 11.42 kB).
- Server typecheck: 16 errors before, 16 after, same sites, none new.
- Site typecheck: clean. Site build: exit 0 (Articles chunk 5.81 kB,
  Article 15.12 kB; `dist/` removed after).
- Live extraction from this VM (injected public resolver, because local
  DNS fake-IPs into blocked 198.18/15): paulgraham.com/greatwork.html →
  ok, "How to Do Great Work", 11,849 words; example.com → partial,
  25 words; Wikipedia → failed HTTP 429; Wait But Why → failed HTTP 403.

## Not verified

No end-to-end run: controllers have no integration test (would need
MongoMemoryServer, forbidden this session), and the UI was never run
against a live server/DB. Untested live: save→fetch→queue flow,
highlight→Note creation with ideas/piles, pile transitions, bookmarklet
in a real browser, touch selection, TTS voices, scroll restore on real
articles. Site response-unwrapping is defensive (bare / `{data}` /
`{article, existed}` shapes) but only checked against the controller
code, not live payloads. Derived `state: null` (neither pile) renders
as not-archived on the site.

## Try it locally (without touching prod)

Needs a throwaway Mongo and the normal server env (see existing
`docker-compose.yml` / server config); do not point it at production.

```sh
cd server && npm install --ignore-scripts   # avoid mongo binary download
npm run build && npm start                  # or the usual dev flow
cd ../site && npm install --ignore-scripts && npm run dev
```

Then open `/articles`, save a URL, read, highlight. First save creates
the `Read Later` pile. (Not run here — no local DB was started.)

## Login / paywall sites

Server fetch has no session, so login-walled sites fail (WSJ: HTTP 401)
or return a teaser. Built now: **send the page from a logged-in
browser.** The queue page's "Save from logged-in sites" section creates
a scoped save token and shows a draggable "Save to Commonplace"
bookmarklet (shown once; rotate for a fresh copy). On the article page
it clones the DOM, strips script/style/link/iframe/noscript/svg/form
controls and comments (meta kept; over ~3.5MB it falls back to the
largest article/main element), and POSTs `{url, html}` to
`/api/article/save`. An overlay reports Saved / Already saved with an
Open link, or the error. Re-saving a failed shell this way upgrades it
in place (see API above). Uses the reader's own session; Commonplace
stores no site credentials. Extraction still goes to Markdown, so
script/event payloads in a posted page do not survive into the reader.

Token/CORS/CSRF reasoning:

- The token (`cpsave_` + 32 random bytes, SHA-256 hash at rest,
  timing-safe compare) can save articles and **nothing else** — it is
  not a `cpat_` full-account token and must never be confused with one.
  Anyone holding the bookmarklet can add to the queue; rotating or
  revoking kills every old copy. One active token; create = rotate.
- `/api/article/save` is the only cross-origin endpoint: CORS reflects
  any Origin with `credentials: false`, POST/OPTIONS only, headers
  Content-Type + the token header. It is mounted before `requireXhr`
  and `reqAuthenticate` (with a matching exact-path exemption noted in
  `requireXhr.ts`): a cross-origin form cannot set the token header,
  so the CSRF defence holds without cookies. All other routes keep
  same-origin CORS, CSRF header, and auth unchanged.
- Rate limit 30 saves/hour/IP. Token `lastUsedAt` updates on success.
- iOS Safari makes bookmarklets awkward to install (edit-a-bookmark
  dance); a Shortcut/share extension using the same endpoint + token
  is later work.

Remaining options, in order: **email-in** (unique address, parse the
HTML body — best for Substack/newsletters), **paste text** (built,
manual fallback), **headless browser with a persistent profile**
(credential store + maintenance; only if the above fall short).
**Stored site cookies/passwords: rejected** — fragile, high-value
target, likely against site terms.

## Open questions

1. Sync with Status piles at all (e.g. also add to a Status pile), or
   keep Read Later piles fully separate? Currently separate.
2. Auto-archive on finish (progress ≈ 1) or manual only? Currently
   manual ("Mark done"); no auto-archive.
3. iOS: share-sheet save + reading app once web looks good. API is ready;
   `{url, html}` save supports a share extension sending rendered DOM.
4. Offline reading (cache markdown in the client / service worker)?
5. Rename-proof pile lookup (store pile ids in a config doc) vs by-name?
6. TTS: browser v0 enough, or server voices later?
7. iOS Shortcut/share extension on the save endpoint + token?
