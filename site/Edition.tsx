import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import * as api from './editionApi'
import type { EditionPayload, EditionStory } from './editionApi'
import { storyMailto } from './editionMailto'
import {
  feedFolderOptions,
  normalizeFolderInput,
} from './editionFolders'
import { showToast } from './Toast'
import { SendToLooseEndsButton } from './SendToLooseEnds'
import './edition.css'
import editionFavicon from 'url:./favicon-edition.svg'

// edition: the weekday newspaper (publish days default Mon-Fri,
// skipping US federal holidays). Front page + sections, frozen
// at fetch. Keyboard: j/k move, Enter read (saves to Read Later and
// opens it there), e email, l loose ends, r read later, x dismiss,
// + / - thumbs
// up/down, 1-9 section, ? help. No refresh button — the edition
// does not change during the day. There is no edition reader:
// reading happens in Read Later (/article/:id), and Back returns
// here with scroll and selection restored.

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
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>(
      'link[rel="icon"][type="image/svg+xml"]'
    )
    if (!link) return
    const previous = link.href
    link.href = editionFavicon
    return () => {
      link.href = previous
    }
  }, [])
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

function byline(s: EditionStory): string {
  const parts = [s.author, s.outlet].filter(Boolean) as string[]
  if (s.alsoCovered?.length) {
    parts.push(
      `also covered by ${plural(s.alsoCovered.length + 1, 'outlet', 'outlets')}`
    )
  }
  if (s.summaryOnly) parts.push('summary only')
  return parts.join(' · ')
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

function StoryActions({
  story,
  onChange,
}: {
  story: EditionStory
  onChange: (patch: Partial<EditionStory>) => void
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
  return (
    <div className="edition-actions">
      <button
        disabled={!!busy}
        title="Read in Read Later (Enter)"
        onClick={() =>
          act('read', async () => {
            const now = new Date().toISOString()
            if (
              await openInReadLater(story, navigate, location.pathname)
            ) {
              onChange({ readLaterAt: now, handled: true })
            }
          })
        }
      >
        Read<span className="edition-hint">Enter</span>
      </button>
      <a
        href={storyMailto(story)}
        onClick={() => {
          // mailto opens the user's mail app; record only that it
          // was opened — edition cannot know if it was sent.
          api.markEmailOpened(story._id).catch(() => {})
          onChange({ emailedAt: new Date().toISOString() })
        }}
      >
        Email<span className="edition-hint">e</span>
      </a>
      {story.emailedAt ? <span className="done">Email opened</span> : null}
      <SendToLooseEndsButton
        payload={{
          kind: 'article',
          title: story.title,
          url: story.url,
          outlet: story.outlet,
          source: 'edition',
        }}
        hint="l"
        title="Send to Loose Ends (l)"
        doneClassName="done"
        triggerId={story._id}
      />
      {story.readLaterAt ? (
        <>
          <span className="done">In read later</span>
          <button
            disabled={!!busy}
            onClick={() =>
              act('rl', async () => {
                await api.undoReadLater(story._id)
                onChange({ readLaterAt: undefined, handled: !!(story.readAt || story.dismissedAt) })
              })
            }
          >
            Undo
          </button>
        </>
      ) : (
        <button
          disabled={!!busy}
          onClick={() =>
            act('rl', async () => {
              await api.readLater(story._id)
              onChange({ readLaterAt: new Date().toISOString(), handled: true })
            })
          }
        >
          Read later<span className="edition-hint">r</span>
        </button>
      )}
      <button
        disabled={!!busy}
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
        {story.dismissedAt ? 'Undismiss' : 'Dismiss'}
        <span className="edition-hint">x</span>
      </button>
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
              onChange({ feedback: value || undefined })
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
              onChange({ feedback: value || undefined })
            })
          }
        >
          <ThumbIcon down />
        </button>
        {story.feedback ? (
          <span className="done">
            {story.feedback === 1 ? 'More like this' : 'Less like this'}
          </span>
        ) : null}
      </span>
      {story.topic ? (
        story.followedTopic ? (
          <span className="done">Following {story.followedTopic}</span>
        ) : (
          <button
            disabled={!!busy}
            title="Pin this topic for about a week"
            onClick={() =>
              act('follow', async () => {
                await api.followTopic(story.topic as string)
                onChange({ followedTopic: story.topic })
              })
            }
          >
            Follow topic
          </button>
        )
      ) : null}
    </div>
  )
}

function StoryBlock({
  story,
  level,
  selected,
  onSelect,
  onChange,
}: {
  story: EditionStory
  level: 'lead' | 'secondary' | 'section'
  selected: boolean
  onSelect: () => void
  onChange: (patch: Partial<EditionStory>) => void
}) {
  const [why, setWhy] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()
  const Head = level === 'lead' ? 'h2' : 'h3'
  // Why this rank, complete and quiet: importance, vitriol,
  // affinity/thumbs effect, every blend part, rationale.
  const whyData = story.why
  const whyLines: string[] = []
  if (whyData) {
    if (whyData.longTermImportance != null) {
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
      onClick={onSelect}
      data-story-id={story._id}
    >
      <div className="edition-kicker">
        {story.section}
        {story.topic ? ` · ${story.topic}` : ''}
        {story.correction ? ' · Corrected' : ''}
        {story.isUpdate && !story.correction ? ' · Update' : ''}
        {story.followedTopic ? ` · Following ${story.followedTopic}` : ''}
        {story.mustRead && story.ageLabel && story.ageLabel !== 'today'
          ? ` · ${story.ageLabel}`
          : ''}
      </div>
      <Head>
        <button
          type="button"
          className="edition-title-button"
          title="Read in Read Later (Enter)"
          onClick={(e) => {
            e.stopPropagation()
            onSelect()
            const now = new Date().toISOString()
            openInReadLater(story, navigate, location.pathname).then(
              (opened) => {
                if (opened) {
                  onChange({
                    readLaterAt: now,
                    handled: true,
                  })
                }
              }
            )
          }}
        >
          {story.title}
        </button>
      </Head>
      {story.dek ? <p className="edition-dek">{story.dek}</p> : null}
      {story.disagreement ? (
        <p className="edition-disagreement">{story.disagreement}</p>
      ) : null}
      <div className="edition-byline">{byline(story)}</div>
      <StoryActions story={story} onChange={onChange} />
      {whyLines.length ? (
        <div className="edition-why">
          <button
            className="edition-why-toggle"
            onClick={(e) => {
              e.stopPropagation()
              setWhy(!why)
            }}
          >
            why this rank
          </button>
          {why ? <span>{' — '}{whyLines.join(' · ')}</span> : null}
        </div>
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
  const [payload, setPayload] = useState<EditionPayload | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [help, setHelp] = useState(false)
  const [showHints, setShowHints] = useState(false)
  const storiesRef = useRef<EditionStory[]>([])
  useEditionFavicon()

  useEffect(() => {
    setPageTitle?.('edition')
    ;(date ? api.getEdition(date) : api.getToday())
      .then(setPayload)
      .catch(() => setPayload({ edition: null }))
  }, [date, setPageTitle])

  const allStories = useMemo(() => {
    if (!payload?.edition) return []
    const list: EditionStory[] = []
    if (payload.sundayLongRead) list.push(payload.sundayLongRead)
    list.push(...(payload.stillToRead ?? []))
    if (payload.frontLead) list.push(payload.frontLead)
    list.push(...(payload.frontSecondary ?? []))
    list.push(...(payload.frontBriefs ?? []))
    for (const section of payload.sections ?? []) {
      if (section.lead) list.push(section.lead)
      list.push(...section.stories)
    }
    // Also-in-feeds is always checkable, keyboard included.
    list.push(...(payload.alsoInFeeds ?? []))
    return list
  }, [payload])
  storiesRef.current = allStories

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

  // Holding Cmd/Ctrl reveals inline shortcut hints; releasing
  // (or losing focus) hides them. Never shown by default.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Meta' || e.key === 'Control') setShowHints(true)
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Meta' || e.key === 'Control') setShowHints(false)
    }
    const blur = () => setShowHints(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [])

  const patchStory = useCallback(
    (id: string, patch: Partial<EditionStory>) => {
      setPayload((p) => {
        if (!p) return p
        const map = (s: EditionStory | null | undefined) =>
          s && s._id === id ? { ...s, ...patch } : s
        return {
          ...p,
          sundayLongRead: map(p.sundayLongRead) as EditionStory | null,
          stillToRead: p.stillToRead?.map((s) => map(s) as EditionStory),
          frontLead: map(p.frontLead),
          frontSecondary: p.frontSecondary?.map((s) => map(s) as EditionStory),
          frontBriefs: p.frontBriefs?.map((s) => map(s) as EditionStory),
          sections: p.sections?.map((section) => ({
            ...section,
            lead: map(section.lead) as EditionStory | null,
            stories: section.stories.map((s) => map(s) as EditionStory),
          })),
          alsoInFeeds: p.alsoInFeeds?.map((s) => map(s) as EditionStory),
        }
      })
    },
    []
  )

  // Section nav buttons and plain digit keys share this: select
  // the section's first story and scroll the section to the top.
  const jumpToSection = useCallback(
    (index: number) => {
      const section = payload?.sections?.[index]
      const first = section?.lead ?? section?.stories[0]
      if (!section || !first) return
      setSelectedId(first._id)
      document
        .querySelector(`[data-section="${section.section}"]`)
        ?.scrollIntoView({ block: 'start' })
    },
    [payload]
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      const typing =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable
      // Ctrl/Cmd-A accepts an open dialog (here: closes help),
      // even with focus in a field inside it. No other modifier
      // chords are bound — browser-reserved chords stay the
      // browser's (Cmd/Ctrl+L/T/W/N/R, Ctrl+P, Cmd+D, Cmd+1..9,
      // Cmd/Ctrl+S); section jump is the plain digit.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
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
      } else if (e.key === 'r' && current && !current.readLaterAt) {
        api
          .readLater(current._id)
          .then(() =>
            patchStory(current._id, {
              readLaterAt: new Date().toISOString(),
              handled: true,
            })
          )
          .catch(() => {})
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
      } else if ((e.key === '+' || e.key === '=') && current) {
        const value = current.feedback === 1 ? 0 : 1
        api
          .setFeedback(current._id, value as 1 | 0)
          .then(() =>
            patchStory(current._id, { feedback: value || undefined })
          )
          .catch(() => {})
      } else if (e.key === '-' && current) {
        const value = current.feedback === -1 ? 0 : -1
        api
          .setFeedback(current._id, value as -1 | 0)
          .then(() =>
            patchStory(current._id, { feedback: value || undefined })
          )
          .catch(() => {})
      } else if (/^[1-9]$/.test(e.key)) {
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
        {payload.sundayLongRead ? (
          <section className="edition-still">
            <h2>Sunday long read</h2>
            <StoryBlock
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
  const stillToRead = payload.stillToRead ?? []
  const stillRemaining = stillToRead.filter((s) => !s.handled).length
  const ephemeral = allStories.filter(
    (s) =>
      !stillToRead.some((m) => m._id === s._id) &&
      s._id !== payload.sundayLongRead?._id &&
      !(payload.alsoInFeeds ?? []).some((m) => m._id === s._id)
  )
  const lookedAt = ephemeral.filter((s) => s.lookedAt).length

  return (
    <div
      className={
        'edition-page' + (showHints ? ' edition-show-hints' : '')
      }
    >
      <EditionHeader
        date={dateLabel}
        details={`${payload.weather?.label ?? edition.weather?.label ? `· ${payload.weather?.label ?? edition.weather?.label} ` : ''}· ${plural(edition.storyCount, 'story', 'stories')} · ${plural(edition.feedCount, 'feed', 'feeds')}${stillRemaining ? ` · ${stillRemaining} still to read` : ''}${payload.showingLatest ? ` · no edition today${payload.holidayName ? ` (${payload.holidayName})` : ''}${payload.nextEditionDate ? ` · next edition ${dateKeyLabel(payload.nextEditionDate, { weekday: 'short', month: 'short', day: 'numeric' })}` : ''}` : ''}${edition.failures.length ? ` · ${plural(edition.failures.length, 'feed', 'feeds')} unreachable` : ''}${edition.grouping === 'basic' ? ' · grouping was basic' : ''}`}
        links={[
          { to: '/edition/archive', label: 'Archive' },
          { to: '/edition/feeds', label: 'Feeds' },
        ]}
      />
      {(payload.sections ?? []).length ? (
        <nav className="edition-sections" aria-label="Sections">
          {(payload.sections ?? []).map((section, i) => (
            <button
              key={section.section}
              title={`${section.section} (${i + 1})`}
              onClick={() => jumpToSection(i)}
            >
              {section.section}
              <span className="edition-hint">{i + 1}</span>
            </button>
          ))}
        </nav>
      ) : null}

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
            <h3>Stories</h3>
            <table>
              <tbody>
                <tr><td>Next story</td><td className="key">j</td></tr>
                <tr><td>Previous story</td><td className="key">k</td></tr>
                <tr><td>Read in Read Later</td><td className="key">Enter</td></tr>
                <tr><td>Email</td><td className="key">e</td></tr>
                <tr><td>Send to Loose Ends</td><td className="key">l</td></tr>
                <tr><td>Read later</td><td className="key">r</td></tr>
                <tr><td>Dismiss</td><td className="key">x</td></tr>
                <tr><td>More like this</td><td className="key">+</td></tr>
                <tr><td>Less like this</td><td className="key">-</td></tr>
                <tr><td>Jump to section</td><td className="key">1–9</td></tr>
              </tbody>
            </table>
            <h3>General</h3>
            <table>
              <tbody>
                <tr><td>Toggle this help</td><td className="key">?</td></tr>
                <tr><td>Accept dialog</td><td className="key">Ctrl-A</td></tr>
                <tr><td>Escape / close</td><td className="key">Escape</td></tr>
              </tbody>
            </table>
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
      {payload.sundayLongRead ? (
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

      <div className="edition-front">
        <div>
          {payload.frontLead ? (
            <StoryBlock
              story={payload.frontLead}
              level="lead"
              selected={selectedId === payload.frontLead._id}
              onSelect={() => setSelectedId(payload.frontLead!._id)}
              onChange={(patch) => patchStory(payload.frontLead!._id, patch)}
            />
          ) : null}
          {(payload.frontSecondary ?? []).slice(0, 2).map((s) => (
            <StoryBlock
              key={s._id}
              story={s}
              level="secondary"
              selected={selectedId === s._id}
              onSelect={() => setSelectedId(s._id)}
              onChange={(patch) => patchStory(s._id, patch)}
            />
          ))}
        </div>
        <div>
          {(payload.frontSecondary ?? []).slice(2).map((s) => (
            <StoryBlock
              key={s._id}
              story={s}
              level="secondary"
              selected={selectedId === s._id}
              onSelect={() => setSelectedId(s._id)}
              onChange={(patch) => patchStory(s._id, patch)}
            />
          ))}
        </div>
        <div className="edition-briefs">
          <h4>More stories</h4>
          {(payload.frontBriefs ?? []).map((s) => (
            <div
              key={s._id}
              data-story-id={s._id}
              className={
                'edition-brief' + (selectedId === s._id ? ' selected' : '')
              }
              onClick={() => setSelectedId(s._id)}
            >
              <button
                type="button"
                className="edition-title-button"
                title="Read in Read Later (Enter)"
                onClick={(e) => {
                  e.stopPropagation()
                  setSelectedId(s._id)
                  const now = new Date().toISOString()
                  openInReadLater(s, navigate, location.pathname).then(
                    (opened) => {
                      if (opened) {
                        patchStory(s._id, {
                          readLaterAt: now,
                          handled: true,
                        })
                      }
                    }
                  )
                }}
              >
                {s.title}
              </button>{' '}
              <span className="src">— {s.outlet ?? s.section}</span>{' '}
              <span className="edition-feedback">
                <button
                  aria-label="More like this"
                  title="More like this (+)"
                  aria-pressed={s.feedback === 1}
                  className={s.feedback === 1 ? 'active' : ''}
                  onClick={(e) => {
                    e.stopPropagation()
                    const value = s.feedback === 1 ? 0 : 1
                    api
                      .setFeedback(s._id, value as 1 | 0)
                      .then(() =>
                        patchStory(s._id, { feedback: value || undefined })
                      )
                      .catch(() => {})
                  }}
                >
                  <ThumbIcon />
                </button>
                <button
                  aria-label="Less like this"
                  title="Less like this (-)"
                  aria-pressed={s.feedback === -1}
                  className={s.feedback === -1 ? 'active' : ''}
                  onClick={(e) => {
                    e.stopPropagation()
                    const value = s.feedback === -1 ? 0 : -1
                    api
                      .setFeedback(s._id, value as -1 | 0)
                      .then(() =>
                        patchStory(s._id, { feedback: value || undefined })
                      )
                      .catch(() => {})
                  }}
                >
                  <ThumbIcon down />
                </button>
              </span>
            </div>
          ))}
        </div>
      </div>

      {(payload.sections ?? []).map((section) => (
        <section
          className="edition-section"
          key={section.section}
          data-section={section.section}
        >
          <h2>{section.section}</h2>
          <div className="edition-cols">
            {section.lead ? (
              <StoryBlock
                story={section.lead}
                level="section"
                selected={selectedId === section.lead._id}
                onSelect={() => setSelectedId(section.lead!._id)}
                onChange={(patch) => patchStory(section.lead!._id, patch)}
              />
            ) : null}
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

      {(payload.alsoInFeeds ?? []).length ? (
        <section className="edition-section">
          <details className="edition-also-details">
            <summary>
              Also in today&apos;s feeds (
              {payload.alsoInFeedsCount ?? payload.alsoInFeeds?.length})
            </summary>
          <ul className="edition-also">
            {(payload.alsoInFeeds ?? []).map((s) => (
              <li key={s._id}>
                <button
                  type="button"
                  className="edition-title-button"
                  title="Read in Read Later"
                  onClick={() => {
                    const now = new Date().toISOString()
                    openInReadLater(s, navigate, location.pathname).then(
                      (opened) => {
                        if (opened) {
                          patchStory(s._id, {
                            readLaterAt: now,
                            handled: true,
                          })
                        }
                      }
                    )
                  }}
                >
                  {s.title}
                </button>{' '}
                <span className="edition-byline">
                  {s.outlet ?? s.section}
                </span>{' '}
                <span className="edition-feedback">
                  <button
                    aria-label="More like this"
                    aria-pressed={s.feedback === 1}
                    className={s.feedback === 1 ? 'active' : ''}
                    onClick={() => {
                      const value = s.feedback === 1 ? 0 : 1
                      api.setFeedback(s._id, value as 1 | 0).then(() =>
                        patchStory(s._id, { feedback: value || undefined })
                      ).catch(() => {})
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
                      api.setFeedback(s._id, value as -1 | 0).then(() =>
                        patchStory(s._id, { feedback: value || undefined })
                      ).catch(() => {})
                    }}
                  >
                    <ThumbIcon down />
                  </button>
                </span>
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

// Per-feed folder: existing folders, no folder, or a new folder
// typed inline. Folder is the section prior at build time.
function FeedFolderSelect({
  feed,
  feeds,
  onSaved,
}: {
  feed: api.EditionFeed
  feeds: api.EditionFeed[]
  onSaved: () => void
}) {
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const options = feedFolderOptions(feeds, feed.folder)
  const save = (folder: string | null) => {
    if (saving) return
    setSaving(true)
    api
      .updateFeed(feed._id, { folder: folder ?? '' })
      .then(() => {
        setCreating(false)
        setDraft('')
        onSaved()
      })
      .catch(() =>
        showToast({
          kind: 'error',
          message: `Could not change folder for ${feed.title}.`,
        })
      )
      .finally(() => setSaving(false))
  }
  if (creating) {
    return (
      <span className="edition-folder-new">
        <input
          autoFocus
          aria-label={`New folder for ${feed.title}`}
          placeholder="New folder"
          value={draft}
          disabled={saving}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const name = normalizeFolderInput(draft)
              if (name) save(name)
            } else if (e.key === 'Escape') {
              setCreating(false)
              setDraft('')
            }
          }}
        />
        <button
          className="edition-button"
          disabled={saving || !normalizeFolderInput(draft)}
          onClick={() => {
            const name = normalizeFolderInput(draft)
            if (name) save(name)
          }}
        >
          Save
        </button>
        <button
          className="edition-button"
          disabled={saving}
          onClick={() => {
            setCreating(false)
            setDraft('')
          }}
        >
          Cancel
        </button>
      </span>
    )
  }
  return (
    <select
      aria-label={`Folder for ${feed.title}`}
      value={feed.folder ?? ''}
      disabled={saving}
      onChange={(e) => {
        if (e.target.value === '__new__') setCreating(true)
        else save(normalizeFolderInput(e.target.value))
      }}
    >
      <option value="">No folder</option>
      {options.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
      <option value="__new__">New folder…</option>
    </select>
  )
}

export function EditionFeeds() {
  useEditionFavicon()
  const [feeds, setFeeds] = useState<api.EditionFeed[]>([])
  const [settings, setSettings] =
    useState<api.EditionSettings | null>(null)
  const [xmlUrl, setXmlUrl] = useState('')
  const [folder, setFolder] = useState('')
  const [mustRead, setMustRead] = useState(false)
  const [opml, setOpml] = useState('')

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
      <div className="edition-table-wrap">
      <table>
        <thead>
          <tr>
            <th>Feed</th>
            <th>Folder</th>
            <th>Must read</th>
            <th>Weight</th>
            <th>On</th>
            <th>Last success</th>
            <th>Contributed</th>
            <th>Share of paper</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {feeds.map((f) => (
            <tr key={f._id}>
              <td>
                {f.title}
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
              </td>
              <td>
                <FeedFolderSelect feed={f} feeds={feeds} onSaved={reload} />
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
              <td>{f.health?.contributed ?? 0}</td>
              <td>
                {f.health
                  ? `${Math.round(f.health.paperShare * 100)}%`
                  : '0%'}
              </td>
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
      <label>
        Folder (section hint, e.g. Arts and Culture)
        <input
          value={folder}
          list="edition-folders"
          onChange={(e) => setFolder(e.target.value)}
        />
        <datalist id="edition-folders">
          {feedFolderOptions(feeds).map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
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
      <button className="edition-button"
        onClick={() =>
          api
            .createFeed({ xmlUrl, folder: folder || undefined, mustRead })
            .then(() => {
              setXmlUrl('')
              setMustRead(false)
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
