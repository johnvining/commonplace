import { useState } from 'react'
import type { ReactNode } from 'react'

// Web copy of the iOS ListenMiniPlayer (ArticleListenBar.swift):
// seek slider on top; elapsed left, speed + remaining right;
// centered transport. SF Symbols become inline SVG.

export const LISTEN_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2]

export function listenClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`
}

export function PlayIcon() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" className="listen-svg">
      <path d="M3 1.5 L10 6 L3 10.5 Z" fill="currentColor" />
    </svg>
  )
}
export function PauseIcon() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" className="listen-svg">
      <rect x="2" y="1.5" width="3" height="9" fill="currentColor" />
      <rect x="7" y="1.5" width="3" height="9" fill="currentColor" />
    </svg>
  )
}
export function PlayCircleIcon({ pause }: { pause?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="listen-svg-fill">
      <circle cx="12" cy="12" r="11" fill="currentColor" />
      {pause ? (
        <>
          <rect x="8" y="7" width="3" height="10" fill="var(--surface)" />
          <rect x="13" y="7" width="3" height="10" fill="var(--surface)" />
        </>
      ) : (
        <path d="M9.5 7 L17 12 L9.5 17 Z" fill="var(--surface)" />
      )}
    </svg>
  )
}
export function WaveformIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="listen-svg">
      {[4, 8, 12, 16, 20].map((x, i) => {
        const h = [8, 14, 20, 12, 7][i]
        return (
          <rect key={x} x={x - 1.2} y={12 - h / 2} width="2.4" height={h} rx="1.2" fill="currentColor" />
        )
      })}
    </svg>
  )
}
export function MusicListIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="listen-svg" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M9 18V6l10-2v11" />
      <circle cx="6.5" cy="18" r="2.5" fill="currentColor" stroke="none" />
      <circle cx="16.5" cy="15" r="2.5" fill="currentColor" stroke="none" />
      <path d="M3 6h3M3 10h3M3 14h3" />
    </svg>
  )
}
export function BookIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="listen-svg" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M12 6c-2-1.5-4.5-2-8-2v14c3.5 0 6 .5 8 2 2-1.5 4.5-2 8-2V4c-3.5 0-6 .5-8 2z" />
      <path d="M12 6v14" />
    </svg>
  )
}
function BookmarkIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="listen-svg" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M6 3h12v18l-6-4.5L6 21z" />
    </svg>
  )
}
function PrevIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="listen-svg">
      <rect x="4" y="5" width="2.5" height="14" fill="currentColor" />
      <path d="M19 5 L9 12 L19 19 Z" fill="currentColor" />
    </svg>
  )
}
function NextIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="listen-svg">
      <rect x="17.5" y="5" width="2.5" height="14" fill="currentColor" />
      <path d="M5 5 L15 12 L5 19 Z" fill="currentColor" />
    </svg>
  )
}
function SkipIcon({ forward }: { forward?: boolean }) {
  return (
    <span className="listen-skip-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" className="listen-svg" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        {forward ? (
          <>
            <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
            <path d="M17.8 3.5v3.7h-3.7" />
          </>
        ) : (
          <>
            <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" />
            <path d="M6.2 3.5v3.7h3.7" />
          </>
        )}
      </svg>
      <span className="listen-skip-15">15</span>
    </span>
  )
}

export default function ListenMiniPlayer(props: {
  playing: boolean
  currentTime: number
  duration: number
  seekMax: number
  speed: number
  status?: ReactNode
  onToggle: () => void
  onSeek: (seconds: number) => void
  onSkip: (delta: number) => void
  onSpeed: (speed: number) => void
  onPrevious?: () => void
  onNext?: () => void
  // Mark this moment (#608): nil hides the button (playlist bar
  // has no article body to anchor a note to).
  onMark?: () => void
  canMark?: boolean
  canPrevious?: boolean
  canNext?: boolean
}) {
  const [scrubbing, setScrubbing] = useState<number | null>(null)
  const shown = scrubbing ?? props.currentTime
  const remaining =
    props.duration > 0 ? `-${listenClock(Math.max(0, props.duration - shown))}` : '0:00'
  const commit = () => {
    if (scrubbing != null) props.onSeek(scrubbing)
    setScrubbing(null)
  }
  return (
    <div className="listen-mini">
      {props.status}
      <input
        type="range"
        className="listen-mini-seek"
        aria-label="Seek"
        min={0}
        max={Math.max(props.seekMax, 1)}
        step={0.1}
        value={Math.min(shown, Math.max(props.seekMax, 1))}
        onChange={(e) => setScrubbing(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <div className="listen-mini-row">
        <span className="listen-mini-time">{listenClock(shown)}</span>
        <div className="listen-mini-transport">
          {props.onPrevious ? (
            <button type="button" className="listen-mini-btn" onClick={props.onPrevious}
              disabled={!props.canPrevious} aria-label="Previous article">
              <PrevIcon />
            </button>
          ) : null}
          <button type="button" className="listen-mini-btn" onClick={() => props.onSkip(-15)}
            aria-label="Back 15 seconds">
            <SkipIcon />
          </button>
          <button type="button" className="listen-mini-play" onClick={props.onToggle}
            aria-label={props.playing ? 'Pause' : 'Play'}>
            {props.playing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <button type="button" className="listen-mini-btn" onClick={() => props.onSkip(15)}
            aria-label="Forward 15 seconds">
            <SkipIcon forward />
          </button>
          {props.onNext ? (
            <button type="button" className="listen-mini-btn" onClick={props.onNext}
              disabled={!props.canNext} aria-label="Next article">
              <NextIcon />
            </button>
          ) : null}
          {props.onMark ? (
            <button type="button" className="listen-mini-btn" onClick={props.onMark}
              disabled={!props.canMark} aria-label="Mark this moment"
              title="Mark this moment">
              <BookmarkIcon />
            </button>
          ) : null}
        </div>
        <span className="listen-mini-right">
          <select
            className="listen-mini-speed"
            aria-label="Playback speed"
            value={props.speed}
            onChange={(e) => props.onSpeed(Number(e.target.value))}
          >
            {LISTEN_SPEEDS.map((v) => (
              <option key={v} value={v}>{v}x</option>
            ))}
          </select>
          <span className="listen-mini-time">{remaining}</span>
        </span>
      </div>
    </div>
  )
}
