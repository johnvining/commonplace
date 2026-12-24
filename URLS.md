# URLs and ports — estate registry

The one place app URLs and ports are defined. Every app is
reached three ways, and each layer has its own standard form.
If a port or URL shape changes, change it here first, then in
the copies listed at the bottom. (Canonical home is temporary:
this file belongs in design-system/docs/ once that tree is
editable again; until then this copy governs.)

## Layers

1. **Public (tailnet)** — `https://<host>` plus a suffix from
   the table. Links are always built at runtime from the
   current host; no hostname or public port is hardcoded in
   web code except the suffix table below.
2. **Backend (same host)** — each server listens on its own
   localhost port; sibling servers call these directly
   (`http://127.0.0.1:<port>`). The port comes from the `PORT`
   environment variable, with the table's default in code and
   in the app's Dockerfile.
3. **Native settings** — one server field per app. The entered
   form is the bare base `scheme://host[:port]` (no path);
   APIs mounted under a path (Commonplace `/api`) append it
   in code. Empty/unset means "no server": show setup, make
   no request, and never substitute localhost silently. The
   placeholder shape is `https://example.invalid[:<public
   port>]`; `example.invalid` is also the inert fallback base
   so an ungated code path can never reach a real host.

## Registry

| App | Public suffix | Backend default | Server repo / entry |
|---|---|---|---|
| Commonplace (notes, Read Later `/articles`, Timer `/timer`, Edition `/edition`, Writing `/writing`) | root (`""`, 443) | 3000 (API under `/api`) | commonplace `server/` |
| Not Busy (web) | `:8443` | static site (Docker host 8081 -> 80; dev any static server) | notbusy (nginx image) |
| Daily | `:8444` | 8083 (Not Busy sidecar serves it) | notbusy `embed/` |
| Nutrition | `:8445` | 8082 | nutrition `server.py` |
| Loose Ends | `:8447` | 8791 | loose-ends `server.mjs` |
| Dashboard, Home `/home`, Handoff `/handoff` | `:8449` | 8796 | dashboard `server.mjs` |
| Shoebox | none assigned (deliberately in no cross-app links) | 8795 | shoebox `server.mjs` |
| Not Busy sidecar (API, no web surface) | via `:8444` | 8083; share-only listener 8086 | notbusy `embed/` |

Mongo stays per-app and localhost-only: Commonplace 27017,
Not Busy sidecar 27018 (host-mapped). Public ports 8446 and
8448 are unassigned; do not squat them without updating this
table. The public mapping itself (Tailscale Serve / reverse
proxy from public port to backend port) lives in host config,
not in any repo.

## Canonical cross-app link list

Every web app-links bar and Ctrl+O / Ctrl+Shift+O quick bar
carries this exact list, in this order, built from the
runtime host (Shoebox is never listed, by design):

    home ":8449/home" · handoff ":8449/handoff" ·
    commonplace "" (quick bars: "/") · read later "/articles" ·
    timer "/timer" · edition "/edition" · writing "/writing" ·
    not busy ":8443" · daily ":8444" · nutrition ":8445" ·
    loose ends ":8447" · dashboard ":8449"

## Copies to keep in sync

- Web nav bars: each app's entry HTML (commonplace `site/`,
  notbusy `index.html` + `embed/daily.html`, loose-ends
  `public/`, nutrition `index.html`, dashboard `public/`).
- Web quick bars: same files; guarded by each repo's tests
  (update the pinned list in the same commit).
- Aggregators: dashboard `home.mjs` `homeDefaults()` holds
  the backend URLs above (`127.0.0.1` + backend port).
- Native link derivation: DashboardCore `HomeLinks`,
  TodoCore `SidecarSettings.derived`, NutritionKit's
  loose-ends base — all derive sibling ports from the one
  entered server base instead of storing per-app URLs.
