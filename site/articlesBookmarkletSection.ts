// How big the bookmarklet block on /articles is. Once a save token
// exists the bookmarklet is installed and the block is dead weight, so
// it collapses to one line; the full block shows only with no token,
// right after creation (drag it now), or while managing.

export type BookmarkletSectionMode = 'loading' | 'compact' | 'expanded'

export function bookmarkletSectionMode({
  statusLoaded,
  tokenExists,
  newToken,
  managing,
}: {
  statusLoaded: boolean
  tokenExists: boolean
  newToken: string
  managing: boolean
}): BookmarkletSectionMode {
  if (!statusLoaded) return 'loading'
  if (!tokenExists) return 'expanded'
  if (newToken || managing) return 'expanded'
  return 'compact'
}

export function bookmarkletStatusLine({
  createdAt,
  lastUsedAt,
}: {
  createdAt?: string | null
  lastUsedAt?: string | null
}): string {
  const day = (raw?: string | null) => {
    if (!raw) return null
    const date = new Date(raw)
    return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString()
  }
  const created = day(createdAt)
  const used = day(lastUsedAt)
  return [
    'Bookmarklet ready',
    created ? `created ${created}` : null,
    used ? `last used ${used}` : 'not used yet',
  ]
    .filter(Boolean)
    .join(' · ')
}
