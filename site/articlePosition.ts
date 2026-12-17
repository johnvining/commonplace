// Unified reading/listening position, client side (see server
// utils/articlePosition.ts for the contract): one canonical spot
// per article anchored to the body text. Reading reports the
// paragraph at the top of the viewport; listening reports seconds;
// the server resolves both to the same offset and maintains the
// derived progress/positionSeconds. Pure helpers here so they can
// be unit-tested without rendering.

export interface ArticlePosition {
  charOffset: number
  anchorText: string
  source: 'read' | 'listen'
  // ISO stamp of the activity that set the position.
  updatedAt: string
  progress: number
  positionSeconds: number | null
  derived?: boolean
}

// Local fallback copy: saved on every report, so a failed request
// or a closed tab does not lose the spot; pushed up on next open
// when it is newer than the server's.
export interface LocalArticlePosition {
  anchorText: string
  progress: number
  updatedAt: number
}

export const localPositionKey = (articleId: string) =>
  `article-position-${articleId}`

export function readLocalPosition(
  articleId: string,
): LocalArticlePosition | null {
  try {
    const raw = localStorage.getItem(localPositionKey(articleId))
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (
      typeof parsed?.anchorText !== 'string' ||
      typeof parsed?.progress !== 'number' ||
      typeof parsed?.updatedAt !== 'number'
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function writeLocalPosition(
  articleId: string,
  position: LocalArticlePosition,
) {
  try {
    localStorage.setItem(localPositionKey(articleId), JSON.stringify(position))
  } catch {}
}

// Which spot to restore on open: the local copy only when its
// activity is strictly newer than the server's canonical position
// (a save that never landed). Otherwise the server wins — it may
// carry listening from another device.
export function restoreChoice(
  server: ArticlePosition | null | undefined,
  local: LocalArticlePosition | null,
): 'server' | 'local' | 'none' {
  if (!server && !local) return 'none'
  if (!local) return 'server'
  if (!server) return 'local'
  const serverStamp = new Date(server.updatedAt).getTime()
  return local.updatedAt > serverStamp ? 'local' : 'server'
}

// Find anchor text in rendered body text (whitespace differs
// between DOM text and the server's plain text). Repeated
// paragraphs resolve to the occurrence nearest the hint fraction,
// so restore does not jump to an earlier copy. Returns the offset
// into `fullText`, or -1.
export function findAnchorInText(
  fullText: string,
  anchorText: string,
  hintFraction?: number | null,
): number {
  const snippet = anchorText.replace(/\s+/g, ' ').trim().slice(0, 120)
  if (!snippet || !fullText) return -1
  let norm = ''
  const map: number[] = []
  let pendingSpaceAt = -1
  for (let i = 0; i < fullText.length; i++) {
    const ch = fullText[i]
    if (/\s/.test(ch)) {
      if (norm && pendingSpaceAt < 0) pendingSpaceAt = i
      continue
    }
    if (pendingSpaceAt >= 0) {
      norm += ' '
      map.push(pendingSpaceAt)
      pendingSpaceAt = -1
    }
    norm += ch
    map.push(i)
  }
  const hint =
    hintFraction != null && Number.isFinite(hintFraction)
      ? Math.min(1, Math.max(0, hintFraction)) * fullText.length
      : null
  let best = -1
  let bestDistance = Infinity
  let from = 0
  for (;;) {
    const at = norm.indexOf(snippet, from)
    if (at < 0) break
    const offset = map[at] ?? at
    if (hint == null) return offset
    const distance = Math.abs(offset - hint)
    if (distance < bestDistance) {
      bestDistance = distance
      best = offset
    }
    from = at + 1
  }
  return best
}

// The block at the top of the viewport is the reading spot: the
// first block whose bottom is below the header line. Blocks are
// {text, bottom} in document order (bottom = getBoundingClientRect
// bottom). At the very top of the page the first block wins.
export function topBlockAnchor(
  blocks: Array<{ text: string; bottom: number }>,
  headerLine: number,
): string {
  for (const block of blocks) {
    const text = block.text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (block.bottom > headerLine) return text.slice(0, 160)
  }
  const last = [...blocks].reverse().find(b => b.text.trim())
  return last ? last.text.replace(/\s+/g, ' ').trim().slice(0, 160) : ''
}
