import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import * as db from './Database'
import { setTimerTitle } from './pageTitle'

// The shared running timer, centered in the top bar: serif C, subject,
// and ticking elapsed. Polls the server timer (shared with iOS/Mac)
// every 5s; clicking goes to the Time page.
export default function TopBarTimer() {
  const [timer, setTimer] = useState<{ key: string; kind: string; label?: string; startedAt: number; startedBy?: string | null } | null>(null)
  const [resolvedLabel, setResolvedLabel] = useState('')
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    let alive = true
    const fetchTimer = () => {
      db.getRunningTimer()
        .then((res: any) => {
          if (!alive) return
          const t = res.data?.data?.timer
          if (t && t.key && Number.isFinite(Date.parse(t.startedAt))) {
            const next = { key: t.key, kind: t.kind, label: t.label, startedAt: Date.parse(t.startedAt), startedBy: t.startedBy ?? null }
            // Keep the same object when a poll returns the same
            // timer: a fresh identity every 5s fired the title
            // cleanup below, flashing the page title over the
            // elapsed tab title on the timer page (#438).
            setTimer((prev) =>
              prev &&
              prev.key === next.key &&
              prev.kind === next.kind &&
              prev.label === next.label &&
              prev.startedAt === next.startedAt &&
              prev.startedBy === next.startedBy
                ? prev
                : next
            )
          } else {
            setTimer(null)
          }
        })
        .catch(() => {})
    }
    fetchTimer()
    const poll = setInterval(fetchTimer, 5000)
    const onFocus = () => fetchTimer()
    window.addEventListener('focus', onFocus)
    return () => {
      alive = false
      clearInterval(poll)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  // A shared timer can arrive with only its subject key (for example,
  // one started by another client before it supplied a label). Resolve
  // pile/work keys to their names instead of showing the internal ID.
  useEffect(() => {
    setResolvedLabel('')
    if (!timer || timer.label) return
    const match = timer.key.match(/^(pile|work):(.+)$/)
    if (!match) return
    let alive = true
    db.getInfo(match[1] === 'pile' ? db.types.pile : db.types.work, match[2])
      .then((res: any) => {
        const name = res.data?.data?.name
        if (alive && name) setResolvedLabel(name)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [timer?.key, timer?.label])

  useEffect(() => {
    if (!timer) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [timer])

  // Elapsed in the tab title while running (#415), so the timer is
  // visible with the tab in the background: "12:34 · Commonplace".
  // The page-title owner keeps page writes underneath this override
  // and restores the latest one when the timer clears.
  useEffect(() => {
    if (!timer) return
    const sec = Math.max(0, Math.floor((now - timer.startedAt) / 1000))
    const h = Math.floor(sec / 3600)
    const m = Math.floor((sec % 3600) / 60)
    const s = sec % 60
    const elapsed = h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`
    setTimerTitle(`${elapsed} · Commonplace`)
  }, [timer, now])

  useEffect(() => {
    if (!timer) return
    return () => setTimerTitle(null)
  }, [timer])

  if (!timer) return null

  const elapsedSec = Math.max(0, Math.floor((now - timer.startedAt) / 1000))
  const h = Math.floor(elapsedSec / 3600)
  const m = Math.floor((elapsedSec % 3600) / 60)
  const s = elapsedSec % 60
  const elapsed = h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
  const label = timer.label || resolvedLabel || timer.key.replace(/^(pile|work|title):/, '')

  return (
    <Link
      to="/time"
      className="topbar-timer"
      title={`Started ${new Date(timer.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} by ${timer.startedBy ?? 'unknown app'} — open the Time page`}
    >
      <span className="topbar-timer-kind">{timer.kind === 'reading' ? 'Reading' : 'Writing'}</span>
      <span className="topbar-timer-label">{label}</span>
      <span className="topbar-timer-elapsed">{elapsed}</span>
    </Link>
  )
}
