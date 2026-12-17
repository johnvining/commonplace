# Parity harness runbook (U15)

One seeded server, three renderers, one naming scheme
(plan §4). Shot names are identical everywhere:

```
<surface>-<platform>-<theme>.png
platform: web | mac | ios | ipad-compact | ipad-regular
theme:    light | dark
```

Surfaces come from the corrected `site/App.tsx` route list
(`/file` singular; no web `/starred` or `/settings`) — the
canonical list is `surfaces` in `site/e2e/fixtures.ts`.
First vertical slice: **notes-home, note-detail, quickbar**.

## Layers

| Layer | What | Command |
|---|---|---|
| 0 | Existing gates | `scripts/parity-check.sh` |
| 1 | Deterministic seed + golden fixtures | `cd server && npm run build && node scripts/parity-seed.mjs --serve` |
| 2 | Web shots + interactions (Playwright) | `cd site && npx playwright test` |
| 3 | Native shots + workflows (XCUITest) | `xcodebuild test -project native/Commonplace.xcodeproj -scheme ParityMac -destination 'platform=macOS'` |
| 4 | Pixel diff | `node parity/diff.mjs` |
| 5 | Keyboard probe | `KeyboardProbeTests` (in the XCUITest run) → `keyboard-results-<platform>` attachment |
| 6 | Result files + workflow gate | `node parity/emit-result.mjs …`, then `node scripts/check-workflows.mjs` |

Login everywhere: `commonplace` / `testpass` (the seed user).
Booting the seed rewrites `parity/fixtures.json`, so ids the
specs read always match the running server.

## Web (Playwright)

```sh
cd server && npm run build          # once (dist/ for the seed)
cd site && npm install              # incl. @playwright/test
npx playwright install chromium     # once (browser download)
npx playwright test                 # boots seed :3000 + Parcel :1234
npx playwright test -g @slice       # first slice only
```

Config: `site/playwright.config.ts` — Chromium at 1440/834/390
× light/dark, storage-state auth (`site/e2e/auth.setup.ts`),
theme pinned via localStorage. Volatile regions are masked in
every shot: the top-bar timer readout and date/elapsed text
(`maskLocators` in `site/e2e/fixtures.ts`).

## Native (XCUITest)

Targets: `CommonplaceUITests` (iOS app) and
`CommonplaceMacUITests` (Mac app), sharing `native/UITests/`
(ParityScreenshots / WorkflowTests / KeyboardProbeTests).
Schemes: `ParityIOS`, `ParityMac` (shared, with
`PARITY_API_URL` / `PARITY_PLATFORM` env). The app launches
with the U0 seams: `-UITesting -UITestServerURL <api>
-UITestTheme light|dark` (fixed en_US locale, animations off).

```sh
# Mac (host run; needs the seed serving on :3000). Ad-hoc sign:
# CODE_SIGNING_ALLOWED=NO builds but Gatekeeper refuses to launch
# the runner ("…is damaged"). First host run also needs TCC
# Accessibility/Input Monitoring for the hosting terminal (or run
# once from Xcode) — without it the runner hangs before connecting.
xcodebuild test -project native/Commonplace.xcodeproj -scheme ParityMac \
  -destination 'platform=macOS' -derivedDataPath native/DerivedData \
  -resultBundlePath /tmp/parity-mac.xcresult \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY="-"

# Extract named shots + keyboard results into parity/
xcrun xcresulttool export attachments --path /tmp/parity-mac.xcresult \
  --output-path /tmp/parity-mac-attachments
# rename per manifest.json into parity/shots/<surface>-mac-<theme>.png
```

iOS/iPad: same with `-scheme ParityIOS` and a simulator
destination. `PARITY_PLATFORM=ipad-compact|ipad-regular`
selects the shot token (destination + orientation decide the
real size class; default is `ios` on phone, `ipad-regular`
on pad).

## Diff + thresholds

`node parity/diff.mjs` compares each web shot to its platform
partners and writes `parity/diff-results.json` (exit 1 on any
failing pair; unshot partners report "not shot yet", never a
pass). Starting thresholds — **calibrate after the first real
pairs** (browser vs CoreText rasterization differs):

- pixel differs when any channel is off by > 32/255
  (`--delta`);
- pair passes at ≤ 2% differing pixels (`--threshold`);
- size mismatch is an automatic fail;
- tighten toward 0.5% as metrics settle; never loosen past
  5% to turn a red pair green — fix the render or mask the
  volatile region in the spec.

`--write-ppm` also emits magenta-on-grey diff images under
`parity/diffs/` (PPM: zero-dependency, opens in Preview).

## Results + ticking boxes

```sh
node parity/emit-result.mjs --workflow 1 --platform web --pass true \
  --shots notes-home-web-light.png,notes-home-web-dark.png
node scripts/check-workflows.mjs
```

A `WORKFLOWS.md` box may be ticked only with: fresh passing
screenshot pairs (light+dark), a passing keyboard walk,
`scripts/parity-check.sh` green, and a fresh
`parity/results/<workflow>-<platform>.json` (plan §5).
Manual-only items (menu-bar extra, Live Activity, cross-app
deep-link click, real iPad size-class switch) additionally
need a device + date sign-off in `parity/MANUAL.md`.

## CI

`.github/workflows/parity.yml` (macOS runner) runs: layer 0,
seed boot, Playwright first slice, Mac XCUITest
build-for-testing, diff over whatever shots exist, and the
workflow gate. Full-matrix UI-test *runs* stay manual until
simulator runtime cost is measured.
