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

Limits: paywalls, JS-rendered pages, and bot walls (403/429 seen live)
will fail or come back partial. Mitigations in place: paste box,
bookmarklet (URL only for now), refetch. Future: bookmarklet that posts
the rendered DOM (`{url, html}` already supported server-side), iOS share
extension, email-in.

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

## API (all behind existing auth + requireXhr)

- `POST /api/article` `{url}` | `{url, html}` | `{url, text, title}` →
  201 article, or 200 with `existed: true`. Creates Work (title or
  hostname, canonical URL, year if found, author find-or-create from
  byline with leading "By" stripped, excerpt as summary) + Article.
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

Plain REST/JSON throughout, so a future iOS reading app needs no new API.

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

## Login / paywall sites (design, not built)

Server fetch has no session, so login-walled and bot-walled sites fail
or return a teaser (403/429 seen live). Options, in order of preference:

1. **Send the page from a logged-in browser.** Bookmarklet, iOS share
   extension, or Shortcut posts the rendered DOM (`{url, html}` save
   already accepts it; extraction runs server-side as usual). Uses the
   reader's own session; Commonplace stores no site credentials. Blocker
   today: cross-origin POST hits `requireXhr` + cookie policy. Fix with a
   scoped, revocable, write-only save token (hashed at rest, rate-limited,
   save endpoint only) sent as a header, or a `postMessage` handshake with
   a Commonplace tab. Token is simpler and also serves share sheet/email-in.
2. **Email-in.** Unique address per user; forward a newsletter/article
   email, parse the HTML body through the same extractor. Best for
   Substack/newsletters, where the email is the full text.
3. **Paste text/HTML** (built). Manual fallback, always works.
4. **Headless browser with a persistent profile on the mini**, logged in
   once by hand. Handles JS-heavy and login sites server-side, but the
   profile is a credential store, bot detection still applies, and it is
   real maintenance. Only if 1-2 prove insufficient.
5. **Stored site cookies / passwords.** Rejected: fragile (expiry, 2FA),
   high-value target, likely against site terms.

Extraction from supplied HTML still goes to Markdown, so script/event
payloads in a posted page do not survive into the reader.

## Open questions

1. Sync with Status piles at all (e.g. also add to a Status pile), or
   keep Read Later piles fully separate? Currently separate.
2. Auto-archive on finish (progress ≈ 1) or manual only? Currently
   manual ("Mark done"); no auto-archive.
3. iOS: share-sheet save + reading app once web looks good. API is ready;
   `{url, html}` save supports a share extension sending rendered DOM.
4. Offline reading (cache markdown in the client / service worker)?
5. Bookmarklet posting page HTML to beat paywalls/bot walls — worth it?
6. Rename-proof pile lookup (store pile ids in a config doc) vs by-name?
7. TTS: browser v0 enough, or server voices later?
