import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import axios from 'axios'
// Side-effect import: Database sets axios credentials + CSRF header.
import './Database'

// Send to Loose Ends: one quiet button, shared by edition story
// actions and the Read Later reader (article + highlight). The
// commonplace server proxies to Loose Ends; the item lands
// unfiled in its inbox. Disabled while sending; the clientId is
// minted once per send and reused on retry, so a double click
// or a lost response cannot duplicate the item. After sending:
// "In loose ends" + Undo (routes the item to Loose Ends trash;
// a later send mints a fresh clientId). Failure is toasted by
// the Database interceptor and the button returns to idle —
// nothing is lost.

const url_api =
  process.env.NODE_ENV === 'production'
    ? '/api/loose-ends'
    : 'http://localhost:3000/api/loose-ends'

export interface LooseEndsPayload {
  kind: 'article' | 'highlight'
  title?: string
  url?: string
  outlet?: string
  text?: string
  source: string
}

function mintClientId(): string {
  return (
    'cp-' +
    Date.now().toString(36) +
    '-' +
    Math.random().toString(36).slice(2, 10)
  )
}

export async function sendToLooseEnds(
  payload: LooseEndsPayload,
  clientId: string
): Promise<string> {
  const res = await axios.post(url_api, { ...payload, clientId })
  return res.data.data.itemId as string
}

export async function undoLooseEnds(itemId: string): Promise<void> {
  await axios.delete(url_api + '/' + encodeURIComponent(itemId))
}

export function SendToLooseEndsButton({
  payload,
  className,
  hint,
  title,
  doneClassName,
  onSent,
  triggerId,
  icon,
}: {
  payload: LooseEndsPayload
  className?: string
  /** Keyboard hint shown like the neighbouring actions, if any. */
  hint?: string
  title?: string
  /** Class for the "In loose ends" state label. */
  doneClassName?: string
  onSent?: () => void
  /** Keyboard path: a window 'send-to-loose-ends' event whose
   *  detail equals this id triggers the same send as a click,
   *  so button state stays the single source of truth. */
  triggerId?: string
  /** Compact icon rendering (edition action row): icon instead
   *  of the text label, sent state is the same icon active with
   *  an undo tooltip; aria-label carries the words. */
  icon?: ReactNode
}) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'undoing'>(
    'idle'
  )
  const clientIdRef = useRef<string | null>(null)
  const itemIdRef = useRef<string | null>(null)

  const send = async () => {
    if (state === 'sending' || state === 'undoing') return
    if (state === 'sent') return undoRef.current()
    if (!clientIdRef.current) clientIdRef.current = mintClientId()
    setState('sending')
    try {
      itemIdRef.current = await sendToLooseEnds(
        payload,
        clientIdRef.current
      )
      setState('sent')
      onSent?.()
    } catch {
      // Toasted by the Database interceptor; same clientId on
      // retry, so a send that landed without a response dedupes.
      setState('idle')
    }
  }

  const undoRef = useRef<() => Promise<void>>(async () => {})
  const sendRef = useRef(send)
  sendRef.current = send
  useEffect(() => {
    if (!triggerId) return
    const onTrigger = (e: Event) => {
      if ((e as CustomEvent).detail === triggerId) void sendRef.current()
    }
    window.addEventListener('send-to-loose-ends', onTrigger)
    return () => window.removeEventListener('send-to-loose-ends', onTrigger)
  }, [triggerId])

  const undo = async () => {
    // (assigned to undoRef below for the keyboard toggle)
    if (!itemIdRef.current || state === 'undoing') return
    setState('undoing')
    try {
      await undoLooseEnds(itemIdRef.current)
      itemIdRef.current = null
      clientIdRef.current = null
      setState('idle')
    } catch {
      setState('sent')
    }
  }

  undoRef.current = undo
  if (state === 'sent' || state === 'undoing') {
    if (icon) {
      return (
        <button
          type="button"
          className={(className ?? '') + ' active'}
          disabled={state === 'undoing'}
          aria-label="In Loose Ends — undo"
          aria-pressed={true}
          title="In Loose Ends — undo (l)"
          onClick={() => void undo()}
        >
          {icon}
        </button>
      )
    }
    return (
      <>
        <span className={doneClassName}>In loose ends</span>
        <button
          type="button"
          className={className}
          disabled={state === 'undoing'}
          title="Remove from Loose Ends"
          onClick={() => void undo()}
        >
          Undo
        </button>
      </>
    )
  }
  return (
    <button
      type="button"
      className={className}
      disabled={state === 'sending'}
      title={title ?? 'Send to Loose Ends'}
      aria-label={icon ? 'Send to Loose Ends' : undefined}
      onClick={() => void send()}
    >
      {icon ?? (state === 'sending' ? 'Sending…' : 'Loose ends')}
      {hint && !icon ? (
        <span className="edition-hint">{hint}</span>
      ) : null}
    </button>
  )
}
