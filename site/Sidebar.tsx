import { useEffect, useState } from 'react'
import PileName from './PileName'
import { Link } from 'react-router'
import * as db from './Database'
import { getPinnedItems, syncPinned, unpinItem } from './pinned'
import starSmall from 'url:./icons/star-small.svg'
import { publishIfChanged, useSilentPoll } from './silentRefresh'
import { isPlainLeftClick } from './utils'

const RECENT_LIMIT = 15
const SIDEBAR_CACHE_KEY = 'sidebar_cache'
const SIDEBAR_CACHE_TTL = 5 * 60 * 1000

function readSidebarCache() {
  try {
    const raw = localStorage.getItem(SIDEBAR_CACHE_KEY)
    if (!raw) return null
    const { data, ts } = JSON.parse(raw)
    if (Date.now() - ts > SIDEBAR_CACHE_TTL) return null
    return data
  } catch { return null }
}

function writeSidebarCache(data: any) {
  try {
    localStorage.setItem(SIDEBAR_CACHE_KEY, JSON.stringify({ data, ts: Date.now() }))
  } catch {}
}

// Below 1100px the sidebar is hidden unless `open`, when it slides in as
// a panel (#108); following a link in it calls onClose.
function Sidebar({ open = false, onClose }: { open?: boolean; onClose?: () => void }) {
  // First-paint order (#640): never paint the localStorage cache and
  // then replace it with fresh data. The cache is read only if the
  // fresh fetch fails, so the first data paint is the only one.
  const [recentIdeas, setRecentIdeas] = useState<any[]>([])
  const [recentPiles, setRecentPiles] = useState<any[]>([])
  const [pinnedItems, setPinnedItems] = useState<import('./pinned').PinnedItem[]>([])
  const [pinnedLoading, setPinnedLoading] = useState(true)
  const [loading, setLoading] = useState(true)
  // Maintenance tasks still to run after an update.
  const [pendingTasks, setPendingTasks] = useState(0)
  // Stars are stored on the server: refresh them now and whenever the
  // window comes back into focus (e.g. after starring on another device).
  useEffect(() => {
    let mounted = true
    // Starred items also wait for the first sync (#640): painting the
    // local confirmed list and then replacing it with the server list
    // is the same paint-then-replace fault. syncPinned swallows
    // failures, so on error getPinnedItems() is the local fallback
    // and that fallback is still the first data paint.
    void syncPinned().then(() => {
      if (!mounted) return
      setPinnedItems(getPinnedItems())
      setPinnedLoading(false)
    })
    window.addEventListener('focus', syncPinned)
    return () => {
      mounted = false
      window.removeEventListener('focus', syncPinned)
    }
  }, [])
  // Silent auto-refresh (#530): stars, recents, and the
  // maintenance count re-fetch on the shared poll and publish
  // only on change; no loading state is ever re-entered.
  useSilentPoll(async () => {
    syncPinned()
    const [ideasResponse, pilesResponse, maintenance] =
      await Promise.allSettled([
        db.getRecentItems('ideas'),
        db.getRecentItems('piles'),
        db.getMaintenanceTasks(),
      ])
    if (ideasResponse.status === 'fulfilled' && pilesResponse.status === 'fulfilled') {
      const ideas = (ideasResponse.value.data.data || []).slice(0, RECENT_LIMIT)
      const piles = (pilesResponse.value.data.data || []).slice(0, RECENT_LIMIT)
      publishIfChanged(setRecentIdeas, ideas)
      publishIfChanged(setRecentPiles, piles)
      writeSidebarCache({ ideas, piles })
    }
    if (maintenance.status === 'fulfilled') {
      const pending = maintenance.value.data.data.filter(
        (t: any) => t.pending
      ).length
      setPendingTasks((prev) => (prev === pending ? prev : pending))
    }
  })
  useEffect(() => {
    db.getMaintenanceTasks()
      .then((res: any) => setPendingTasks(res.data.data.filter((t: any) => t.pending).length))
      .catch(() => {})
  }, [])
  useEffect(() => {
    let isMounted = true

    const loadRecent = async () => {
      try {
        const [ideasResponse, pilesResponse] = await Promise.all([
          db.getRecentItems('ideas'),
          db.getRecentItems('piles'),
        ])

        if (!isMounted) return

        const ideas = (ideasResponse.data.data || []).slice(0, RECENT_LIMIT)
        const piles = (pilesResponse.data.data || []).slice(0, RECENT_LIMIT)
        setRecentIdeas(ideas)
        setRecentPiles(piles)
        writeSidebarCache({ ideas, piles })
      } catch (error: any) {
        console.error('Sidebar recent load error:', error)
        if (isMounted) {
          const cached = readSidebarCache()
          setRecentIdeas(cached?.ideas || [])
          setRecentPiles(cached?.piles || [])
        }
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }

    loadRecent()

    return () => {
      isMounted = false
    }
  }, [])

  useEffect(() => {
    // No immediate refreshPinned(): the first sync above owns the
    // first paint. Later announcements are local edits or changed
    // sync results, which are genuine updates, not a cache swap.
    const refreshPinned = () => setPinnedItems(getPinnedItems())
    window.addEventListener('pinned-items-updated', refreshPinned)
    return () => window.removeEventListener('pinned-items-updated', refreshPinned)
  }, [])

  // A starred item's name, styled as in the rest of the sidebar and site:
  // a pile's "Prefix:" as a small key before its name, a work in italics.
  const pinLabel = (item: any) => {
    const label = item.label || 'Untitled'
    if (item.type === 'pile') return <PileName name={label} />
    if (item.type === 'work') return <em>{label}</em>
    return label
  }

  const getPileItemCount = (pile: any) => {
    const noteCount = pile?.note_count ?? 0
    const workCount = pile?.work_count ?? 0
    return noteCount + workCount
  }

  return (
    <aside
      className={'sidebar' + (open ? ' open' : '')}
      onClick={(e) => {
        // Only a plain click follows the link here and closes the
        // panel; a Cmd/Ctrl/middle-click opens a background tab
        // and leaves this page (and panel) as it is.
        if (onClose && isPlainLeftClick(e) && (e.target as Element).closest('a')) onClose()
      }}
    >
      {pendingTasks > 0 ? (
        <div className="sidebar-section">
          <Link to="/maintenance" className="sidebar-maintenance">
            {pendingTasks} maintenance {pendingTasks === 1 ? 'task' : 'tasks'} to run
          </Link>
        </div>
      ) : null}
      <div className="sidebar-section">
        <Link to="/time" className="sidebar-link sidebar-link-compact">
          <span className="sidebar-item">Time log</span>
        </Link>
        <Link to="/timeline" className="sidebar-link sidebar-link-compact">
          <span className="sidebar-item">Timeline</span>
        </Link>
        <Link to="/articles" className="sidebar-link sidebar-link-compact">
          <span className="sidebar-item">read later</span>
        </Link>
      </div>
      <div className="sidebar-section">
        <div className="sidebar-title">Starred Items</div>
        {pinnedLoading ? (
          <div className="sidebar-muted sidebar-loading" aria-busy="true">Loading...</div>
        ) : pinnedItems.length ? (
          <div className="sidebar-list sidebar-list-compact">
            {pinnedItems.map((item: any) => (
              <div
                className={'sidebar-pin-row' + (item.pending ? ' pending' : '')}
                key={`${item.type}-${item.id}`}
                title={item.pending ? 'Not synced yet' : undefined}
              >
                <Link
                  to={item.href ?? (item.type === 'time' ? '/time' : `/${item.type}/${item.id}`)}
                  className="sidebar-link sidebar-link-compact"
                >
                  <span className="sidebar-item">{pinLabel(item)}</span>
                </Link>
                <button
                  className="button pin-button pin-button-compact pin-button-inline pin-button-icon-only starred"
                  onClick={(event: any) => {
                    event.preventDefault()
                    event.stopPropagation()
                    unpinItem(item.type, item.id)
                  }}
                >
                  <img
                    className="pin-button-icon pin-button-icon-small"
                    src={starSmall}
                    alt=""
                    aria-hidden="true"
                  />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="sidebar-muted">No pinned items</div>
        )}
      </div>
      <div className="sidebar-section">
        <div className="sidebar-title">Recent Ideas</div>
        {loading ? (
          <div className="sidebar-muted sidebar-loading sidebar-loading-list" aria-busy="true">Loading...</div>
        ) : (
          <div className="sidebar-list sidebar-list-compact">
            {recentIdeas.length ? (
              recentIdeas.map((idea: any) => (
                <Link
                  key={idea._id}
                  to={`/idea/${idea._id}`}
                  className="sidebar-link sidebar-link-compact"
                >
                  <span className="sidebar-item">{idea.name}</span>
                  <span className="sidebar-count">
                    {idea.note_count?.toLocaleString() ?? 0}
                  </span>
                </Link>
              ))
            ) : (
              <div className="sidebar-muted">No recent ideas</div>
            )}
          </div>
        )}
      </div>
      <div className="sidebar-section">
        <div className="sidebar-title">Recent Piles</div>
        {loading ? (
          <div className="sidebar-muted sidebar-loading sidebar-loading-list" aria-busy="true">Loading...</div>
        ) : (
          <div className="sidebar-list sidebar-list-compact">
            {recentPiles.length ? (
              recentPiles.map((pile: any) => (
                <Link
                  key={pile._id}
                  to={`/pile/${pile._id}`}
                  className="sidebar-link sidebar-link-compact"
                >
                  <span className="sidebar-item"><PileName name={pile.name} /></span>
                  <span className="sidebar-count">
                    {getPileItemCount(pile).toLocaleString()}
                  </span>
                </Link>
              ))
            ) : (
              <div className="sidebar-muted">No recent piles</div>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}

export default Sidebar
