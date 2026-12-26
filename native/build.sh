#!/usr/bin/env bash
# Build Commonplace with every cache and build folder inside native/.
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
#   ./build.sh kit      SwiftPM package only (fast check)
#   ./build.sh test     SwiftPM tests
#   ./build.sh all      kit, then every shared scheme (compile only)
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

# One compile check per remaining shared scheme, so a break in
# any app target fails CI instead of only the Mac's Xcode Cloud.
scheme_mac() {
  # shellcheck disable=SC2086
  xcodebuild $XCODE_FLAGS -scheme "$1" -configuration Debug \
    -destination 'platform=macOS' build
}

scheme_ios() {
  # shellcheck disable=SC2086
  xcodebuild $XCODE_FLAGS -scheme "$1" -configuration Debug \
    -destination 'generic/platform=iOS' build
}

# UI-test schemes need build-for-testing to compile the test
# targets; a plain build skips them.
scheme_mac_test() {
  # shellcheck disable=SC2086
  xcodebuild $XCODE_FLAGS -scheme "$1" -configuration Debug \
    -destination 'platform=macOS' build-for-testing
}

scheme_ios_test() {
  # shellcheck disable=SC2086
  xcodebuild $XCODE_FLAGS -scheme "$1" -configuration Debug \
    -destination 'generic/platform=iOS' build-for-testing
}

# Every shared scheme must be built by `all`. A new scheme that
# is not wired in below fails here instead of silently going
# unchecked in CI.
check_schemes_covered() {
  local scheme_file scheme
  for scheme_file in Commonplace.xcodeproj/xcshareddata/xcschemes/*.xcscheme; do
    scheme="$(basename "$scheme_file" .xcscheme)"
    case "$scheme" in
      Commonplace|CommonplaceMac|Reader|ReaderMac|Timer|TimerMac|WritingMac|ParityIOS|ParityMac) ;;
      *)
        echo "build.sh: shared scheme '$scheme' is not built by 'all'; add it" >&2
        exit 1
        ;;
    esac
  done
}

all() {
  check_schemes_covered
  kit
  mac
  ios
  reader
  scheme_mac ReaderMac
  scheme_ios Timer
  scheme_mac TimerMac
  scheme_mac WritingMac
  scheme_ios_test ParityIOS
  scheme_mac_test ParityMac
}

case "${1:-mac}" in
  kit) kit ;;
  test) tests ;;
  mac) mac ;;
  ios) ios ;;
  reader) reader ;;
  all) all ;;
  *) echo "usage: $0 [mac|ios|reader|kit|test|all]" >&2; exit 2 ;;
esac
