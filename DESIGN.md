# Design

This app follows the shared design system:
https://github.com/johnvining/design-system

Pinned version: **v0.14.0**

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
- Web tokens: `site/tokens.css` carries the pinned canonical
  values plus legacy aliases; not-busy syncs this file verbatim.
- To change a design value: change it in the design system
  first, bump its version, then update this app's pinned copy
  and the version pinned above. Fixing a value inside this app
  only is a bug, because the next app will need the same fix.

## Native

Native/Swift adoption of the design tokens is queued and is not
part of the web/docs adoption. No Swift files change until that
work is scheduled separately.

## Version

App version: **1.0.0** (`site/package.json`). Design-system
pin: **v0.14.0**. Versioning: major = server/client
incompatibility (server accepts the previous major client, or
deploy waits for TestFlight); minor = new feature, backward
compatible; patch/build = fixes/styling, marketing version
unmoved. Native marketing-version bumps are filed per platform.
