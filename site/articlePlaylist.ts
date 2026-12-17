// Listen playlist: unread articles whose audio is fully prepared,
// played back to back. Pure queue logic, kept out of Articles.tsx
// so it can be unit-tested without rendering.

export interface PlaylistItem {
  _id: string
  tts?: {
    status?: string | null
    durationSeconds?: number | null
    positionSeconds?: number | null
  } | null
}

// Only fully rendered audio belongs in the playlist; a rendering
// article joins once it is ready (the server filter is the source
// of truth — this guards a stale list).
export function playlistItems<T extends PlaylistItem>(articles: T[]): T[] {
  return articles.filter((a) => a.tts?.status === 'ready')
}

export function nextPlaylistIndex(
  items: PlaylistItem[],
  currentId: string | null,
): number {
  if (!items.length) return -1
  const index = items.findIndex((a) => a._id === currentId)
  if (index === -1) return 0
  return index + 1 < items.length ? index + 1 : -1
}

export function playlistTotalSeconds(items: PlaylistItem[]): number {
  return items.reduce((sum, a) => sum + (a.tts?.durationSeconds ?? 0), 0)
}

// Where to start an article: its saved resume position, unless it
// was played to (near) the end last time — then start over.
export function playlistStartSeconds(item: PlaylistItem): number {
  const position = item.tts?.positionSeconds ?? 0
  const duration = item.tts?.durationSeconds ?? null
  if (!position || position < 0) return 0
  if (duration && position >= duration - 5) return 0
  return position
}
