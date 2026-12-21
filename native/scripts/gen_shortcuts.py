#!/usr/bin/env python3
"""Sync the canonical root shortcuts.json into the Kit bundle.

Usage:
  python3 native/scripts/gen_shortcuts.py          write the native copy
  python3 native/scripts/gen_shortcuts.py --check  fail if it drifted

The repo-root file is the canonical registry (SHORTCUT_SYSTEM.md);
the copy under CommonplaceKit/Resources is generated output, kept
byte-identical like site/shortcutRegistry.json so native help
renders from exactly the registry the checker validated (#550/#551).
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
SOURCE = ROOT / "shortcuts.json"
TARGET = ROOT / "native/Sources/CommonplaceKit/Resources/shortcuts.json"


def main() -> int:
    data = SOURCE.read_bytes()
    if "--check" in sys.argv:
        if not TARGET.exists() or TARGET.read_bytes() != data:
            print("native shortcuts.json is stale; run gen_shortcuts.py", file=sys.stderr)
            return 1
        print("native shortcuts.json matches the canonical registry")
        return 0
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_bytes(data)
    print(f"wrote {TARGET.relative_to(ROOT)} ({len(data)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
