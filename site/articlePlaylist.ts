// Listen playlist: unread articles whose audio is fully prepared,
// played back to back. Pure queue logic, kept out of Articles.tsx
// so it can be unit-tested without rendering.

export interface PlaylistItem {
  _id: string
  // Unified reading/listening position (#609), when the payload
  // carries it; the queue list normally runs on the derived
  // tts.positionSeconds and the player fetches this fresh on start.
  position?: {
    positionSeconds?: number | null
    updatedAt?: string
  } | null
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

// Where to start an article: the unified reading/listening
// position (#609) when known — fresh-fetched on start, or on the
// item — else the derived tts resume seconds. Played/read to
// (near) the end last time starts over, matching the native
// player and the single-article web player (duration - 5).
export function playlistStartSeconds(
  item: PlaylistItem,
  unifiedSeconds?: number | null,
): number {
  const unified =
    unifiedSeconds != null && Number.isFinite(unifiedSeconds)
      ? unifiedSeconds
      : item.position?.positionSeconds
  const position =
    unified != null && Number.isFinite(unified)
      ? unified
      : (item.tts?.positionSeconds ?? 0)
  const duration = item.tts?.durationSeconds ?? null
  if (!position || position < 0) return 0
  if (duration && position >= duration - 5) return 0
  return position
}

// The playlist starts at the list snapshot immediately, then the
// fresh unified position lands: adopt it only when it actually
// differs and playback has not moved on (a seek, or seconds of
// listening past the snapshot, is newer activity — never yank).
export function shouldAdoptUnifiedPosition(
  snapshotStart: number,
  freshStart: number,
  currentTime: number,
): boolean {
  return (
    Math.abs(freshStart - snapshotStart) > 5 &&
    currentTime <= snapshotStart + 5
  )
}

// iOS parity (ReaderPlaylist.swift / Article.swift): duration label,
// listening fraction, previous/next rules, queue merge that never
// drops the playing article.
export function audioDurationLabel(seconds?: number | null): string | null {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return null
  const minutes = Math.max(1, Math.round(seconds / 60))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`
}

export function listeningFraction(
  item: PlaylistItem,
  live?: { id: string | null; currentTime: number; duration: number },
): number | null {
  if (live && live.id === item._id && live.duration > 0) {
    return Math.min(1, Math.max(0, live.currentTime / live.duration))
  }
  const duration = item.tts?.durationSeconds
  const unified = item.position?.positionSeconds
  const position =
    unified != null && Number.isFinite(unified)
      ? unified
      : item.tts?.positionSeconds
  if (!duration || duration <= 0 || position == null) return null
  return Math.min(1, Math.max(0, position / duration))
}

export function playlistIndex(items: PlaylistItem[], currentId: string | null): number {
  return items.findIndex((a) => a._id === currentId)
}

export function canGoPrevious(index: number, currentTime: number): boolean {
  return index > 0 || currentTime > 3
}

export function canGoNext(items: PlaylistItem[], index: number): boolean {
  return index >= 0 && index + 1 < items.length
}

// Previous: restart when more than 3s in, else previous article.
// Returns 'restart', an index, or -1 for no-op.
export function previousAction(
  items: PlaylistItem[],
  currentId: string | null,
  currentTime: number,
): 'restart' | number {
  if (currentTime > 3) return 'restart'
  const index = playlistIndex(items, currentId)
  return index > 0 ? index - 1 : -1
}

// Fresh eligible list, but keep the playing article (at its old
// position) if it fell out of the list.
export function mergePlaylistQueue<T extends PlaylistItem>(
  eligible: T[],
  current: T | null,
  currentIndex: number,
): T[] {
  if (!current) return eligible
  if (eligible.some((a) => a._id === current._id)) return eligible
  const merged = [...eligible]
  merged.splice(Math.min(Math.max(currentIndex, 0), merged.length), 0, current)
  return merged
}
