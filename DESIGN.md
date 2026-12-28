# Design

This app follows the shared design system:
https://github.com/johnvining/design-system

Pinned version: **v0.46.0** (machine-readable pin:
`site/design-system.json`)


Before any UI work, read in that repo:

- `skills/apply-design-system/SKILL.md`
- `docs/guidelines.md` — including the keyboard principles, the
  type scale table, and the single-source values list
- `tokens/tokens.json` — the canonical token values

## Rules

- Tokens are the single source of truth for icon colors
  (`icon-*`), widget background (`widget-background`), accent,
  surface, hairline and status colors, the type scale, radii,
  and layout widths. Never re-specify these values in this app;
  reference the token.
- Keyboard behavior and type sizes are defined in the design
  system guidelines, not here. Same key, same meaning, every app;
  type only from the scale table, no literal one-off sizes.
- Cards are for discrete content units (a note, a stat).
  Sidebars, headers, lists, and related-item lists are plain
  rows, not cards.
- Header: brand + system details (counts) left; a few global
  icon actions / view options right, with tooltip, label, and
  shortcut. No refresh button where auto-refresh exists.
  Sidebar width is the shared `--sidebar-width` token.
- Web tokens: `site/tokens.css` is a verbatim vendored copy of
  the design system's `tokens/tokens.css` under the standard
  vendoring contract (design-system `docs/vendoring.md`).
  `site/design-system.json` pins the version and maps each
  vendored file; `site/scripts/design-system-sync.mjs` (itself
  vendored) syncs them. From `site/`:
  `node scripts/design-system-sync.mjs` copies and re-pins,
  `node scripts/design-system-sync.mjs --check` fails on drift.
  This app's legacy token aliases are local, not vendored: they
  live in `site/token-aliases.css`, loaded after `tokens.css`.
- To change a design value: change it in the design system
  first, bump its version, then update this app's pinned copy
  and the version pinned above. Fixing a value inside this app
  only is a bug, because the next app will need the same fix.

## Version

App version: **1.1.0** (`site/package.json`). Design-system
pin: **v0.46.0** (`site/design-system.json`). Versioning: major = server/client
incompatibility (server accepts the previous major client, or
deploy waits for TestFlight); minor = new feature, backward
compatible; patch/build = fixes/styling, marketing version
unmoved. Native marketing-version bumps are filed per platform.
