// Folder choices for the Feeds page. A feed's folder is a section
// hint (prior) at edition build time, nothing more — switching it
// never moves stories already placed.

/** Trim/collapse a typed folder name; empty means no folder. */
export function normalizeFolderInput(
  value: string | null | undefined
): string | null {
  const name = (value ?? '').trim().replace(/\s+/g, ' ')
  return name ? name.slice(0, 80) : null
}

/**
 * Existing folders across all feeds, sorted, de-duped
 * case-insensitively (first spelling wins). The current feed's own
 * folder is always present even if no other feed uses it.
 */
export function feedFolderOptions(
  feeds: Array<{ folder?: string | null }>,
  current?: string | null
): string[] {
  const byKey = new Map<string, string>()
  for (const f of feeds) {
    const name = normalizeFolderInput(f.folder)
    if (name && !byKey.has(name.toLowerCase())) {
      byKey.set(name.toLowerCase(), name)
    }
  }
  const own = normalizeFolderInput(current)
  if (own && !byKey.has(own.toLowerCase())) {
    byKey.set(own.toLowerCase(), own)
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b))
}
