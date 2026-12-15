// Audio status for one row of the read-later queue. The list payload
// already carries the tts summary (server serializer), so a row can
// show whether audio exists without a per-row fetch; rows that are
// preparing poll GET /article/:id/tts until they settle.

export interface ArticleAudioSummary {
  status?: string | null
  mock?: boolean | null
  durationSeconds?: number | null
  error?: string | null
  chunksReady?: number | null
  chunksTotal?: number | null
}

export type ArticleAudioView =
  | { kind: 'prepare'; label: 'Prepare audio' }
  | { kind: 'preparing'; label: string }
  | { kind: 'ready'; label: string }
  | { kind: 'failed'; label: 'Retry audio'; error: string | null }

export function audioDurationLabel(seconds?: number | null): string | null {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return null
  const minutes = Math.max(1, Math.round(seconds / 60))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`
}

export function articleAudioView(
  tts?: ArticleAudioSummary | null,
): ArticleAudioView {
  switch (tts?.status) {
    case 'queued':
    case 'rendering': {
      // Still preparing until fully ready, even though early chunks
      // are already playable in the reader (progressive playback).
      const base = tts.mock ? 'Preparing mock audio…' : 'Preparing audio…'
      const progress =
        tts.chunksTotal && tts.chunksTotal > 1
          ? ` ${tts.chunksReady ?? 0}/${tts.chunksTotal}`
          : ''
      return { kind: 'preparing', label: base + progress }
    }
    case 'ready': {
      const duration = audioDurationLabel(tts.durationSeconds)
      const base = tts.mock ? 'Mock audio ready' : 'Audio ready'
      return { kind: 'ready', label: duration ? `${base} · ${duration}` : base }
    }
    case 'failed':
      return { kind: 'failed', label: 'Retry audio', error: tts.error || null }
    default:
      return { kind: 'prepare', label: 'Prepare audio' }
  }
}

export function audioIsPreparing(tts?: ArticleAudioSummary | null): boolean {
  return tts?.status === 'queued' || tts?.status === 'rendering'
}
