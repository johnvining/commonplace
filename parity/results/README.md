# Parity results (generated)

One JSON per workflow x platform: `<workflow>-<platform>.json`
(e.g. `1-mac.json`, `7-web.json`), written by
`parity/emit-result.mjs` (called by the Playwright wrapper,
XCUITest wrapper, or by hand after a manual sign-off).

Shape: `{ workflow, platform, pass, shots, gitSha, ts }`.

`scripts/check-workflows.mjs` fails CI when a ticked
`WORKFLOWS.md` box has no fresh passing file here. Files in
this directory are evidence, not fixtures — regenerate them by
re-running the harness, never hand-edit a pass into existence.
