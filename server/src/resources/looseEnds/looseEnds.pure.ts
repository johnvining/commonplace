// Pure helpers for send-to-Loose-Ends: payload validation and
// the item body. No network, no env — unit-tested directly.

export interface LooseEndsSend {
  kind: 'article' | 'highlight'
  title?: string
  url?: string
  outlet?: string
  text?: string
  source: string
  clientId: string
}

const MAX = { title: 500, url: 2000, outlet: 200, text: 10000 }

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export function validateLooseEndsSend(
  raw: Record<string, unknown> | null | undefined
): { ok: true; value: LooseEndsSend } | { ok: false; error: string } {
  const body = raw ?? {}
  const kind = body.kind === 'highlight' ? 'highlight' : 'article'
  const title = clean(body.title, MAX.title)
  const url = clean(body.url, MAX.url)
  const outlet = clean(body.outlet, MAX.outlet)
  const text = clean(body.text, MAX.text)
  const source = clean(body.source, 40) || 'commonplace'
  const clientId = clean(body.clientId, 80)
  if (!/^[\w-]{1,80}$/.test(clientId))
    return { ok: false, error: 'clientId required' }
  if (url && !/^https?:\/\//i.test(url))
    return { ok: false, error: 'url must be http(s)' }
  if (kind === 'highlight' && !text)
    return { ok: false, error: 'highlight text required' }
  if (kind === 'article' && !url && !title)
    return { ok: false, error: 'article url or title required' }
  return {
    ok: true,
    value: { kind, title, url, outlet, text, source, clientId },
  }
}

// The Loose Ends item body, plain text John can triage as-is:
// highlight quoted first, then title/outlet, then the URL last
// so it stays tappable and the guesser sees it.
export function looseEndsBody(send: LooseEndsSend): string {
  const lines: string[] = []
  if (send.kind === 'highlight' && send.text) lines.push(`"${send.text}"`)
  const attribution = [send.title, send.outlet].filter(Boolean).join(' — ')
  if (attribution)
    lines.push(send.kind === 'highlight' ? `— ${attribution}` : attribution)
  if (send.url) lines.push(send.url)
  return lines.join('\n')
}
