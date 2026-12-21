import type { Request } from 'express'
import { httpError } from '../article/article.controllers.js'
import { looseEndsBody, validateLooseEndsSend } from './looseEnds.pure.js'

// Send to Loose Ends, server-to-server: the browser never holds
// a Loose Ends address or token. Configured by env only:
//   LOOSE_ENDS_URL    base URL of the Loose Ends server
//   LOOSE_ENDS_TOKEN  optional, sent as x-loose-ends-token
// Unconfigured = plain 503, nothing sent. The item lands
// unfiled in the Loose Ends inbox (capture with no destination);
// client_id makes a retry/double-click land once. Undo routes
// the item to Loose Ends trash.

function looseEndsBase(): string {
  const url = (process.env.LOOSE_ENDS_URL || '').replace(/\/+$/, '')
  if (!url)
    throw httpError(503, 'Loose Ends is not configured on this server.')
  return url
}

async function looseEndsFetch(path: string, init: RequestInit) {
  const token = process.env.LOOSE_ENDS_TOKEN
  let res: Response
  try {
    res = await fetch(looseEndsBase() + path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'x-loose-ends-token': token } : {}),
      },
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    throw httpError(502, 'Could not reach Loose Ends. Nothing was sent.')
  }
  const data = (await res.json().catch(() => null)) as Record<
    string,
    unknown
  > | null
  if (!res.ok) {
    const message =
      data && typeof data.error === 'string'
        ? data.error
        : `Loose Ends refused (${res.status}).`
    throw httpError(502, message)
  }
  return data
}

export const reqSendToLooseEnds = async (req: Request) => {
  const checked = validateLooseEndsSend(req.body)
  if (!checked.ok) throw httpError(400, checked.error)
  const send = checked.value
  const data = await looseEndsFetch('/api/capture', {
    method: 'POST',
    body: JSON.stringify({
      body: looseEndsBody(send),
      source: send.source,
      source_ref: send.url || null,
      client_id: send.clientId,
    }),
  })
  const item = (data?.item ?? {}) as { id?: string; state?: string }
  if (!item.id) throw httpError(502, 'Loose Ends did not confirm the item.')
  return {
    itemId: item.id,
    state: item.state ?? 'inbox',
    deduped: Boolean(data?.deduped),
  }
}

export const reqUndoLooseEnds = async (req: Request) => {
  const id = String(req.params.id || '')
  if (!/^[\w-]{1,80}$/.test(id)) throw httpError(400, 'bad item id')
  await looseEndsFetch(`/api/items/${encodeURIComponent(id)}/route`, {
    method: 'POST',
    body: JSON.stringify({ destination: 'trash' }),
  })
  return { undone: true }
}
