import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import * as api from './editionApi'
import type { EditionPayload, EditionStory } from './editionApi'
import { storyMailto } from './editionMailto'
import { showToast } from './Toast'
import { SendToLooseEndsButton } from './SendToLooseEnds'
import { allShortcutSections } from './HelpOverlay'
import './edition.css'
import editionFavicon from 'url:./favicon-edition.svg'
import editionFaviconDark from 'url:./favicon-edition-dark.svg'
import { useSurfaceFavicon } from './favicon'
import { isPlainLeftClick } from './utils'

// edition: the weekday newspaper (publish days default Mon-Fri,
// skipping US federal holidays). Front page + sections, frozen
// at fetch. Keyboard: j/k move, Enter read (saves to Read Later and
// opens it there), e email, l loose ends, r read later, x mark read,
// + / - thumbs, d show/hide read (hidden by default,
// persisted),
// up/down, o other outlets, plain 1-8 section (never Cmd/Ctrl+digit: browser tabs), ? help. No refresh button — the edition
// does not change during the day. There is no edition reader:
// reading happens in Read Later (/article/:id), and Back returns
// here with scroll and selection restored.

// Section jump targets are real hash anchors, so Cmd/Ctrl/middle-
// click on a section name opens the edition at that section in a
// background tab; a plain click jumps in place (jumpToSection).
export function editionSectionSlug(section: string): string {
  return 'section-' + section.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

// Counts agree in number, everywhere (design-system copy rule).
function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

// Date keys only in the UI — no fetch/publish clock time anywhere
// (John, 2026-12-21: "don't show time"). Story bylines show no
// clock time either (author/outlet only).
function dateKeyLabel(
  dateKey: string | null | undefined,
  opts: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }
): string {
  if (!dateKey) return ''
  return new Date(dateKey + 'T12:00:00').toLocaleDateString(
    undefined,
    opts
  )
}

// Edition lives on the commonplace host, so there is no separate
// cross-app-links entry for it; the tab icon is the one place it
// gets its own identity (folded page, icon cream/blue tokens).
function useEditionFavicon() {
  useSurfaceFavicon(editionFavicon, editionFaviconDark)
}

// Standard header row: lowercase brand + muted tabular system
// details left, global view actions right. Archive/history is a
// header view action, per the design system.
function EditionHeader({
  date,
  details,
  links,
}: {
  date?: string
  details?: string
  links: Array<{ to: string; label: string; title?: string }>
}) {
  return (
    <div className="edition-brand">
      <Link to="/edition" className="brand">
        edition
      </Link>
      {date ? <span className="brand-date">{date}</span> : null}
      {details ? (
        <span
          className={
            'brand-meta' + (date ? ' brand-meta-rest' : '')
          }
        >
          {details}
        </span>
      ) : null}
      <nav>
        {links.map((l) => (
          <Link key={l.to} to={l.to} title={l.title ?? l.label}>
            {l.label}
          </Link>
        ))}
      </nav>
    </div>
  )
}

// Publication names are italic (John, 2026-12-21); author and
// other byline parts stay upright.
function Publication({ name }: { name: string }) {
  return <em className="edition-publication">{name}</em>
}

function Byline({ story: s }: { story: EditionStory }) {
  const parts: ReactNode[] = []
  if (s.author) parts.push(s.author)
  if (s.outlet) parts.push(<Publication name={s.outlet} />)
  if (s.translated) {
    parts.push(
      s.language ? `translated from ${s.language}` : 'translated'
    )
  } else if (s.language) {
    parts.push(s.language)
  }
  if (s.summaryOnly) parts.push('summary only')
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 ? ' · ' : ''}
          {part}
        </span>
      ))}
    </>
  )
}

// Other outlets on the same story, named: "Also covered by
// The Washington Post, MarketWatch" (first three, then +N).
// The full list with headlines is the coverage panel (o).
function alsoCoveredLabel(s: EditionStory): ReactNode | null {
  const others = s.alsoCovered ?? []
  if (!others.length) return null
  const rawNames = others.map((c) => c.outlet).filter(Boolean) as string[]
  if (!rawNames.length) {
    return `Also covered by ${plural(others.length, 'other outlet', 'other outlets')}`
  }
  // Same outlet twice lists once, with its article count.
  const counts = new Map<string, number>()
  for (const n of rawNames) counts.set(n, (counts.get(n) ?? 0) + 1)
  const names = [...counts.entries()].map(([n, c]) =>
    c > 1 ? `${n} (${c})` : n
  )
  const shown = names.slice(0, 3)
  const rest = names.length - 3
  // Companion pieces from the same outlet are related coverage,
  // not other outlets covering the same story.
  const related = rawNames.every((n) => n === s.outlet)
  return (
    <>
      {related ? 'Related in ' : 'Also covered by '}
      {shown.map((name, i) => (
        <span key={name + i}>
          {i > 0 ? ', ' : ''}
          <Publication name={name} />
        </span>
      ))}
      {rest > 0 ? ` +${rest}` : ''}
    </>
  )
}


// Thumbs feedback icons: inline stroke SVGs in the site icon
// language (16px, currentColor, round caps/joins, as App.tsx).
function ThumbIcon({ down }: { down?: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {down ? (
        <>
          <path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H6.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3H10z" />
          <path d="M17 2h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17" />
        </>
      ) : (
        <>
          <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3H14z" />
          <path d="M7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" />
        </>
      )}
    </svg>
  )
}

// Action-row icons: same 16px stroke language as the thumbs.
// The row is icons only (John, 2026-12-21: buttons more compact
// and cleaner); words live in tooltips, aria-labels, and ? help.
function ActionIcon({ paths }: { paths: string[] }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}
const ICONS = {
  read: ['M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z', 'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z'],
  bookmark: ['M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z'],
  mail: [
    'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
    'M22 6l-10 7L2 6',
  ],
  inbox: [
    'M22 12h-6l-2 3h-4l-2-3H2',
    'M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
  ],
  dismiss: ['M18 6L6 18', 'M6 6l12 12'],
  pin: [
    'M12 17v5',
    'M9 3h6l1 7 3 3H5l3-3z',
  ],
  why: [
    'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z',
    'M12 16v-4',
    'M12 8h.01',
  ],
  outlets: [
    'M4 22h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-4 0V9',
    'M18 14h-8',
    'M15 18h-5',
    'M10 6h8v4h-8z',
  ],
}

// Where Back from the Read Later reader should land: the edition
// view as it was (path, scroll, selected story). Saved before
// navigating away, consumed once on return. sessionStorage, not
// history state, so it survives the reader however it is entered;
// the navigate state below carries the same returnTo for any
// in-reader back affordance that reads it.
const RETURN_KEY = 'edition:return'

interface EditionReturn {
  path: string
  scrollY?: number
  selectedId?: string
}

function saveEditionReturn(ret: EditionReturn) {
  try {
    sessionStorage.setItem(RETURN_KEY, JSON.stringify(ret))
  } catch {
    // Private mode etc.: Back still lands on the edition, just
    // without scroll/selection restore.
  }
}

function takeEditionReturn(path: string): EditionReturn | null {
  try {
    const raw = sessionStorage.getItem(RETURN_KEY)
    if (!raw) return null
    const ret = JSON.parse(raw) as EditionReturn
    // Consumed either way: a stale return for another edition
    // view must not jump that view later.
    sessionStorage.removeItem(RETURN_KEY)
    return ret.path === path ? ret : null
  } catch {
    return null
  }
}

/**
 * Read: exactly pressing Read later, then opening it immediately.
 * Saves the story to Read Later (Work in the database, queued),
 * marks it read for the edition's looked-at count, and opens the
 * Read Later reader. The read-later endpoint already returns the
 * article id; the read endpoint may too — either is used, with
 * the story's known article as fallback, then the queue list.
 * Navigates with a push, so browser Back returns to the edition.
 * Returns false (staying put) only if nothing could be saved.
 */
async function openInReadLater(
  story: Pick<EditionStory, '_id' | 'article'>,
  navigate: ReturnType<typeof useNavigate>,
  returnTo: string,
  selectedId?: string
): Promise<boolean> {
  saveEditionReturn({
    path: returnTo,
    // Only a scroll position on the edition view itself is worth
    // restoring; from the retired reader route there is none, and
    // the selected story is scrolled to instead.
    scrollY:
      window.location.pathname === returnTo ? window.scrollY : undefined,
    selectedId: selectedId ?? story._id,
  })
  let route: string | null = null
  try {
    route = api.readLaterRoute(await api.readStory(story._id), story.article)
  } catch {
    return false
  }
  navigate(route ?? '/articles', {
    state: { returnTo, fromEdition: true },
  })
  return true
}

// Optional small comment on why, right after a thumb. Enter
// saves, Escape (or clicking away) skips — it never blocks the
// thumb, which is already saved before this opens.
function FeedbackComment({
  story,
  onChange,
  onDone,
}: {
  story: EditionStory
  onChange: (patch: Partial<EditionStory>) => void
  onDone: () => void
}) {
  const [text, setText] = useState(story.feedbackComment ?? '')
  if (!story.feedback) return null
  const save = () => {
    const value = story.feedback as 1 | -1
    api
      .setFeedback(story._id, value, text)
      .then((r) =>
        onChange({ feedbackComment: r.feedbackComment })
      )
      .catch(() => {})
    onDone()
  }
  return (
    <div className="edition-feedback-comment">
      <input
        autoFocus
        value={text}
        maxLength={280}
        placeholder={
          story.feedback === 1
            ? 'Why more like this? (optional)'
            : 'Why less like this? (optional)'
        }
        aria-label="Comment on this thumb"
        onChange={(e) => setText(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') save()
          else if (e.key === 'Escape') onDone()
        }}
        onBlur={onDone}
      />
      <span>Enter saves · Esc skips</span>
    </div>
  )
}

function StoryActions({
  story,
  onChange,
  hasWhy,
  whyOpen,
  onWhy,
  onThumb,
}: {
  story: EditionStory
  onChange: (patch: Partial<EditionStory>) => void
  hasWhy?: boolean
  whyOpen?: boolean
  onWhy?: () => void
  onThumb?: (value: number) => void
}) {
  const [busy, setBusy] = useState('')
  const navigate = useNavigate()
  const location = useLocation()
  const act = async (name: string, fn: () => Promise<void>) => {
    setBusy(name)
    try {
      await fn()
    } catch {
      // Database interceptor already toasted the server message.
    } finally {
      setBusy('')
    }
  }
  // One compact icon row, in the order John scans: read, save,
  // send, dismiss, thumbs, then the quiet extras. Active state
  // is filled + tooltip words; no state text in the row.
  return (
    <div className="edition-actions">
      <a
        href={`/edition/story/${story._id}`}
        aria-label="Read in Read Later"
        title="Read in Read Later (Enter)"
        aria-disabled={!!busy || undefined}
        onClick={(e) => {
          // Plain click reads here (save + open in Read Later, Back
          // returns to this edition). A modified click opens the
          // reader route in a background tab, which saves and opens
          // the article there; this page is left untouched.
          if (!isPlainLeftClick(e)) return
          e.preventDefault()
          if (busy) return
          void act('read', async () => {
            const now = new Date().toISOString()
            if (
              await openInReadLater(story, navigate, location.pathname)
            ) {
              onChange({ readLaterAt: now, handled: true })
            }
          })
        }}
      >
        <ActionIcon paths={ICONS.read} />
      </a>
      <button
        disabled={!!busy}
        aria-label={
          story.readLaterAt ? 'In Read Later — undo' : 'Read later'
        }
        aria-pressed={!!story.readLaterAt}
        className={story.readLaterAt ? 'active' : ''}
        title={
          story.readLaterAt
            ? 'In Read Later — undo (r)'
            : 'Read later (r)'
        }
        onClick={() =>
          act('rl', async () => {
            if (story.readLaterAt) {
              await api.undoReadLater(story._id)
              onChange({
                readLaterAt: undefined,
                handled: !!(story.readAt || story.dismissedAt),
              })
            } else {
              await api.readLater(story._id)
              onChange({
                readLaterAt: new Date().toISOString(),
                handled: true,
              })
            }
          })
        }
      >
        <ActionIcon paths={ICONS.bookmark} />
      </button>
      <a
        href={storyMailto(story)}
        aria-label="Email"
        aria-pressed={!!story.emailedAt}
        className={story.emailedAt ? 'active' : ''}
        title={story.emailedAt ? 'Email opened — email again (e)' : 'Email (e)'}
        onClick={() => {
          // mailto opens the user's mail app; record only that it
          // was opened — edition cannot know if it was sent.
          api.markEmailOpened(story._id).catch(() => {})
          onChange({ emailedAt: new Date().toISOString() })
        }}
      >
        <ActionIcon paths={ICONS.mail} />
      </a>
      <SendToLooseEndsButton
        payload={{
          kind: 'article',
          title: story.title,
          url: story.url,
          outlet: story.outlet,
          source: 'edition',
        }}
        title="Send to Loose Ends (l)"
        icon={<ActionIcon paths={ICONS.inbox} />}
        triggerId={story._id}
        onSent={() => api.markLooseEnds(story._id).catch(() => {})}
      />
      <button
        disabled={!!busy}
        aria-label={story.dismissedAt ? 'Mark unread' : 'Mark read'}
        aria-pressed={!!story.dismissedAt}
        className={story.dismissedAt ? 'active' : ''}
        title={story.dismissedAt ? 'Mark unread (x)' : 'Mark read (x) — neutral, no penalty'}
        onClick={() =>
          act('x', async () => {
            const undo = !!story.dismissedAt
            await api.dismiss(story._id, undo)
            onChange({
              dismissedAt: undo ? undefined : new Date().toISOString(),
              lookedAt: !undo || !!story.readAt,
              handled: !undo || !!(story.readAt || story.readLaterAt),
            })
          })
        }
      >
        <ActionIcon paths={ICONS.dismiss} />
      </button>
      <span className="edition-actions-sep" aria-hidden="true" />
      <span className="edition-feedback">
        <button
          aria-label="More like this"
          title="More like this (+)"
          aria-pressed={story.feedback === 1}
          className={story.feedback === 1 ? 'active' : ''}
          disabled={!!busy}
          onClick={() =>
            act('up', async () => {
              const value = story.feedback === 1 ? 0 : 1
              await api.setFeedback(story._id, value as 1 | 0)
              onChange({
                feedback: value || undefined,
                ...(value ? {} : { feedbackComment: undefined }),
              })
              onThumb?.(value)
            })
          }
        >
          <ThumbIcon />
        </button>
        <button
          aria-label="Less like this"
          title="Less like this (-)"
          aria-pressed={story.feedback === -1}
          className={story.feedback === -1 ? 'active' : ''}
          disabled={!!busy}
          onClick={() =>
            act('down', async () => {
              const value = story.feedback === -1 ? 0 : -1
              await api.setFeedback(story._id, value as -1 | 0)
              onChange({
                feedback: value || undefined,
                ...(value ? {} : { feedbackComment: undefined }),
              })
              onThumb?.(value)
            })
          }
        >
          <ThumbIcon down />
        </button>
      </span>
      {story.topic ? (
        <button
          disabled={!!busy || !!story.followedTopic}
          aria-label={
            story.followedTopic
              ? `Following ${story.followedTopic}`
              : `Follow topic: ${story.topic}`
          }
          aria-pressed={!!story.followedTopic}
          className={story.followedTopic ? 'active' : ''}
          title={
            story.followedTopic
              ? `Following ${story.followedTopic}`
              : `Follow topic for about a week: ${story.topic}`
          }
          onClick={() =>
            act('follow', async () => {
              await api.followTopic(story.topic as string)
              onChange({ followedTopic: story.topic })
            })
          }
        >
          <ActionIcon paths={ICONS.pin} />
        </button>
      ) : null}
      {hasWhy ? (
        <button
          aria-label="Why this rank"
          aria-expanded={!!whyOpen}
          className={whyOpen ? 'active' : ''}
          title="Why this rank"
          onClick={(e) => {
            e.stopPropagation()
            onWhy?.()
          }}
        >
          <ActionIcon paths={ICONS.why} />
        </button>
      ) : null}
    </div>
  )
}

// Other outlets covering the same story: the named line in the
// cell, and the panel behind it — each outlet's own headline
// and dek, linked to the original. Disagreement (how framing
// differs) leads the panel when the grouping found one.
function CoveragePanel({ story }: { story: EditionStory }) {
  const others = story.alsoCovered ?? []
  if (!others.length) return null
  return (
    <div className="edition-coverage">
      {story.disagreement ? (
        <p className="edition-disagreement">{story.disagreement}</p>
      ) : null}
      <ul>
        <li>
          <span className="edition-coverage-outlet">
            {story.outlet ? (
              <Publication name={story.outlet} />
            ) : (
              'This outlet'
            )}
          </span>
          <a href={story.url} target="_blank" rel="noreferrer">
            {story.title}
          </a>
          {story.dek ? (
            <span className="edition-coverage-dek">{story.dek}</span>
          ) : null}
        </li>
        {others.map((c) => (
          <li key={c.url}>
            <span className="edition-coverage-outlet">
              {c.outlet ? (
                <Publication name={c.outlet} />
              ) : (
                'Another outlet'
              )}
            </span>
            <a href={c.url} target="_blank" rel="noreferrer">
              {c.title}
            </a>
            {c.dek ? (
              <span className="edition-coverage-dek">{c.dek}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}

function StoryBlock({
  story,
  level,
  selected,
  onSelect,
  onChange,
  showSection,
}: {
  story: EditionStory
  level: 'lead' | 'secondary' | 'section'
  selected: boolean
  onSelect: () => void
  onChange: (patch: Partial<EditionStory>) => void
  // Only where the heading does not already name the section
  // (Still to read, Sunday long read). Section grids label
  // themselves; repeating it per cell is noise (John).
  showSection?: boolean
}) {
  const [why, setWhy] = useState(false)
  const [coverage, setCoverage] = useState(false)
  const [commentOpen, setCommentOpen] = useState(false)
  // Keyboard o on the selected story toggles its coverage panel
  // (same window-event path as send-to-loose-ends).
  useEffect(() => {
    const onToggle = (e: Event) => {
      if ((e as CustomEvent).detail === story._id) {
        setCoverage((c) => !c)
      }
    }
    window.addEventListener('edition-coverage', onToggle)
    // Keyboard + / - opens the why-comment on that story.
    const onThumbKey = (e: Event) => {
      if ((e as CustomEvent).detail === story._id) setCommentOpen(true)
    }
    window.addEventListener('edition-feedback-comment', onThumbKey)
    return () => {
      window.removeEventListener('edition-coverage', onToggle)
      window.removeEventListener('edition-feedback-comment', onThumbKey)
    }
  }, [story._id])
  const Head = level === 'lead' ? 'h2' : 'h3'
  // Why this rank, complete and quiet: importance, vitriol,
  // affinity/thumbs effect, every blend part, rationale.
  const whyData = story.why
  const whyLines: string[] = []
  if (whyData) {
    if (
      story.section === 'Arts and Culture' ||
      story.section === 'Essays'
    ) {
      if (whyData.interestingness != null) {
        whyLines.push(`interestingness ${whyData.interestingness}/100`)
      }
    } else if (whyData.longTermImportance != null) {
      whyLines.push(`long-term importance ${whyData.longTermImportance}/100`)
    }
    if (whyData.vitriol != null) whyLines.push(`vitriol ${whyData.vitriol}/100`)
    if (whyData.weirdness != null && whyData.weirdness >= 50) {
      whyLines.push(`weirdness ${whyData.weirdness}/100`)
    }
    if (whyData.affinity != null && Math.abs(whyData.affinity) >= 0.05) {
      whyLines.push(
        `your thumbs ${whyData.affinity > 0 ? '+' : ''}${whyData.affinity.toFixed(2)}`
      )
    }
    if (whyData.novelty != null) whyLines.push(`novelty ${whyData.novelty}/100`)
    if (whyData.rationale) whyLines.push(whyData.rationale)
    const parts = Object.entries(whyData.breakdown)
      .filter(([, v]) => Math.abs(v) >= 0.01)
      .map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v.toFixed(2)}`)
    if (parts.length) whyLines.push(parts.join(', '))
    if (whyData.score != null) whyLines.push(`score ${whyData.score.toFixed(2)}`)
  } else if (story.reasons?.length) {
    whyLines.push(...story.reasons)
  }
  return (
    <article
      className={
        'edition-story' +
        (level === 'lead' ? ' edition-lead' : '') +
        (selected ? ' selected' : '') +
        (story.dismissedAt ? ' dismissed' : story.readAt ? ' read' : '')
      }
      onClick={(e) => {
        // Row selection is plain-click only: a Cmd/Ctrl/middle-
        // click on the title (or any link/control in the story)
        // opens a background tab and must not move the selection
        // or otherwise touch this page.
        if (!isPlainLeftClick(e)) return
        if ((e.target as Element).closest('a, button, input, textarea, select, label')) return
        onSelect()
      }}
      data-story-id={story._id}
    >
      {(() => {
        const kicker = [
          showSection ? story.section : null,
          story.correction ? 'Corrected' : null,
          story.isUpdate && !story.correction ? 'Update' : null,
          story.followedTopic
            ? `Following ${story.followedTopic}`
            : null,
          story.mustRead &&
          story.ageLabel &&
          story.ageLabel !== 'today'
            ? story.ageLabel
            : null,
        ].filter(Boolean)
        return kicker.length ? (
          <div className="edition-kicker">{kicker.join(' · ')}</div>
        ) : null
      })()}
      <Head>
        <a
          className="edition-title-button"
          href={story.url}
          title={
            story.originalTitle
              ? `Original: ${story.originalTitle}`
              : undefined
          }
        >
          {story.title}
        </a>
      </Head>
      {story.dek ? <p className="edition-dek">{story.dek}</p> : null}
      {story.author || story.outlet || story.summaryOnly || story.language ? (
        <div className="edition-byline"><Byline story={story} /></div>
      ) : null}
      {alsoCoveredLabel(story) ? (
        <button
          type="button"
          className="edition-also-covered"
          aria-expanded={coverage}
          title="Other outlets covering this story (o)"
          onClick={(e) => {
            e.stopPropagation()
            onSelect()
            setCoverage(!coverage)
          }}
        >
          <ActionIcon paths={ICONS.outlets} />
          <span>{alsoCoveredLabel(story)}</span>
        </button>
      ) : story.disagreement ? (
        <p className="edition-disagreement">{story.disagreement}</p>
      ) : null}
      {coverage ? <CoveragePanel story={story} /> : null}
      <StoryActions
        story={story}
        onChange={onChange}
        hasWhy={whyLines.length > 0}
        whyOpen={why}
        onWhy={() => setWhy(!why)}
        onThumb={(value) => setCommentOpen(value !== 0)}
      />
      {commentOpen && story.feedback ? (
        <FeedbackComment
          story={story}
          onChange={onChange}
          onDone={() => setCommentOpen(false)}
        />
      ) : story.feedbackComment ? (
        <div className="edition-feedback-note">
          {story.feedback === 1 ? 'More like this: ' : 'Less like this: '}
          {story.feedbackComment}
        </div>
      ) : null}
      {why && whyLines.length ? (
        <div className="edition-why">{whyLines.join(' · ')}</div>
      ) : null}
    </article>
  )
}

export default function Edition({
  setPageTitle,
}: {
  setPageTitle?: (t: string) => void
}) {
  const { date } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  // Payload is tagged with the route it was fetched for, so a
  // previous edition is never painted after date navigation:
  // until the fetch for the current route lands, payload is null
  // and the page shows Loading… (#639).
  const requestKey = date ?? 'today'
  const [loaded, setLoaded] = useState<{
    key: string
    payload: EditionPayload
  } | null>(null)
  const payload = loaded?.key === requestKey ? loaded.payload : null
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [help, setHelp] = useState(false)
  const [commentFor, setCommentFor] = useState<string | null>(null)
  // Dismissed (marked-read) stories are hidden by default
  // (John, 2026-12-23, reversing 2026-12-22); the section-row
  // toggle / d key shows them, e.g. to undo. New storage key:
  // the old one was written as '1' on every visit under the
  // shown-by-default rule, so honouring it would keep dismissed
  // stories visible. The choice persists across visits.
  const [showDismissed, setShowDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('edition-show-read-v2') === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(
        'edition-show-read-v2',
        showDismissed ? '1' : '0'
      )
    } catch {}
  }, [showDismissed])
  const storiesRef = useRef<EditionStory[]>([])
  useEditionFavicon()

  useEffect(() => {
    setPageTitle?.('edition')
    setSelectedId(null)
    let cancelled = false
    ;(date ? api.getEdition(date) : api.getToday())
      .then((p) => {
        if (!cancelled) setLoaded({ key: requestKey, payload: p })
      })
      .catch(() => {
        if (!cancelled)
          setLoaded({ key: requestKey, payload: { edition: null } })
      })
    // Ignore responses that land after a later navigation.
    return () => {
      cancelled = true
    }
  }, [date, requestKey, setPageTitle])

  // No front-page jumble (John, 2026-12-21): the lead,
  // secondaries and briefs fold back into their own sections.
  // Each section is a 3-column grid of up to twelve (3x4, cap not quota; Weird six, 3x2);
  // overflow joins also-in-feeds so nothing is lost or
  // duplicated. Order within a section is ranking score.
  const { displaySections, overflow } = useMemo(() => {
    const front = [
      ...(payload?.frontLead ? [payload.frontLead] : []),
      ...(payload?.frontSecondary ?? []),
      ...(payload?.frontBriefs ?? []),
    ]
    const seen = new Set<string>()
    const overflow: EditionStory[] = []
    const displaySections = (payload?.sections ?? []).map((section) => {
      const merged = [
        ...(section.lead ? [section.lead] : []),
        ...section.stories,
        ...front.filter((s) => s.section === section.section),
      ].filter((s) => {
        if (seen.has(s._id)) return false
        seen.add(s._id)
        // Hidden dismissed stories do not consume a grid slot;
        // overflow backfills. Showing them re-inserts in place.
        if (!showDismissed && s.dismissedAt) return false
        return true
      })
      // Equal scores order by id, the server's tiebreaker, so the
      // order is deterministic and never reshuffles (#639).
      merged.sort(
        (a, b) =>
          (b.why?.score ?? b.score ?? 0) - (a.why?.score ?? a.score ?? 0) ||
          (a._id < b._id ? -1 : a._id > b._id ? 1 : 0)
      )
      const cap = section.section === 'Weird' ? 6 : 12
      overflow.push(...merged.slice(cap))
      return { section: section.section, stories: merged.slice(0, cap) }
    })
    // Front stories whose section is absent today still show:
    // they join also-in-feeds rather than vanishing.
    for (const s of front) {
      if (!seen.has(s._id)) {
        seen.add(s._id)
        if (!showDismissed && s.dismissedAt) continue
        overflow.push(s)
      }
    }
    return { displaySections, overflow }
  }, [payload, showDismissed])
  const alsoStories = useMemo(() => {
    const seen = new Set<string>()
    return [...overflow, ...(payload?.alsoInFeeds ?? [])].filter((s) => {
      if (seen.has(s._id)) return false
      seen.add(s._id)
      if (!showDismissed && s.dismissedAt) return false
      return true
    })
  }, [overflow, payload, showDismissed])

  const dismissedCount = useMemo(() => {
    if (!payload) return 0
    const ids = new Set<string>()
    const add = (s: EditionStory | null | undefined) => {
      if (s?.dismissedAt) ids.add(s._id)
    }
    add(payload.sundayLongRead)
    payload.stillToRead?.forEach(add)
    add(payload.frontLead)
    payload.frontSecondary?.forEach(add)
    payload.frontBriefs?.forEach(add)
    payload.sections?.forEach((section) => {
      add(section.lead)
      section.stories.forEach(add)
    })
    payload.alsoInFeeds?.forEach(add)
    return ids.size
  }, [payload])

  // Sections emptied by hiding dismissed leave nav and page.
  const visibleSections = useMemo(
    () => displaySections.filter((section) => section.stories.length),
    [displaySections]
  )

  const allStories = useMemo(() => {
    if (!payload?.edition) return []
    const list: EditionStory[] = []
    if (
      payload.sundayLongRead &&
      (showDismissed || !payload.sundayLongRead.dismissedAt)
    )
      list.push(payload.sundayLongRead)
    list.push(
      ...(payload.stillToRead ?? []).filter(
        (s) => !s.handled || (showDismissed && s.dismissedAt)
      )
    )
    for (const section of visibleSections) list.push(...section.stories)
    // Also-in-feeds is always checkable, keyboard included.
    list.push(...alsoStories)
    return list
  }, [payload, visibleSections, alsoStories, showDismissed])
  storiesRef.current = allStories

  // Hiding the selected story (dismiss, or toggling dismissed
  // off) moves selection to the next visible story, never to a
  // story that is no longer on the page.
  const prevStoriesRef = useRef<EditionStory[]>([])
  useEffect(() => {
    const prev = prevStoriesRef.current
    prevStoriesRef.current = allStories
    if (!selectedId || !allStories.length) return
    if (allStories.some((s) => s._id === selectedId)) return
    const oldIndex = prev.findIndex((s) => s._id === selectedId)
    const next =
      allStories[Math.min(Math.max(oldIndex, 0), allStories.length - 1)]
    if (next) setSelectedId(next._id)
  }, [allStories, selectedId])

  // First story selected on open, like every list surface.
  useEffect(() => {
    if (!selectedId && allStories.length) {
      setSelectedId(allStories[0]._id)
    }
  }, [allStories, selectedId])

  // Back from the Read Later reader: restore the selection and
  // scroll position saved by openInReadLater, once, after the
  // edition has rendered. A fresh visit has nothing saved and
  // starts at the top as usual.
  const restoredRef = useRef(false)
  useEffect(() => {
    if (restoredRef.current || !payload?.edition) return
    const ret = takeEditionReturn(location.pathname)
    if (!ret) return
    restoredRef.current = true
    if (
      ret.selectedId &&
      allStories.some((story) => story._id === ret.selectedId)
    ) {
      setSelectedId(ret.selectedId)
    }
    const restore = () => {
      if (ret.scrollY != null) {
        window.scrollTo(0, ret.scrollY)
      } else if (ret.selectedId) {
        document
          .querySelector(`[data-story-id="${ret.selectedId}"]`)
          ?.scrollIntoView({ block: 'center' })
      }
    }
    // Two frames: selection highlight first, then exact scroll.
    requestAnimationFrame(() => requestAnimationFrame(restore))
  }, [payload, allStories, location.pathname])

  // A section hash (Cmd/Ctrl/middle-click on a section name opened
  // this tab at #section-…): scroll there once the edition has
  // rendered; the browser's own hash jump fires before the fetch
  // lands, when the section does not exist yet.
  const hashScrolledRef = useRef(false)
  useEffect(() => {
    if (hashScrolledRef.current || !payload?.edition) return
    const hash = window.location.hash.slice(1)
    if (!hash.startsWith('section-')) return
    hashScrolledRef.current = true
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        document.getElementById(hash)?.scrollIntoView({ block: 'start' })
      )
    )
  }, [payload])

  const patchStory = useCallback(
    (id: string, patch: Partial<EditionStory>) => {
      setLoaded((cur) => {
        if (!cur) return cur
        const p = cur.payload
        const map = (s: EditionStory | null | undefined) =>
          s && s._id === id ? { ...s, ...patch } : s
        return {
          key: cur.key,
          payload: {
            ...p,
            sundayLongRead: map(p.sundayLongRead) as EditionStory | null,
            stillToRead: p.stillToRead?.map((s) => map(s) as EditionStory),
            frontLead: map(p.frontLead),
            frontSecondary: p.frontSecondary?.map(
              (s) => map(s) as EditionStory
            ),
            frontBriefs: p.frontBriefs?.map((s) => map(s) as EditionStory),
            sections: p.sections?.map((section) => ({
              ...section,
              lead: map(section.lead) as EditionStory | null,
              stories: section.stories.map((s) => map(s) as EditionStory),
            })),
            alsoInFeeds: p.alsoInFeeds?.map((s) => map(s) as EditionStory),
          },
        }
      })
    },
    []
  )

  // Section nav buttons and plain digit keys share this: select
  // the section's first story and scroll the section to the top.
  const jumpToSection = useCallback(
    (index: number) => {
      const section = visibleSections[index]
      const first = section?.stories[0]
      if (!section || !first) return
      setSelectedId(first._id)
      document
        .querySelector(`[data-section="${section.section}"]`)
        ?.scrollIntoView({ block: 'start' })
    },
    [visibleSections]
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      const typing =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable
      // Ctrl-A accepts an open dialog (here: closes help),
      // even with focus in a field inside it. Cmd-A is not
      // intercepted; it stays native select-all. No other modifier
      // chords are bound — browser-reserved chords stay the
      // browser's (Cmd/Ctrl+L/T/W/N/R, Ctrl+P, Cmd+D, Cmd+1..9,
      // Cmd/Ctrl+S); section jump is the plain digit.
      if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'a') {
        if (help) {
          e.preventDefault()
          setHelp(false)
        }
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (typing && e.key !== 'Escape') return
      const stories = storiesRef.current
      const idx = stories.findIndex((s) => s._id === selectedId)
      const current = idx >= 0 ? stories[idx] : null
      const move = (next: number) => {
        const story = stories[Math.max(0, Math.min(stories.length - 1, next))]
        if (story) {
          setSelectedId(story._id)
          document
            .querySelector(`[data-story-id="${story._id}"]`)
            ?.scrollIntoView({ block: 'nearest' })
        }
      }
      if (e.key === 'Escape') {
        // Back out one level: help first, then selection.
        if (help) setHelp(false)
        else setSelectedId(null)
      } else if (e.key === 'j' || e.key === 'ArrowDown') move(idx + 1)
      else if (e.key === 'k' || e.key === 'ArrowUp') move(idx - 1)
      else if (e.key === '?') setHelp((h) => !h)
      else if (e.key === 'd') setShowDismissed((v) => !v)
      else if (e.key === 'Enter' && current && !e.repeat) {
        // Read: save to Read Later and open it there. Back
        // returns here, scroll and selection restored.
        const now = new Date().toISOString()
        openInReadLater(
          current,
          navigate,
          location.pathname,
          current._id
        ).then((opened) => {
          if (opened) {
            patchStory(current._id, {
              readLaterAt: now,
              handled: true,
            })
          }
        })
      } else if (e.key === 'e' && current) {
        window.location.href = storyMailto(current)
        api.markEmailOpened(current._id).catch(() => {})
        patchStory(current._id, {
          emailedAt: new Date().toISOString(),
        })
      } else if (e.key === 'l' && current && !e.repeat) {
        window.dispatchEvent(
          new CustomEvent('send-to-loose-ends', { detail: current._id })
        )
      } else if (e.key === 'o' && current && current.alsoCovered?.length) {
        window.dispatchEvent(
          new CustomEvent('edition-coverage', { detail: current._id })
        )
      } else if (e.key === 'r' && current) {
        if (current.readLaterAt) {
          api
            .undoReadLater(current._id)
            .then(() =>
              patchStory(current._id, {
                readLaterAt: undefined,
                handled: !!(current.readAt || current.dismissedAt),
              })
            )
            .catch(() => {})
        } else {
          api
            .readLater(current._id)
            .then(() =>
              patchStory(current._id, {
                readLaterAt: new Date().toISOString(),
                handled: true,
              })
            )
            .catch(() => {})
        }
      } else if (e.key === 'x' && current) {
        const undo = !!current.dismissedAt
        api
          .dismiss(current._id, undo)
          .then(() =>
            patchStory(current._id, {
              dismissedAt: undo ? undefined : new Date().toISOString(),
              lookedAt: !undo || !!current.readAt,
              handled: !undo || !!(current.readAt || current.readLaterAt),
            })
          )
          .catch(() => {})
      } else if (
        ((e.key === '+' || e.key === '=') || e.key === '-') &&
        current
      ) {
        const sign = e.key === '-' ? -1 : 1
        const value = current.feedback === sign ? 0 : sign
        api
          .setFeedback(current._id, value as 1 | -1 | 0)
          .then(() => {
            patchStory(current._id, {
              feedback: value || undefined,
              ...(value ? {} : { feedbackComment: undefined }),
            })
            if (value) {
              window.dispatchEvent(
                new CustomEvent('edition-feedback-comment', {
                  detail: current._id,
                })
              )
            }
          })
          .catch(() => {})
      } else if (/^[1-8]$/.test(e.key)) {
        jumpToSection(Number(e.key) - 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedId, navigate, location.pathname, patchStory, payload, help, jumpToSection])

  if (!payload)
    return (
      <div className="edition-page">
        <p className="edition-loading">Loading…</p>
      </div>
    )

  if (!payload.edition) {
    return (
      <div className="edition-page">
        <EditionHeader
          details={
            payload.feedCount != null
              ? plural(payload.feedCount, 'feed', 'feeds')
              : undefined
          }
          links={[
            { to: '/edition/archive', label: 'Archive' },
            { to: '/edition/feeds', label: 'Feeds' },
          ]}
        />
        <p>
          {payload.isPublishDay === false ? (
            <>
              No edition today
              {payload.holidayName
                ? ` — ${payload.holidayName}`
                : ''}
              .
              {payload.nextEditionDate
                ? ` Next edition ${dateKeyLabel(payload.nextEditionDate)}.`
                : ''}
            </>
          ) : (
            'No edition yet today.'
          )}
          {payload.feedCount === 0
            ? ' Add feeds or import OPML to get started.'
            : ''}
        </p>
        {payload.latestDate ? (
          <p>
            <Link to={`/edition/${payload.latestDate}`}>
              Read the {payload.latestDate} edition
            </Link>
          </p>
        ) : null}
        {payload.sundayLongRead &&
        (showDismissed || !payload.sundayLongRead.dismissedAt) ? (
          <section className="edition-still">
            <h2>Sunday long read</h2>
            <StoryBlock
              showSection
              story={payload.sundayLongRead}
              level="section"
              selected={false}
              onSelect={() => {}}
              onChange={() => {}}
            />
          </section>
        ) : null}
      </div>
    )
  }

  const { edition } = payload
  const dateLabel = new Date(edition.date + 'T12:00:00').toLocaleDateString(
    undefined,
    { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }
  )
  const stillToRead = (payload.stillToRead ?? []).filter(
    (s) => !s.handled || (showDismissed && s.dismissedAt)
  )
  const stillRemaining = stillToRead.filter((s) => !s.handled).length
  const ephemeral = allStories.filter(
    (s) =>
      !stillToRead.some((m) => m._id === s._id) &&
      s._id !== payload.sundayLongRead?._id &&
      !alsoStories.some((m) => m._id === s._id)
  )
  const lookedAt = ephemeral.filter((s) => s.lookedAt).length

  return (
    <div
      className="edition-page"
    >
      <EditionHeader
        date={dateLabel}
        details={`${payload.weather?.label ?? edition.weather?.label ? `· ${payload.weather?.label ?? edition.weather?.label} ` : ''}· ${plural(edition.storyCount, 'story', 'stories')} · ${plural(edition.feedCount, 'feed', 'feeds')}${stillRemaining ? ` · ${stillRemaining} still to read` : ''}${payload.showingLatest ? ` · no edition today${payload.holidayName ? ` (${payload.holidayName})` : ''}${payload.nextEditionDate ? ` · next edition ${dateKeyLabel(payload.nextEditionDate, { weekday: 'short', month: 'short', day: 'numeric' })}` : ''}` : ''}${edition.failures.length ? ` · ${plural(edition.failures.length, 'feed', 'feeds')} unreachable` : ''}${edition.grouping === 'basic' ? ' · grouping was basic' : ''}`}
        links={[
          { to: '/edition/archive', label: 'Archive' },
          { to: '/edition/feeds', label: 'Feeds' },
        ]}
      />
      <nav className="edition-sections" aria-label="Sections">
        {visibleSections.map((section, i) => (
          <a
            key={section.section}
            href={`#${editionSectionSlug(section.section)}`}
            title={`${section.section} (${i + 1})`}
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return
              e.preventDefault()
              jumpToSection(i)
            }}
          >
            {section.section}
          </a>
        ))}
        <button
          type="button"
          className="edition-read-toggle"
          aria-pressed={showDismissed}
          title={
            showDismissed
              ? 'Hide read stories (d)'
              : 'Show read stories (d)'
          }
          onClick={() => setShowDismissed((v) => !v)}
        >
          {showDismissed
            ? 'Hide read'
            : `Show read${dismissedCount ? ` (${dismissedCount})` : ''}`}
        </button>
      </nav>

      {help ? (
        <div
          className="edition-help-backdrop"
          onClick={() => setHelp(false)}
        >
          <div
            className="edition-help"
            role="dialog"
            aria-label="Keyboard shortcuts"
            onClick={(e) => e.stopPropagation()}
          >
            <h2>Keyboard shortcuts</h2>
            {allShortcutSections().map((section) => (
              <div key={section.title}>
                <h3>{section.title}</h3>
                <table>
                  <tbody>
                    {section.shortcuts.map((s) => (
                      <tr key={s.key + s.action}>
                        <td>{s.action}</td>
                        <td className="key">{s.key}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            <p>
              Feedback shapes the next edition, never
              today&apos;s. Read saves the story to Read Later and
              opens it there; Back returns to this edition where
              you left it.
            </p>
          </div>
        </div>
      ) : null}

      {payload.thinDay || edition.thinDay ? (
        <p className="edition-thin">
          A thin day — {plural(ephemeral.length, 'story', 'stories')}{' '}
          made the paper. Everything else is in Also in today&apos;s
          feeds below.
        </p>
      ) : null}
      {payload.sundayLongRead &&
      (showDismissed || !payload.sundayLongRead.dismissedAt) ? (
        <section className="edition-still">
          <h2>Sunday long read</h2>
          <div className="edition-cols">
            <StoryBlock
              story={payload.sundayLongRead}
              level="section"
              selected={selectedId === payload.sundayLongRead._id}
              onSelect={() => setSelectedId(payload.sundayLongRead!._id)}
              onChange={(patch) =>
                patchStory(payload.sundayLongRead!._id, patch)
              }
            />
          </div>
        </section>
      ) : null}
      {stillToRead.length ? (
        <section className="edition-still">
          <h2>Still to read</h2>
          <div className="edition-cols">
            {stillToRead.map((s) => (
              <StoryBlock
                showSection
                key={s._id}
                story={s}
                level="section"
                selected={selectedId === s._id}
                onSelect={() => setSelectedId(s._id)}
                onChange={(patch) => patchStory(s._id, patch)}
              />
            ))}
          </div>
        </section>
      ) : null}

      {visibleSections.map((section) => (
        <section
          className="edition-section"
          key={section.section}
          id={editionSectionSlug(section.section)}
          data-section={section.section}
        >
          <h2>{section.section}</h2>
          <div className="edition-grid">
            {section.stories.map((s) => (
              <StoryBlock
                key={s._id}
                story={s}
                level="section"
                selected={selectedId === s._id}
                onSelect={() => setSelectedId(s._id)}
                onChange={(patch) => patchStory(s._id, patch)}
              />
            ))}
          </div>
        </section>
      ))}

      {alsoStories.length ? (
        <section className="edition-section">
          <details className="edition-also-details">
            <summary>
              Also in today&apos;s feeds (
              {alsoStories.length})
            </summary>
          <ul className="edition-also">
            {alsoStories.map((s) => (
              <li
                key={s._id}
                className={s.dismissedAt ? 'dismissed' : undefined}
              >
                <a className="edition-title-button" href={s.url}>
                  {s.title}
                </a>{' '}
                <span className="edition-byline">
                  {s.outlet ? (
                    <Publication name={s.outlet} />
                  ) : (
                    s.section
                  )}
                </span>{' '}
                <span className="edition-feedback">
                  <button
                    aria-label="More like this"
                    aria-pressed={s.feedback === 1}
                    className={s.feedback === 1 ? 'active' : ''}
                    onClick={() => {
                      const value = s.feedback === 1 ? 0 : 1
                      api.setFeedback(s._id, value as 1 | 0).then(() => {
                        patchStory(s._id, {
                          feedback: value || undefined,
                          ...(value
                            ? {}
                            : { feedbackComment: undefined }),
                        })
                        setCommentFor(value ? s._id : null)
                      }).catch(() => {})
                    }}
                  >
                    <ThumbIcon />
                  </button>
                  <button
                    aria-label="Less like this"
                    aria-pressed={s.feedback === -1}
                    className={s.feedback === -1 ? 'active' : ''}
                    onClick={() => {
                      const value = s.feedback === -1 ? 0 : -1
                      api.setFeedback(s._id, value as -1 | 0).then(() => {
                        patchStory(s._id, {
                          feedback: value || undefined,
                          ...(value
                            ? {}
                            : { feedbackComment: undefined }),
                        })
                        setCommentFor(value ? s._id : null)
                      }).catch(() => {})
                    }}
                  >
                    <ThumbIcon down />
                  </button>
                </span>
                {commentFor === s._id && s.feedback ? (
                  <FeedbackComment
                    story={s}
                    onChange={(patch) => patchStory(s._id, patch)}
                    onDone={() => setCommentFor(null)}
                  />
                ) : s.feedbackComment ? (
                  <span className="edition-feedback-note">
                    {' '}
                    {s.feedback === 1 ? 'More: ' : 'Less: '}
                    {s.feedbackComment}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          </details>
        </section>
      ) : null}

      <p className="edition-progress">
        {lookedAt >= ephemeral.length && ephemeral.length
          ? "That's today's edition."
          : `Looked at ${lookedAt} of ${ephemeral.length}.`}
        {stillRemaining
          ? ` ${stillRemaining} still to read.`
          : ''}
      </p>
    </div>
  )
}

export function EditionArchive() {
  useEditionFavicon()
  const [editions, setEditions] = useState<
    Array<{ date: string; number: number; storyCount: number; weather?: { label: string } | null }>
  >([])
  useEffect(() => {
    api.getArchive().then((r) => setEditions(r.editions)).catch(() => {})
  }, [])
  return (
    <div className="edition-page">
      <EditionHeader
        details={plural(editions.length, 'edition', 'editions')}
        links={[
          { to: '/edition', label: 'Today' },
          { to: '/edition/feeds', label: 'Feeds' },
        ]}
      />
      <h2 className="edition-page-title">Archive</h2>
      <ul className="edition-also">
        {editions.map((e) => (
          <li key={e.date}>
            <Link to={`/edition/${e.date}`}>
              No. {e.number} — {e.date}
            </Link>{' '}
            <span className="edition-byline">
              {plural(e.storyCount, 'story', 'stories')}
              {e.weather?.label ? ` · ${e.weather.label}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Retired edition reader route (/edition/story/:id). Reading now
 * happens in Read Later: save the story there and open it,
 * replacing this route in history so Back goes straight to
 * wherever the link was followed from (the edition, with the
 * story selected), never to this redirect or the queue list.
 */
export function EditionReader() {
  useEditionFavicon()
  const navigate = useNavigate()
  const { id } = useParams()
  useEffect(() => {
    if (!id) {
      navigate('/edition', { replace: true })
      return
    }
    let cancelled = false
    const replaceNavigate = ((
      to: string,
      opts?: { state?: unknown }
    ) =>
      navigate(to, {
        replace: true,
        state: opts?.state,
      })) as typeof navigate
    openInReadLater({ _id: id }, replaceNavigate, '/edition', id).then(
      (opened) => {
        if (!cancelled && !opened) {
          navigate('/edition', { replace: true })
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [id, navigate])
  return (
    <div className="edition-page">
      <p className="edition-loading">Opening in Read Later…</p>
    </div>
  )
}

export function EditionFeeds() {
  useEditionFavicon()
  const [feeds, setFeeds] = useState<api.EditionFeed[]>([])
  const [settings, setSettings] =
    useState<api.EditionSettings | null>(null)
  const [xmlUrl, setXmlUrl] = useState('')
  const [mustRead, setMustRead] = useState(false)
  const [translate, setTranslate] = useState(false)
  const [language, setLanguage] = useState('')
  const [opml, setOpml] = useState('')
  const [sortKey, setSortKey] = useState('title')
  const [sortDir, setSortDir] = useState(1)
  const [trimOnly, setTrimOnly] = useState(false)
  const trimCount = feeds.filter((f) => f.stats?.trimCandidate).length
  const shownFeeds = useMemo(() => {
    const value = (f: api.EditionFeed): number | string => {
      if (sortKey === 'title') return f.title.toLowerCase()
      if (sortKey === 'lastPlaced') return f.stats?.lastPlacedDate ?? ''
      if (sortKey === 'lastSaved') return f.stats?.lastSavedDate ?? ''
      const v = (f.stats as Record<string, unknown> | undefined)?.[sortKey]
      return typeof v === 'number' ? v : -1
    }
    return feeds
      .filter((f) => !trimOnly || f.stats?.trimCandidate)
      .slice()
      .sort((a, b) => {
        const va = value(a)
        const vb = value(b)
        const cmp =
          typeof va === 'string'
            ? va.localeCompare(String(vb))
            : va - Number(vb)
        return cmp * sortDir || a.title.localeCompare(b.title)
      })
  }, [feeds, sortKey, sortDir, trimOnly])
  const sortBy = (key: string) => {
    if (key === sortKey) setSortDir(-sortDir)
    else {
      setSortKey(key)
      setSortDir(key === 'title' ? 1 : -1)
    }
  }
  const SortTh = ({ label, k, title }: { label: string; k: string; title?: string }) => (
    <th title={title}>
      <button
        type="button"
        className="edition-sort"
        aria-label={`Sort by ${label}`}
        onClick={() => sortBy(k)}
      >
        {label}
        {sortKey === k ? (sortDir === 1 ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  )
  const pct = (v: number | null | undefined) =>
    v == null ? '—' : `${Math.round(v * 100)}%`

  const reload = useCallback(() => {
    api.listFeeds().then((r) => setFeeds(r.feeds)).catch(() => {})
    api.getSettings().then(setSettings).catch(() => {})
  }, [])
  useEffect(reload, [reload])

  return (
    <div className="edition-settings">
      <EditionHeader
        details={plural(feeds.length, 'feed', 'feeds')}
        links={[
          { to: '/edition', label: 'Today' },
          { to: '/edition/archive', label: 'Archive' },
        ]}
      />
      <h2>Feeds</h2>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={trimOnly}
          onChange={(e) => setTrimOnly(e.target.checked)}
        />{' '}
        Trim candidates only ({trimCount}) — never placed, not placed
        lately, or placed but never saved. Suggest only; nothing is
        deleted automatically.
      </label>
      <div className="edition-table-wrap">
      <table>
        <thead>
          <tr>
            <SortTh label="Feed" k="title" />
            <th>Must read</th>
            <th>Translate</th>
            <th>Weight</th>
            <th>On</th>
            <th>Last success</th>
            <SortTh label="Fetched" k="fetched" />
            <SortTh label="Placed" k="placed" title="Made a section (the top)" />
            <SortTh label="Also" k="alsoInFeeds" title="Also in feeds only" />
            <SortTh label="Place %" k="placementRate" title="Placed / (placed + also)" />
            <SortTh label="Read" k="read" />
            <SortTh label="Saved" k="saved" title="Saved to Read Later" />
            <SortTh label="Save %" k="saveRate" title="Saved / placed" />
            <SortTh label="Marked read" k="dismissed" />
            <SortTh label="Thumbs" k="thumbsUp" title="Up / down" />
            <SortTh label="Emailed" k="emailed" />
            <SortTh label="Loose ends" k="looseEnds" />
            <SortTh label="Editions" k="editionsActive" />
            <SortTh label="Last placed" k="lastPlaced" />
            <SortTh label="Last saved" k="lastSaved" />
            <th></th>
          </tr>
        </thead>
        <tbody>
          {shownFeeds.map((f) => (
            <tr key={f._id}>
              <td>
                <Publication name={f.title} />
                {f.type === 'intake' ? (
                  <div className="edition-why">
                    Intake source — posted by a scheduled job, not fetched
                  </div>
                ) : (
                  <div className="edition-why">{f.xmlUrl}</div>
                )}
                {f.lastError ? (
                  <div className="edition-why">Last fetch: {f.lastError}</div>
                ) : null}
                {f.mustRead ? (
                  <div className="edition-why">
                    Must read — keep until read
                  </div>
                ) : null}
                {f.stats?.trimCandidate ? (
                  <div className="edition-why">
                    Trim candidate: {f.stats.trimReasons.join('; ')}
                  </div>
                ) : null}
              </td>
              <td>
                <input
                  type="checkbox"
                  aria-label={`Must read: keep ${f.title} until read`}
                  checked={!!f.mustRead}
                  onChange={(e) =>
                    api
                      .updateFeed(f._id, { mustRead: e.target.checked })
                      .then(reload)
                  }
                />
              </td>
              <td>
                <input
                  type="checkbox"
                  aria-label={`Translate ${f.title} headlines to English`}
                  checked={!!f.translate}
                  onChange={(e) =>
                    api
                      .updateFeed(f._id, { translate: e.target.checked })
                      .then(reload)
                  }
                />
                <input
                  aria-label={`Language of ${f.title}`}
                  placeholder="language"
                  defaultValue={f.language ?? ''}
                  size={9}
                  onBlur={(e) => {
                    if ((f.language ?? '') !== e.target.value.trim()) {
                      api
                        .updateFeed(f._id, { language: e.target.value })
                        .then(reload)
                    }
                  }}
                />
              </td>
              <td>
                <select
                  value={f.sourceWeight}
                  onChange={(e) =>
                    api
                      .updateFeed(f._id, {
                        sourceWeight: Number(e.target.value),
                      })
                      .then(reload)
                  }
                >
                  <option value={0.5}>background</option>
                  <option value={1}>normal</option>
                  <option value={2}>heavy</option>
                </select>
              </td>
              <td>
                <input
                  type="checkbox"
                  checked={f.enabled}
                  onChange={(e) =>
                    api
                      .updateFeed(f._id, { enabled: e.target.checked })
                      .then(reload)
                  }
                />
              </td>
              <td>
                {f.health?.lastSuccessAt
                  ? f.health.lastSuccessAt.slice(0, 10)
                  : 'never'}
              </td>
              <td>{f.stats?.fetched ?? 0}</td>
              <td>{f.stats?.placed ?? 0}</td>
              <td>{f.stats?.alsoInFeeds ?? 0}</td>
              <td>{pct(f.stats?.placementRate)}</td>
              <td>{f.stats?.read ?? 0}</td>
              <td>{f.stats?.saved ?? 0}</td>
              <td>{pct(f.stats?.saveRate)}</td>
              <td>{f.stats?.dismissed ?? 0}</td>
              <td>
                {f.stats?.thumbsUp ?? 0} / {f.stats?.thumbsDown ?? 0}
              </td>
              <td>{f.stats?.emailed ?? 0}</td>
              <td>{f.stats?.looseEnds ?? 0}</td>
              <td>{f.stats?.editionsActive ?? 0}</td>
              <td>{f.stats?.lastPlacedDate ?? 'never'}</td>
              <td>{f.stats?.lastSavedDate ?? 'never'}</td>
              <td>
                <button className="edition-button"
                  onClick={() => api.deleteFeed(f._id).then(reload)}
                >
                  Delete
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>

      <label>
        Add feed URL
        <input
          value={xmlUrl}
          onChange={(e) => setXmlUrl(e.target.value)}
          size={50}
        />
      </label>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={mustRead}
          onChange={(e) => setMustRead(e.target.checked)}
        />{' '}
        Must read — keep until read (otherwise stories are ephemeral:
        that day's edition only)
      </label>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={translate}
          onChange={(e) => setTranslate(e.target.checked)}
        />{' '}
        Translate displayed headlines to English (reading stays in
        the original)
      </label>
      <label>
        Language
        <input
          value={language}
          onChange={(e) => setLanguage(e.target.value)}
          size={16}
          placeholder="e.g. German"
        />
      </label>
      <button className="edition-button"
        onClick={() =>
          api
            .createFeed({ xmlUrl, mustRead, translate, language })
            .then(() => {
              setXmlUrl('')
              setMustRead(false)
              setTranslate(false)
              setLanguage('')
              reload()
            })
            .catch(() => {})
        }
      >
        Add feed
      </button>

      <label>
        Import OPML
        <textarea
          value={opml}
          onChange={(e) => setOpml(e.target.value)}
          rows={6}
          cols={70}
        />
      </label>
      <button className="edition-button"
        onClick={() =>
          api
            .importOpml(opml)
            .then((r) => {
              showToast({
                kind: 'info',
                message: `Imported ${plural(r.added, 'feed', 'feeds')} (${r.existed} already there).`,
              })
              setOpml('')
              reload()
            })
            .catch(() => {})
        }
      >
        Import
      </button>{' '}
      <a href="/api/edition/feeds.opml">Export OPML</a>

      <h2>Intake</h2>
      <p className="edition-why">
        A scheduled job can post candidates to{' '}
        <code>POST /api/edition/intake</code> with the same signed-in
        session auth as the rest of the API. Items compete exactly
        like feed items (dedupe by URL, grouping, ranking, sections,
        thumbs); the named source appears above as an intake source
        with its own weight and must-read setting, and is shown as
        the outlet. Posting after today&apos;s edition is frozen
        waits for the next published edition. Re-posting the same
        URL is idempotent. Full text, when provided, is stored and
        used for Read / Read Later instead of refetching.
      </p>
      <pre className="edition-example">{`curl -X POST https://<host>/api/edition/intake \
  -H 'Content-Type: application/json' \
  -H 'X-Requested-With: XMLHttpRequest' \
  -H 'Cookie: jwt=<session cookie>' \
  -d '{"items":[{"title":"Headline","url":"https://example.com/story","source":"Example Wire","author":"Jane Doe","summary":"One line.","fullText":"Full story text...","mustRead":false,"sectionHint":"World"}]}'`}</pre>

      {settings ? (
        <>
          <h2>Edition</h2>
          <label>
            Fetch time on publish days
            <input
              type="time"
              value={settings.fetchTime}
              onChange={(e) =>
                api
                  .updateSettings({ fetchTime: e.target.value })
                  .then(reload)
              }
            />
          </label>
          <label>
            Time zone (IANA name; edition dates use it)
            <input
              defaultValue={settings.timeZone ?? ''}
              onBlur={(e) =>
                api
                  .updateSettings({ timeZone: e.target.value })
                  .then(reload)
                  .catch(() => {})
              }
            />
          </label>
          {(
            [
              [1, 'Monday'],
              [2, 'Tuesday'],
              [3, 'Wednesday'],
              [4, 'Thursday'],
              [5, 'Friday'],
              [6, 'Saturday'],
              [0, 'Sunday'],
            ] as Array<[number, string]>
          ).map(([day, label]) => {
            const publishDays = settings.publishDays ?? [1, 2, 3, 4, 5]
            return (
              <label key={day} className="checkbox-label">
                <input
                  type="checkbox"
                  checked={publishDays.includes(day)}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? [...publishDays, day]
                      : publishDays.filter((d) => d !== day)
                    if (!next.length) return
                    api
                      .updateSettings({ publishDays: next })
                      .then(reload)
                      .catch(() => {})
                  }}
                />{' '}
                Publish {label}
              </label>
            )
          })}
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={settings.skipHolidays ?? true}
              onChange={(e) =>
                api
                  .updateSettings({ skipHolidays: e.target.checked })
                  .then(reload)
                  .catch(() => {})
              }
            />{' '}
            Skip US federal holidays (observed dates)
          </label>
          <p className="edition-why">
            No edition on non-publish days; stories accumulate into
            the next edition. Sunday surfaces one long read from the
            prior week, not a full edition.
          </p>
          <label>
            Weather place (city name; blank = no weather)
            <input
              defaultValue={settings.weatherPlace ?? ''}
              onBlur={(e) =>
                api
                  .updateSettings({ weatherPlace: e.target.value })
                  .then(reload)
                  .catch(() => {})
              }
            />
          </label>
          <label>
            Weather latitude (optional, with longitude)
            <input
              type="number"
              step="any"
              defaultValue={settings.weatherLat ?? ''}
              onBlur={(e) => {
                const lat = e.target.value === '' ? null : Number(e.target.value)
                api
                  .updateSettings({
                    weatherLat: lat,
                    weatherLon: lat == null ? null : settings.weatherLon,
                  })
                  .then(reload)
                  .catch(() => {})
              }}
            />
          </label>
          <label>
            Weather longitude
            <input
              type="number"
              step="any"
              defaultValue={settings.weatherLon ?? ''}
              onBlur={(e) => {
                const lon = e.target.value === '' ? null : Number(e.target.value)
                api
                  .updateSettings({
                    weatherLon: lon,
                    weatherLat: lon == null ? null : settings.weatherLat,
                  })
                  .then(reload)
                  .catch(() => {})
              }}
            />
          </label>
          <label>
            Weird stories per edition
            <input
              type="number"
              min={0}
              max={20}
              value={settings.weirdCap ?? 5}
              onChange={(e) =>
                api
                  .updateSettings({ weirdCap: Number(e.target.value) })
                  .then(reload)
                  .catch(() => {})
              }
            />
          </label>
          {(settings.followedTopics ?? []).length ? (
            <p>
              Following:{' '}
              {(settings.followedTopics ?? []).map((t) => (
                <span key={t.topic}>
                  {t.topic} until {t.expiresAt.slice(0, 10)}{' '}
                  <button
                    className="edition-button"
                    onClick={() =>
                      api.unfollowTopic(t.topic).then(reload).catch(() => {})
                    }
                  >
                    Stop
                  </button>{' '}
                </span>
              ))}
            </p>
          ) : null}
          {settings.sectionCap != null ||
          settings.perSectionCap != null ? (
            <label>
              Stories per section
              <input
                type="number"
                min={1}
                max={100}
                value={settings.sectionCap ?? settings.perSectionCap}
                onChange={(e) =>
                  api
                    .updateSettings(
                      settings.sectionCap != null
                        ? { sectionCap: Number(e.target.value) }
                        : { perSectionCap: Number(e.target.value) }
                    )
                    .then(reload)
                    .catch(() => {})
                }
              />
            </label>
          ) : null}
          {settings.sectionCaps ? (
            <>
              {settings.sections.map((section) => (
                <label key={section}>
                  Stories in {section}
                  <input
                    type="number"
                    min={0}
                    max={100}
                    defaultValue={settings.sectionCaps?.[section] ?? ''}
                    onBlur={(e) => {
                      const value = Number(e.target.value)
                      if (!e.target.value || !Number.isFinite(value)) {
                        return
                      }
                      api
                        .updateSettings({
                          sectionCaps: {
                            ...settings.sectionCaps,
                            [section]: value,
                          },
                        })
                        .then(reload)
                        .catch(() => {})
                    }}
                  />
                </label>
              ))}
            </>
          ) : null}
          {settings.vitriolWeight != null ||
          settings.weights?.vitriol != null ? (
            <label>
              Vitriol weight
              <input
                type="number"
                min={0}
                max={4}
                step={0.1}
                value={
                  settings.vitriolWeight ?? settings.weights.vitriol
                }
                onChange={(e) =>
                  api
                    .updateSettings(
                      settings.vitriolWeight != null
                        ? { vitriolWeight: Number(e.target.value) }
                        : {
                            weights: {
                              ...settings.weights,
                              vitriol: Number(e.target.value),
                            },
                          }
                    )
                    .then(reload)
                    .catch(() => {})
                }
              />
            </label>
          ) : null}
          <label>
            Section order (comma separated; sections are fixed:
            {settings.sections.join(', ')})
            <input
              defaultValue={settings.sectionOrder.join(', ')}
              size={70}
              onBlur={(e) =>
                api
                  .updateSettings({
                    sectionOrder: e.target.value
                      .split(',')
                      .map((t) => t.trim())
                      .filter(Boolean),
                  })
                  .then(reload)
                  .catch(() => {})
              }
            />
          </label>
          <h2>Feedback</h2>
          <p className="edition-why">
            Thumbs up/down (+ / - on a story) shape the next edition&apos;s
            ranking by feed, author, section, and topic, fading over
            about three months. They never reorder today&apos;s
            edition and never hide a must-read story.
          </p>
          {settings.feedbackSummary.liked.length ? (
            <p>
              More like:{' '}
              {settings.feedbackSummary.liked
                .map((e) => `${e.label} (${e.kind})`)
                .join(' · ')}
            </p>
          ) : null}
          {settings.feedbackSummary.disliked.length ? (
            <p>
              Less like:{' '}
              {settings.feedbackSummary.disliked
                .map((e) => `${e.label} (${e.kind})`)
                .join(' · ')}
            </p>
          ) : null}
          {settings.feedbackSummary.recentComments?.length ? (
            <>
              <p className="edition-why">
                Recent thumb comments guide the next edition&apos;s
                ranking:
              </p>
              <ul className="edition-also">
                {settings.feedbackSummary.recentComments.map((c, i) => (
                  <li key={i}>
                    {c.value === 1 ? 'More like this' : 'Less like this'}
                    {': '}
                    {c.comment}
                    <span className="edition-byline"> — {c.title}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {settings.window?.nextWindowStart ? (
            <p className="edition-why">
              Each edition covers items published since the previous
              standard edition was generated (Monday since Friday
              morning). Next window opens{' '}
              {new Date(
                settings.window.nextWindowStart
              ).toLocaleString()}
              .
            </p>
          ) : null}
          <button className="edition-button"
            onClick={() =>
              api
                .resetFeedback()
                .then((r) => {
                  showToast({
                    kind: 'info',
                    message: `Cleared feedback on ${plural(r.cleared, 'story', 'stories')}.`,
                  })
                  reload()
                })
                .catch(() => {})
            }
          >
            Reset feedback
          </button>
          <p className="edition-why">
            Email button opens your mail app with the story filled in
            (mailto); edition sends nothing itself.
          </p>
        </>
      ) : null}
    </div>
  )
}
