// Vendored design-system files: sync and drift check.
//
// This script is the vendoring contract (docs/vendoring.md in the
// design-system repo). Each web app vendors a copy of this file
// (conventionally scripts/design-system-sync.mjs, itself listed in
// the pin file so it stays current) plus a design-system.json pin
// at the app root:
//
//   {
//     "version": "0.44.0",
//     "files": {
//       "public/tokens.css": "tokens/tokens.css",
//       "public/app-nav.js": "embed/app-nav.js",
//       "scripts/design-system-sync.mjs": "scripts/design-system-sync.mjs"
//     }
//   }
//
// Keys are paths in the app, values are paths in the design-system
// checkout. Vendored files are verbatim copies, edited only in the
// design system. Usage, from the app root:
//
//   node scripts/design-system-sync.mjs [--from <design-system-checkout>]
//   node scripts/design-system-sync.mjs --check [--from <checkout>]
//
// --from defaults to $DESIGN_SYSTEM_DIR, else ../design-system
// relative to the app root. Sync copies every listed file and
// updates the pin to the checkout's version. --check copies
// nothing and exits 1 listing every missing or differing file and
// any pin drift, so CI or a pre-commit hook fails on a hand edit.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PIN_FILE = "design-system.json";

function safeJoin(base, rel, what) {
  if (!rel || isAbsolute(rel)) throw new Error(`${what} must be a relative path: ${JSON.stringify(rel)}`);
  const full = resolve(base, rel);
  if (relative(resolve(base), full).startsWith(".."))
    throw new Error(`${what} escapes its root: ${rel}`);
  return full;
}

export function loadPin(root) {
  const path = join(root, PIN_FILE);
  if (!existsSync(path)) throw new Error(`no ${PIN_FILE} at ${root}; see docs/vendoring.md`);
  const pin = JSON.parse(readFileSync(path, "utf8"));
  if (!pin.version || typeof pin.version !== "string")
    throw new Error(`${PIN_FILE}: "version" must be the pinned design-system version string`);
  if (!pin.files || typeof pin.files !== "object" || !Object.keys(pin.files).length)
    throw new Error(`${PIN_FILE}: "files" must map app paths to design-system paths`);
  for (const [dest, source] of Object.entries(pin.files)) {
    safeJoin(root, dest, `files key ${dest}`);
    if (typeof source !== "string") throw new Error(`${PIN_FILE}: files[${dest}] must be a string path`);
  }
  return pin;
}

export function sourceVersion(from) {
  const pkgPath = join(from, "package.json");
  if (!existsSync(pkgPath))
    throw new Error(`no package.json in ${from}; --from must point at a design-system checkout`);
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  if (pkg.name !== "design-system" || !pkg.version)
    throw new Error(`${from} is not a design-system checkout (package.json name/version)`);
  return pkg.version;
}

// check=true: report only. check=false: copy and re-pin.
// Returns { version, pin, drift, results } where each result is
// { dest, source, status: "ok" | "missing" | "differs" | "synced" }.
export function syncDesignSystem({ root, from, check = false }) {
  const pin = loadPin(root);
  const version = sourceVersion(from);
  const results = [];
  for (const [dest, source] of Object.entries(pin.files)) {
    const srcPath = safeJoin(from, source, `files[${dest}]`);
    const dstPath = safeJoin(root, dest, `files key ${dest}`);
    if (!existsSync(srcPath)) throw new Error(`design-system file not found: ${source} (in ${from})`);
    const src = readFileSync(srcPath);
    const status = !existsSync(dstPath) ? "missing"
      : readFileSync(dstPath).equals(src) ? "ok" : "differs";
    if (!check && status !== "ok") {
      mkdirSync(dirname(dstPath), { recursive: true });
      copyFileSync(srcPath, dstPath);
      results.push({ dest, source, status: "synced" });
    } else {
      results.push({ dest, source, status });
    }
  }
  const pinBefore = pin.version;
  const pinDrift = pinBefore !== version;
  if (!check && pinDrift) {
    pin.version = version;
    writeFileSync(join(root, PIN_FILE), JSON.stringify(pin, null, 2) + "\n");
  }
  const drift = pinDrift || results.some((r) => r.status === "missing" || r.status === "differs");
  return { version, pin: pinBefore, pinDrift, drift, results };
}

function parseArgs(argv) {
  const args = { check: false, from: null, root: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--check") args.check = true;
    else if (argv[i] === "--from") args.from = argv[++i];
    else if (argv[i] === "--root") args.root = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  args.root = resolve(args.root);
  args.from = resolve(args.from ?? process.env.DESIGN_SYSTEM_DIR ?? join(args.root, "..", "design-system"));
  return args;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const { version, pin, pinDrift, drift, results } = syncDesignSystem(args);
    for (const r of results)
      if (r.status !== "ok") console.log(`${r.status}: ${r.dest} (from ${r.source})`);
    if (pinDrift)
      console.log(args.check
        ? `pin drift: ${PIN_FILE} pins ${pin}, design-system checkout is ${version}`
        : `pin updated: ${pin} -> ${version}`);
    if (args.check && drift) {
      console.error("vendored design-system files have drifted; run: node scripts/design-system-sync.mjs");
      process.exit(1);
    }
    console.log(args.check
      ? `vendored design-system files in sync at v${version}`
      : `vendored design-system files synced at v${version}`);
  } catch (err) {
    console.error(`design-system-sync: ${err.message}`);
    process.exit(2);
  }
}
