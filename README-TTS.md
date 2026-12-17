# Article listening (ElevenLabs TTS)

Dec 15, 2026. Merged to master and deployed to prod on johnnyserv
Dec 15, 2026, with the ElevenLabs key in the prod server env
(mode-600 `.env` next to the compose file, never committed).
Research: `~/workspace/read-later-tts/report.md` on the Muse VM.
This ports the standalone demo pipeline (`read-later-tts/demo/demo.py`)
into Commonplace proper.

**Manual + auto-prepare buffer:** Listen/Prepare renders on demand
(`POST /api/article/:id/tts`), and since Dec 15, 2026 an
auto-prepare buffer keeps the top 1–2 unread articles (list order,
newest saved first) prepared, totalling ~30 min of audio: a ≥30 min
top article prepares alone, two short ones stop at two even under
target. Ready/rendering articles count toward the buffer whoever
started them; manual prepares beyond the buffer are untouched.
Failed renders are skipped, never auto-retried (no spend loop) —
the next speakable article fills in; articles without speakable
text (fetch not ok) are skipped the same way. Triggers are
event-driven (server startup, article save, archive/unarchive,
markdown/refetch update, article delete, render complete/fail); no
periodic check, so hand-editing queue piles in the generic pile UI
re-checks on the next event or restart. Kill switch:
`TTS_AUTO_PREPARE=0` in the server env. Renders are cached, so
replays are instant and free. **Auto-prepare is OFF in prod**
(Dec 15, 2026, at John's word: "get rid of pre-processing for
now") via `TTS_AUTO_PREPARE=0` in the prod `.env` and compose
override on johnnyserv; audio renders only on manual
Listen/Prepare until he says otherwise. `docker-compose.yml`
passes `TTS_AUTO_PREPARE` and `TTS_IMAGE_DESCRIPTIONS` through
from `.env`.

**Image descriptions** (Dec 15, 2026): on manual Listen/Prepare
only — never on save, archive, startup, or auto-prepare — each
content image in the article markdown (markdown images, linked
images, raw `<img>`; deduped by URL, tracking pixels/icons/SVGs
skipped, cap 20 per article) is fetched server-side with an SSRF
guard (http/https only, public addresses only on every redirect
hop, 8 MB / 50 px minimum / png-jpeg-gif-webp sniffed, downscaled
to 1280 px JPEG when large; residual DNS-rebinding TOCTOU accepted
for a single-user tailnet server) and sent to `gpt-4o-mini` vision
with alt/caption context. The 1–3 sentence description (charts:
axes, trend, key numbers; key text transcribed) is spoken as its
own "Image: …" paragraph at the image's position. Descriptions
are cached on the article (`tts.imageDescriptions`, keyed by
image-URL hash) before the render cache-key check, so replays and
re-renders never re-call the LLM, and a pre-feature ready render
re-renders once with descriptions on the next manual Listen. Any
image failure skips that image and the render continues. Mock
renders skip descriptions. Kill switch:
`TTS_IMAGE_DESCRIPTIONS=0`; no OpenAI key also skips silently.
Highlight: description words are not in the article body, so they
stay unhighlighted while spoken. Since payload v2 the server marks
them (`imageDescription: true` per word plus
`imageDescriptionRanges`); clients can stop guessing — the web/iOS
six-piece re-lock rule remains as the fallback for pre-v2 payloads
until they adopt the flag.

**Random gender-matched voice + listen playlist:** each article's
audio is generated with a voice picked at random from a male or
female premade pool, matched to the writer's gender when it can be
inferred from the first author on the Work (falling back to the
byline; conservative first-name lists in `selectTtsVoice`, unknown
authors draw from the combined pool). Age matching: when the first
author has a birth year on record, the voice's approximate age
matches the author's age at publication (else at death, else now),
capped to 18-70; otherwise the age is random. All chunks of an
article use the one persisted voice. New renders also open with a
spoken intro naming the author and publishing date when on record
("By ..., published ..."; year-only when only a non-AI-filled work
year is known, omitted parts are never guessed); audio prepared
before intros existed stays ready and playable and is never
re-rendered just to add one. The pick is seeded by article
id and persisted on the article (`tts.voiceId/voiceName/
authorGender/voiceBasis`), so it is stable across replays and
retries; audio already rendered keeps its voice and is never
re-rendered for this. `TTS_VOICES_MALE` / `TTS_VOICES_FEMALE`
(comma-separated ids, optionally `id:Name`) override the pools;
setting `ELEVENLABS_VOICE_ID` pins one voice for every article.
The queue's **Listen** tab lists only unread articles with audio
prepared (`GET /api/article?state=unread&audio=ready`) and plays
them back to back: Play all or per-row Play, the next article
starts when one finishes, the now-playing row is highlighted and
scrolled into view, and resume positions are saved per article.

**Progressive playback** (Dec 15, 2026): the first chunk is small
(~1,500 chars), later chunks ≤9,000. Each chunk is playable as soon
as it renders, while the rest render behind playback — listening
starts seconds after Listen instead of after the full render
(measured before: ~3 min for a 25.7k-char article; first chunk
estimated ~10–15 s live). The web player bar pins to the bottom of
the viewport while playing/paused mid-article, so pause stays
reachable as highlight auto-scroll moves down the page.
Without an API key, renders are **mock** (placeholder tone blips
timed to reading speed, labelled "Mock audio" in web and iOS UI);
setting the key env var (below) flips new renders live.

## What was built

### Server (`server/src/utils/tts.ts`, `articleTts.controllers.ts`)

- Spoken text: title (unless the body already opens with it) + body
  paragraphs from stored markdown via existing `markdownToPlainText`,
  then normalization: numbers/currency/percent/dates/years expanded to
  words, abbreviations expanded (Dr., e.g., U.S., …), bare URLs and
  emails dropped. Linked images (`[![alt](img)](link)`) drop
  entirely — they used to leave `[](link)` bracket noise the voice
  read aloud (fixed Dec 15, 2026, in `markdownToPlainText` plus a
  leftover strip in `normalizeForSpeech`).
- Chunking on sentence boundaries: first chunk ≤1,500 chars
  (`FIRST_CHUNK_CHARS`, for progressive start), later chunks
  ≤9,000 chars, previous/next context sent to ElevenLabs per chunk
  (prosody across joins unchanged).
- Synthesis: `POST api.elevenlabs.io/v1/text-to-speech/{voice}/with-timestamps`,
  `apply_text_normalization: off` by default (Dec 15, 2026: the
  server already normalizes, so ElevenLabs' second pass only adds
  word drift; set `TTS_ELEVENLABS_NORMALIZE=auto` — or `on`/`1` —
  in the server env and restart to re-enable; compose passes it
  through), character alignment collapsed to
  word timings `{w, start, end, charStart, charEnd}` (char offsets
  into the normalized spoken text). If the API returns no alignment,
  the render fails with an error saying to retry with
  `ELEVENLABS_MODEL_ID=eleven_multilingual_v2`.
- Defaults (env-configurable): model `eleven_v4_turbo`, voice Rachel
  `21m00Tcm4TlvDq8ikWAM` (placeholder), format `pcm_22050` (WAV;
  sample-exact stitching, ~2.6 MB/min — see gaps).
- Cache: audio + alignment JSON on disk under `TTS_CACHE_DIR`
  (default `<server cwd>/tts-cache`; compose mounts the `tts-cache`
  named volume at `/usr/src/app/tts-cache`, so renders survive
  container rebuilds). Files are `<cacheKey>-audio.wav|mp3` +
  `<cacheKey>-alignment.json` per article directory, plus per-chunk
  `<cacheKey>-chunk-<i>.wav|mp3` + `<cacheKey>-chunk-<i>-alignment.json`
  (relative word timings + a hash binding the chunk to its exact
  text/voice/model). cacheKey hashes spoken text + model + voice +
  format (or mock + text) — unchanged by progressive playback, so
  changing text/voice/model — or adding the key — re-renders, and an
  unchanged ready render is served from cache and **never
  re-billed**. Legacy ready renders (stitched file only, empty
  chunkList) keep playing via the full endpoints and are never
  re-rendered for chunking's sake. A retry after a mid-render
  failure reuses finished chunks (hash-validated) and only renders
  the missing tail; `{force: true}` deletes chunk files first.
- Render state on the Article doc (`tts` subdoc): status
  `none|queued|rendering|ready|failed`, mock flag, model/voice,
  chars, chunks, duration, estimated cost, error, timestamps, and
  `positionSeconds` (derived listening resume; the canonical spot
  is the unified position below). Renders run async in-process; a
  double start cannot
  double-bill (in-flight guard + idempotent ready check). A render
  orphaned by a server restart sits in queued/rendering until the
  next POST re-kicks it.

### API (same auth as the rest of `/api/article`)

Session JWT cookie or Bearer personal access token; mutating routes
need `X-Requested-With: XMLHttpRequest` (web axios and iOS APIClient
already send it).

- `GET /api/article/:id/tts` — status payload: status, `mode`
  (mock/live: what a new render would be), `mock` (what the cached
  audio is), modelId, voiceId, chars, chunks, durationSeconds,
  estCostUsd, error, positionSeconds, audioUrl/alignmentUrl when
  ready. Progressive fields: `chunksTotal`, `chunksReady`,
  `chunkList: [{index, chars, charStart, startSeconds,
  durationSeconds, audioUrl}]` (ready chunks only, in order),
  `renderedSeconds` (playable frontier), `estDurationSeconds`
  (estimated full duration while rendering). Global position maps
  to chunk + offset via chunkList startSeconds. Poll while
  queued/rendering; a chunk is playable the moment it appears in
  chunkList.
- `POST /api/article/:id/tts` — start render, 202 + status. Poll GET.
  Idempotent. Body `{force: true}` re-renders even if ready (re-bills
  when live; deletes chunk cache; no UI exposes it yet).
- `GET /api/article/:id/tts/alignment` — bare JSON, payload
  **version 2** (Dec 15, 2026):
  `{version: 2, duration, mock, spokenText,
  imageDescriptionRanges: [{charStart, charEnd}],
  words: [{w, start, end, charStart, charEnd, imageDescription?}],
  complete, chunksReady, chunksTotal}`. `spokenText` is the exact
  text synthesized (chunk texts joined with a single space); word
  char offsets and `imageDescriptionRanges` index into it, so drift
  is debuggable from the payload alone. Words from a vision-LLM
  image description carry `imageDescription: true` (absent on body
  words) — clients must not highlight them or re-lock on them,
  instead of guessing with a word-run rule. While rendering (or
  after a mid-render failure with chunks ready) `complete: false`,
  words cover only the ready chunks in global time/char offsets,
  and `spokenText`/`imageDescriptionRanges` still describe the
  full article. Pre-v2 cached payloads lack the new fields; old
  clients ignore them either way. Status also carries
  `elevenLabsNormalize` (mode a new render would send).
- Cache versioning: the cache key and chunk hash carry the payload
  version and normalization mode, so a pre-v2 ready render
  re-renders **once on the next manual Listen** (new audio with
  normalization off + v2 alignment; old cache files stay on disk,
  unreferenced). With auto-prepare off nothing re-bills in the
  background.
- `GET /api/article/:id/tts/audio` — full audio when ready, HTTP
  Range (206/Content-Range/Accept-Ranges, suffix ranges, 416 when
  unsatisfiable), correct content type, `Cache-Control: private,
  no-transform`. **Not public**: web `<audio>` sends the cookie
  same-origin; iOS must pass cookies explicitly (below).
- `GET /api/article/:id/tts/chunks/:index/audio` — one chunk's
  audio, same Range/auth rules; 404 until that chunk is in
  chunkList. This is the progressive playback source.
- `PUT /api/article/:id/tts/position` `{positionSeconds}` — legacy
  listening save (clamped to duration), applied through the
  unified position below.
- Unified reading/listening position: one canonical spot per
  article (`position` on the Article doc: body-plain-text
  `charOffset` + `anchorText` + `source: read|listen` +
  `updatedAt`), so listening then opening lands where listening
  stopped and reading ahead then pressing play starts there.
  `progress` and `tts.positionSeconds` are derived from it on
  every write. `GET /api/article/:id/position` returns
  `{position}` (also on the full article payload; derived lazily
  from legacy progress/positionSeconds when none is stored —
  timestamped listening outranks untimestamped progress).
  `PUT /api/article/:id/position` reports activity:
  `{source, updatedAt?, charOffset?, anchorText?, progress?,
  positionSeconds?}` — send what the client knows; the server
  converts through the alignment words (intro/image-description
  words are non-body and never anchor). Latest stamp wins; stale
  writes return `applied: false` with the winning position,
  future stamps clamp to server now. Legacy `PUT /article/:id
  {progress}` and `PUT .../tts/position` apply through the same
  path stamped at arrival; echoes of the current derived value
  are ignored so opening never re-stamps. No mid-session yank:
  clients adopt on open / on play.

### Web (`site/ArticleListen.tsx`)

Reader Listen button replaces the speechSynthesis v0: playback
starts on chunk 1 while later chunks render (two alternating
`<audio>` elements, next chunk preloaded, no gap or speed reset at
joins; seek within the rendered portion, seek bar shows rendered
vs estimated total; catching up to the render frontier pauses with
a "Preparing audio…" state and auto-resumes). Player bar
(play/pause, −15s/+15s, seek slider, time, 0.75–2× speed persisted
in localStorage, mock label / model+cost) pins to the bottom of the
viewport while playing or paused mid-article. Queue rows show
Prepare audio / Preparing audio… n/m / Audio ready · N min (ready
only when fully rendered). Highlight-as-it-reads wraps
the current word in `mark.tts-current` and scrolls it into view;
click-a-word seeks. Word→DOM mapping is sequential token matching
anchored on a 3-word run (spoken title/expanded numbers don't latch
onto body text); unmapped words don't highlight. Matching runs
over word pieces (curly quotes folded, hyphens split) because the
alignment splits and expands differently from the printed body;
the first lock needs a verified run of five pieces so a title
phrase repeated in the body cannot latch mid-article, and after a
run of missed words the walk re-locks at the nearest six-piece
run (#467) — web `mapSpokenToTokens`, native `mapTtsWordsToBody`,
kept in step with mirrored tests. Selection-to-highlight
and highlight-note clicks are preserved (click-seek ignores selections
and note marks). Resume position saves every 10s, on pause, and on
unmount; reopening resumes. Failed renders show the server error and
a Retry button.

### iOS (`native/Sources/CommonplaceApp/ArticleListenPlayer.swift`)

There is **no Read Later article screen in the iOS tree yet**
(`ReadView.swift` is the work-notes page), so this is the
self-contained start-playing path to drop into the future reader:
`ArticleListenPlayer` (ObservableObject) + `ArticleListenView`,
constructed with the shared `APIClient`, article id, and title.
It loads status, starts/polls renders, queues chunk items in an
AVQueuePlayer as they land (legacy ready renders play as one
full-audio item; seek rebuilds the queue from the target chunk;
catching up to the frontier waits and auto-resumes), streams with
`AVURLAssetHTTPCookiesKey` carrying the session cookies (the app
authenticates by httpOnly `jwt` cookie in shared HTTPCookieStorage —
a bare AVPlayer URL would 401), sets the `.playback`/`.spokenAudio`
audio session, installs lock-screen remote commands (play/pause/
toggle/±15s/scrub) and Now Playing info, saves resume position, and
publishes `words` + `currentWordIndex` for highlight-as-it-reads.
`APIClient` gained `articleTts/startArticleTts/articleTtsAlignment/
putArticleTtsPosition/articleTtsAudioURL/articleTtsAudioCookies`
plus chunk types/URLs (`ArticleTtsChunk`,
`articleTtsChunkAudioURL/Cookies`).
`audio` added to `UIBackgroundModes` in `Commonplace-Info.plist`;
new file added to `project.pbxproj` (both app targets) and picked up
automatically by SwiftPM.

**iOS is uncompiled** — no Xcode on johnnyserv. Syntax/API-reviewed
only; first build may need small fixes.

**What John must wire in the iOS Read Later app:** when the article
reader screen exists, create `@StateObject ArticleListenPlayer(client:
state.client, articleId: article.id, title: article.title)` and place
`ArticleListenView(player:)` in the reader header. Nothing else —
status/render/play/resume/remote controls are inside. Highlight sync
needs the reader body to observe `player.currentWordIndex` against
`player.words` (char offsets are into the normalized spoken text, so
map by sequential token matching like the web, or render the spoken
text).

## Adding the API key (going live)

1. Put the key where the server environment reads it. `docker-compose.yml`
   passes `ELEVENLABS_API_KEY` (plus optional
   `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID`,
   `ELEVENLABS_OUTPUT_FORMAT`) through from the shell or a mode-600
   `.env` next to the compose file. Never commit the key.
2. Recreate/restart the server container so it picks up the env.
   That is the only change: status `mode` flips mock→live, existing
   mock renders have different cache keys, so the next Listen press
   on each article renders live (~$1.20 per typical 30k-char article
   on v4 Turbo) and caches it.
3. First live run verifies, in order:
   - **Timestamps on v4 Turbo** (unverified in research): if the API
     returns no alignment, the render fails with an error naming the
     fix — set `ELEVENLABS_MODEL_ID=eleven_multilingual_v2`, restart,
     press Listen again ($2.40/article).
   - **Highlight sync** across chunk joins on a long article
     (chunks are 9k chars ≈ 10 min).
   - **Long-form drift** (pacing/energy past ~800 words) and
     number/date handling on a real article.
   - **Voice choice**: Rachel is a placeholder; A/B premade voices
     via `ELEVENLABS_VOICE_ID` (each voice caches separately).

## Costs

Actual ElevenLabs price (Dec 15, 2026 account screenshot): top-up
is $2 per 10,000 credits and v4 Turbo uses 0.5 credit/char, so
**$0.10 per 1k chars ≈ $3.00 per 30k-char article** (~10¢/min),
2.5× the $0.04/1k list-price estimate used before. v4 /
Multilingual v2 double that. Cached replays are free;
`estCostUsd` is recorded per render and shown in the web player.
Mock renders cost $0. Image descriptions: `gpt-4o-mini` vision at
roughly $0.001–0.003 per image (image tokens plus ≤220 output
tokens), once per image per article thanks to the cache; the
description text itself adds ~200–400 spoken chars per image to
the ElevenLabs render (~2–4¢).

## Verification done (Dec 15, 2026)

- Server unit tests: `npx vitest run test/articleTts.test.js
  test/articleFetch.test.js test/articleSaveToken.test.js` in the
  trial server container — **50/50 passed** (17 new TTS tests:
  normalization, chunking, alignment merge, mock render/stitch,
  config/cache-key). Full server suite not run.
- Server typecheck: 16 errors, same as the pre-existing baseline,
  none in TTS files. Site typecheck: clean. Site article tests:
  15/15. Site build: trial image builds; bundle contains the player.
  `style.css` regenerated with sass from `style.scss`.
- End-to-end against the trial (scripted HTTP, real article saved
  via `POST /api/article`): unauthenticated TTS status 401; status
  none→queued→ready in mock mode; idempotent re-POST (same
  renderedAt, no re-render); alignment 139 words, monotonic starts,
  normalized date/currency present, URL absent; audio full 200
  `audio/wav` RIFF 2,909,262 bytes; Range `bytes=1000-1999` → 206,
  exact slice; suffix range → 206; unsatisfiable → 416; position
  PUT/GET round-trip 12.5s, negative rejected 400; article payload
  carries TTS summary without cache internals; `/articles` and
  `/article/:id` serve 200 from the trial site. Two bugs found and
  fixed by this pass: asyncWrapper JSON-wrapping the audio stream
  (fixed with flushHeaders) and month-name off-by-one in numeric
  dates.

## Known gaps

- iOS uncompiled (above); no iOS article reader screen to attach to yet.
- Live ElevenLabs path verified 2026-12-15 on the trial (see Live
  verification at the end): Turbo timestamps yes. Long-form drift
  and voice quality still unchecked.
- WAV cache size: pcm_22050 is ~2.6 MB/min (~86 MB per 33-min
  article). Fine for a trial; before heavy use, either transcode to
  Opus/MP3 server-side after stitching (keeps exact offsets) or set
  `ELEVENLABS_OUTPUT_FORMAT=mp3_44100_128` (~1 MB/min, small
  highlight drift risk across chunks). No cache eviction yet.
- Render queue is in-process and sequential per article; no global
  concurrency limit or retry/backoff on ElevenLabs 429/5xx (a failed
  render is one Listen press to retry).
- Listening/reading positions are unified (above); finishing
  audio does not auto-archive.
- Web highlight mapping can miss words around heavy markup/captions;
  unmapped words simply don't highlight. Click-seek only lands on
  mapped words.
- Old cache files for superseded renders (text/voice changes) are
  not cleaned up.

## Files changed

New: `server/src/utils/tts.ts`,
`server/src/resources/article/articleTts.controllers.ts`,
`server/test/articleTts.test.js`, `site/ArticleListen.tsx`,
`native/Sources/CommonplaceApp/ArticleListenPlayer.swift`,
`README-TTS.md` (this file).

Modified: `server/src/resources/article/article.model.ts` (tts
subdoc), `article.router.ts` (tts routes), `article.controllers.ts`
(export helpers, sanitize tts in serialize), `site/Article.tsx`
(Listen player replaces speechSynthesis v0), `site/Database.ts`
(TTS API + types), `site/style.scss` + `style.css`/`style.css.map`
(player styles), `native/Sources/CommonplaceKit/APIClient.swift` (TTS
client), `native/Commonplace-Info.plist` (audio background mode),
`native/Commonplace.xcodeproj/project.pbxproj` (new file in both
targets), `docker-compose.yml` (tts-cache volume + ElevenLabs env
passthrough), `.gitignore` (tts-cache, `.env`).

## Live verification (2026-12-15)

First live render run on the trial instance (seeded article
"Listening to Articles"):

- `eleven_v4_turbo` + Rachel placeholder voice, mode live, mock
  false. 850 chars, 1 chunk, 52.8 s audio, est. cost $0.034,
  rendered in ~7 s (requested 19:56:31Z, ready 19:56:38Z).
- **Timestamps: yes.** v4 Turbo returned alignment: 139 words,
  monotonic, first "Listening" 0.00–0.40 s, last "off."
  52.32–52.88 s (last word end 0.08 s past the 52.8 s duration).
  No Multilingual v2 fallback needed for timestamps.
- Audio: 200 `audio/wav`, 2,328,524 bytes RIFF; Range
  `bytes=1000-1999` → 206, exact slice. Repeat POST idempotent
  (same renderedAt, no re-render). Web reader 200.
- Still unverified live: long-form drift / highlight sync across
  chunk joins on a full-length article, voice choice.
