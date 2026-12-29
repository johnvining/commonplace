import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router'
import * as db from './Database'
import { publishIfChanged, useSilentPoll } from './silentRefresh'

const CACHE_KEY = 'stats_cache'
const CACHE_TTL = 5 * 60 * 1000 // 5 minutes

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const { data, ts } = JSON.parse(raw)
    if (Date.now() - ts > CACHE_TTL) return null
    return data
  } catch {
    return null
  }
}

function writeCache(data: any) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ data, ts: Date.now() }))
  } catch {}
}

function Stats() {
  // First-paint order (#640): never paint the localStorage cache and
  // then replace it with fresh counts. The cache is read only if the
  // fresh fetch fails, so the first counts painted are the only ones.
  const [stats, setStats] = useState<any>(null)
  const [error, setError] = useState<any>(null)
  const navigate = useNavigate()

  useEffect(() => {
    let mounted = true
    const fetchStats = async () => {
      try {
        const response = await db.getStats()
        if (!mounted) return
        setStats(response.data.data)
        setError(null)
        writeCache(response.data.data)
      } catch (err: any) {
        console.error('Error fetching stats:', err)
        if (!mounted) return
        const cached = readCache()
        if (cached) setStats(cached)
        else setError('Failed to load statistics')
      }
    }

    fetchStats()
    return () => { mounted = false }
  }, [])

  // Silent auto-refresh (#530): totals publish only on change.
  useSilentPoll(async () => {
    const response = await db.getStats()
    publishIfChanged(setStats, response.data.data)
    writeCache(response.data.data)
  })

  const handleStatClick = (type: any) => {
    navigate(`/recent/${type}`)
  }

  if (error && !stats) {
    return null
  }

  if (!stats) {
    return <div className="stats-loading" aria-busy="true">...</div>
  }

  return (
    <div className="stats-display">
      <span 
        className="stat-item" 
        onClick={() => handleStatClick('notes')}
        style={{ cursor: 'pointer' }}
      >
        {stats.notes.toLocaleString()} notes
      </span>
      <span 
        className="stat-item"
        onClick={() => handleStatClick('authors')}
        style={{ cursor: 'pointer' }}
      >
        {stats.authors.toLocaleString()} authors
      </span>
      <span 
        className="stat-item"
        onClick={() => handleStatClick('ideas')}
        style={{ cursor: 'pointer' }}
      >
        {stats.ideas.toLocaleString()} ideas
      </span>
      <span 
        className="stat-item"
        onClick={() => handleStatClick('works')}
        style={{ cursor: 'pointer' }}
      >
        {stats.works.toLocaleString()} works
      </span>
      <span 
        className="stat-item"
        onClick={() => handleStatClick('piles')}
        style={{ cursor: 'pointer' }}
      >
        {stats.piles.toLocaleString()} piles
      </span>
    </div>
  )
}

export default Stats
