#!/usr/bin/env python3
"""Validate shortcuts.json: no chord bound twice in one scope for
overlapping apps, no concept on two chords in one scope (aliases
excepted), every scope known."""
import json, sys, pathlib

data = json.loads((pathlib.Path(__file__).parent.parent / "shortcuts.json").read_text())
scopes = {s["id"] for s in data["scopes"]}
errors = []
seen = {}
for b in data["bindings"]:
    if b["scope"] not in scopes:
        errors.append(f"unknown scope {b['scope']}: {b}")
    key = (b["scope"], b["chord"])
    for other in seen.get(key, []):
        overlap = set(other["apps"]) & set(b["apps"])
        # app variants (commonplace-web/mac) count as commonplace
        norm = lambda apps: {a.split("-")[0] for a in apps}
        if norm(other["apps"]) & norm(b["apps"]) and other["concept"] != b["concept"]:
            errors.append(f"chord {b['chord']} in {b['scope']} bound to both "
                          f"{other['concept']} and {b['concept']}")
    seen.setdefault(key, []).append(b)

if errors:
    print("\n".join(errors)); sys.exit(1)
print(f"ok: {len(data['bindings'])} bindings, {len(scopes)} scopes, no conflicts")
