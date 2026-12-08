#!/usr/bin/env bash
# Layer-0 parity gate (U0): every existing check, in one command.
# Runs from anywhere; each gate runs in its own project dir, exactly as
# documented there. Stops at the first failure.
#
#   scripts/parity-check.sh
#
# Note: the server suite starts an in-memory Mongo, which needs to bind a
# local port — in a sandbox that forbids listening it fails there with
# EPERM before any test runs. That is environmental, not a test failure.
set -euo pipefail
cd "$(dirname "$0")/.."

step() { printf '\n=== %s ===\n' "$1"; }

step "iOS privacy declarations"
# Camera capture (document scanner + photo notes) terminates at
# runtime without this key, and no build or unit test catches it.
if ! /usr/libexec/PlistBuddy -c 'Print :NSCameraUsageDescription' ios/Commonplace-Info.plist >/dev/null 2>&1; then
  echo "FAIL: NSCameraUsageDescription missing from ios/Commonplace-Info.plist"
  exit 1
fi

step "server tests (server/ npm test)"
(cd server && npm test)

step "site typecheck (site/ npm run typecheck)"
(cd site && npm run typecheck)

step "site tests (site/ npm test)"
(cd site && npm test)

step "ios kit tests (ios/build.sh test)"
ios/build.sh test

step "ios builds (ios/build.sh all)"
ios/build.sh all

printf '\nparity-check: all gates green\n'
