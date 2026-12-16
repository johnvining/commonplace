#!/usr/bin/env bash
# Build Commonplace with every cache and build folder inside ios/.
#
# Why: Muse's sandbox can write inside the project without asking,
# but the default Xcode/SwiftPM folders under ~/Library cannot. Keeping
# DerivedData, the package cache, and the scratch dir in here means
# agent-run builds stop prompting for permission. Signing is off, so
# these are compile checks; build in Xcode for signed/device builds.
#
# One thing this script cannot move: SwiftPM's manifest diagnostics go
# to ~/Library/Caches/org.swift.swiftpm, with no flag to change it, and
# sandboxed builds fail there. Point that folder in here once, from a
# normal terminal:
#   mv ~/Library/Caches/org.swift.swiftpm ~/Library/Caches/org.swift.swiftpm.backup
#   ln -s "$PWD/.swiftpm-cache" ~/Library/Caches/org.swift.swiftpm
# Undo by removing the link and moving the backup back (or deleting the
# link; the cache recreates itself).
#
# Usage:
#   ./build.sh          Mac app (default)
#   ./build.sh mac      Mac app
#   ./build.sh ios      iOS app (compile only, no signing)
#   ./build.sh reader   Read Later app + share extension (compile only)
#   ./build.sh readermac  Native Mac Read Later app (compile only)
#   ./build.sh kit      SwiftPM package only (fast check)
#   ./build.sh test     SwiftPM tests
#   ./build.sh all      kit, Mac, iOS, then both Read Later apps
set -euo pipefail
cd "$(dirname "$0")"

SWIFTPM_FLAGS="--disable-sandbox --cache-path .swiftpm-cache --config-path .swiftpm/config --security-path .swiftpm/security --scratch-path .build"
XCODE_FLAGS="-project Commonplace.xcodeproj -derivedDataPath $PWD/DerivedData -packageCachePath $PWD/DerivedData/PackageCache CODE_SIGNING_ALLOWED=NO OTHER_SWIFT_FLAGS=-disable-sandbox"

kit() {
  # shellcheck disable=SC2086
  swift build $SWIFTPM_FLAGS
}

tests() {
  # shellcheck disable=SC2086
  swift test $SWIFTPM_FLAGS
}

mac() {
  # shellcheck disable=SC2086
  xcodebuild $XCODE_FLAGS -scheme CommonplaceMac -configuration Debug \
    -destination 'platform=macOS' build
}

ios() {
  # shellcheck disable=SC2086
  xcodebuild $XCODE_FLAGS -scheme Commonplace -configuration Debug \
    -destination 'generic/platform=iOS' build
}

reader() {
  # shellcheck disable=SC2086
  xcodebuild $XCODE_FLAGS -scheme Reader -configuration Debug \
    -destination 'generic/platform=iOS' build
}

readermac() {
  # shellcheck disable=SC2086
  xcodebuild $XCODE_FLAGS -scheme ReaderMac -configuration Debug \
    -destination 'platform=macOS' build
}

case "${1:-mac}" in
  kit) kit ;;
  test) tests ;;
  mac) mac ;;
  ios) ios ;;
  reader) reader ;;
  readermac) readermac ;;
  all) kit; mac; ios; reader; readermac ;;
  *) echo "usage: $0 [mac|ios|reader|readermac|kit|test|all]" >&2; exit 2 ;;
esac
