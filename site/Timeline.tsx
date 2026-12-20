import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { Link, useSearchParams } from 'react-router'
import * as db from './Database'
import { formatYear } from './utils'
import { publishIfChanged, useSilentPoll } from './silentRefresh'
import {
  TopLevelTitle,
  TopLevelTitleContainer,
  TopLevelSubTitle,
} from './TopLevelHeadings'

// One axis for everything dated in the library (#187): author
// lifespans, idea and pile periods, work years, and note counts
// by year. Years are filled in by the authors'/ideas' own fields
// (the fill-years maintenance task can suggest the missing ones).

export interface TimelineRange { min: number; max: number }

// The full range can start with AI-filled origin years for ideas
// (farming, alcohol, … at 10000 BC), which compresses every author
// and work into the right edge. Default to 1000 BC–present and let
// the reader opt into the full range.
export const DEFAULT_RANGE_MIN = -1000

export function visibleRange(
  full: TimelineRange,
  showFull: boolean,
  currentYear: number
): TimelineRange {
  if (showFull) return full
  const range = {
    min: Math.max(full.min, DEFAULT_RANGE_MIN),
    max: Math.min(full.max, currentYear),
  }
  return range.max > range.min ? range : full
}

export function spanVisible(
  span: { start: number; end: number | null },
  range: TimelineRange
): boolean {
  return (span.end ?? Infinity) >= range.min && span.start <= range.max
}

export function pointVisible(year: number, range: TimelineRange): boolean {
  return year >= range.min && year <= range.max
}

export function yearToPercent(year: number, range: TimelineRange): number {
  if (range.max <= range.min) return 0
  const pct = ((year - range.min) / (range.max - range.min)) * 100
  return Math.min(100, Math.max(0, pct))
}

export function spanStyle(
  span: { start: number; end: number | null },
  range: TimelineRange,
  currentYear?: number
): CSSProperties {
  const left = yearToPercent(span.start, range)
  // An open end runs to the present, not to the padded axis end.
  const openEnd = currentYear == null ? range.max : Math.min(range.max, currentYear)
  const right = yearToPercent(span.end ?? openEnd, range)
  return { left: `${left}%`, width: `${Math.max(0.6, right - left)}%` }
}

// Round axis steps (1/2/5 × a power of ten), roughly `count` ticks.
export function tickYears(range: TimelineRange, count = 8): number[] {
  const span = range.max - range.min
  if (span <= 0) return [range.min]
  const rough = span / count
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= rough) ?? 10 * magnitude
  const ticks: number[] = []
  for (let y = Math.ceil(range.min / step) * step; y <= range.max; y += step) {
    ticks.push(y)
  }
  return ticks
}

interface SpanRow { id: string; name: string; start: number; end: number | null }

function SpanSection({
  title, rows, range, hrefFor, currentYear,
}: {
  title: string
  rows: SpanRow[]
  range: TimelineRange
  hrefFor: (id: string) => string
  currentYear: number
}) {
  const visible = rows.filter((row) => spanVisible(row, range))
  if (!visible.length) return null
  return (
    <section className="timeline-section">
      <h3>{title}</h3>
      {visible.map((row) => (
        <div className="timeline-row" key={row.id}>
          <Link className="timeline-name" to={hrefFor(row.id)}>
            {row.name}
            <span className="timeline-years">
              {formatYear(row.start)}{row.end != null && row.end !== row.start ? `–${formatYear(row.end)}` : row.end == null && row.start != null ? '–' : ''}
            </span>
          </Link>
          <div className="timeline-track">
            <div
              className={'timeline-bar' + (row.end == null ? ' open' : '') + ((row as any).estimated ? ' estimated' : '')}
              style={spanStyle(row, range, currentYear)}
              title={`${row.name}: ${formatYear(row.start)}${row.end != null ? `–${formatYear(row.end)}` : '–'}${(row as any).estimated ? ' (AI-filled)' : ''}`}
            />
          </div>
        </div>
      ))}
    </section>
  )
}

function Timeline(props: any) {
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  const [showFullRange, setShowFullRange] = useState(false)
  const [searchParams] = useSearchParams()
  const pileId = searchParams.get('pile') ?? undefined

  useEffect(() => {
    setData(null)
    setError('')
    db.getTimeline(pileId)
      .then((res: any) => setData(res.data.data))
      .catch(() => setError('Could not load the timeline.'))
  }, [pileId])

  // Silent auto-refresh (#530): publish only on change, keep
  // the current chart (and range toggle) on failure.
  useSilentPoll(async () => {
    if (!data) return
    const res = await db.getTimeline(pileId)
    publishIfChanged(setData, res.data.data)
  })

  props.setPageTitle('Timeline')

  if (error) return <div className="timeline-empty">{error}</div>
  if (!data) return <div className="timeline-empty">Loading…</div>

  const fullRange: TimelineRange | null = data.range
  const total =
    data.authors.length + data.ideas.length + data.piles.length +
    data.works.length + data.noteYears.length
  if (!fullRange || total === 0) {
    return (
      <div>
        <TopLevelTitleContainer>
          <TopLevelTitle>Timeline</TopLevelTitle>
        </TopLevelTitleContainer>
        <p className="timeline-empty">
          {data.subset
            ? `Nothing dated in the pile “${data.subset.name}” yet.`
            : 'Nothing is dated yet. Add birth/death years to authors, start/end years to ideas and piles, or years to works and notes — or run “Fill in missing author and idea years (AI)” from Maintenance — and they will appear here.'}
          {data.subset && (
            <>
              {' '}
              <Link to="/timeline">Show everything</Link>
            </>
          )}
        </p>
      </div>
    )
  }

  const currentYear = new Date().getFullYear()
  const subset = data.subset as { type: 'pile'; id: string; name: string } | undefined
  // A subset's axis fits the subset; the 1000 BC default is only
  // for the whole library, where idea origins stretch it out.
  const range = visibleRange(fullRange, showFullRange || Boolean(subset), currentYear)
  const canToggleRange =
    !subset && (fullRange.min < DEFAULT_RANGE_MIN || fullRange.max > currentYear)
  const hiddenCount = showFullRange
    ? 0
    : [...data.authors, ...data.ideas, ...data.piles].filter(
        (row: any) => !spanVisible(row, range)
      ).length +
      data.works.filter((work: any) => !pointVisible(work.year, range)).length
  const visibleWorks = data.works.filter((work: any) => pointVisible(work.year, range))
  const visibleNoteYears = data.noteYears.filter((n: any) => pointVisible(n.year, range))
  const ticks = tickYears(range)
  const maxNoteCount = Math.max(1, ...visibleNoteYears.map((n: any) => n.count))

  return (
    <div className="timeline">
      <TopLevelTitleContainer>
        <TopLevelTitle>Timeline</TopLevelTitle>
        <TopLevelSubTitle>
          {formatYear(range.min)} – {formatYear(range.max)}
        </TopLevelSubTitle>
      </TopLevelTitleContainer>

      {subset && (
        <p className="timeline-note">
          Pile: <Link to={`/pile/${subset.id}`}>{subset.name}</Link>
          {' · '}
          <Link to="/timeline">Show everything</Link>
          {data.undatedWorks > 0 &&
            ` · ${data.undatedWorks} work${data.undatedWorks === 1 ? '' : 's'} in this pile ${data.undatedWorks === 1 ? 'has' : 'have'} no year.`}
        </p>
      )}

      {canToggleRange && (
        <p className="timeline-note">
          <button
            type="button"
            className="button timeline-range-toggle"
            aria-pressed={showFullRange}
            onClick={() => setShowFullRange((show) => !show)}
          >
            {showFullRange
              ? `Show ${formatYear(DEFAULT_RANGE_MIN)}–present`
              : 'Show full range'}
          </button>
          {hiddenCount > 0 &&
            ` ${hiddenCount} row${hiddenCount === 1 ? '' : 's'} outside this range.`}
        </p>
      )}

      <div className="timeline-axis" aria-hidden="true">
        <div className="timeline-name" />
        <div className="timeline-track axis">
          {ticks.map((year) => (
            <span
              key={year}
              className="timeline-tick"
              style={{ left: `${yearToPercent(year, range)}%` }}
            >
              {formatYear(year)}
            </span>
          ))}
        </div>
      </div>

      <SpanSection title="Authors" rows={data.authors} range={range} hrefFor={(id) => `/auth/${id}`} currentYear={currentYear} />
      <SpanSection title="Ideas" rows={data.ideas} range={range} hrefFor={(id) => `/idea/${id}`} currentYear={currentYear} />
      <SpanSection title="Piles" rows={data.piles} range={range} hrefFor={(id) => `/pile/${id}`} currentYear={currentYear} />

      {visibleWorks.length > 0 && (
        <section className="timeline-section">
          <h3>Works</h3>
          {visibleWorks.map((work: any) => (
            <div className="timeline-row" key={work.id}>
              <Link className="timeline-name" to={`/work/${work.id}`}>
                <em>{work.name}</em>
                <span className="timeline-years">{formatYear(work.year)}</span>
              </Link>
              <div className="timeline-track">
                <div
                  className={'timeline-point' + (work.estimated ? ' estimated' : '')}
                  style={{ left: `${yearToPercent(work.year, range)}%` }}
                  title={`${work.name} (${formatYear(work.year)})${work.estimated ? ' (AI-filled)' : ''}`}
                />
              </div>
            </div>
          ))}
        </section>
      )}

      {visibleNoteYears.length > 0 && (
        <section className="timeline-section">
          <h3>Notes by year</h3>
          {(data.derivedNoteCount > 0 || [...data.authors, ...data.ideas, ...data.works].some((r: any) => r.estimated)) && (
            <p className="timeline-note">
              {data.derivedNoteCount > 0
                ? `${data.derivedNoteCount} note${data.derivedNoteCount === 1 ? '' : 's'} dated by their work's year (the notes themselves have no year set). `
                : ''}
              Faded bars and hollow points are AI-filled years.
            </p>
          )}
          <div className="timeline-row">
            <div className="timeline-name" />
            <div className="timeline-track density">
              {visibleNoteYears.map((n: any) => (
                <div
                  key={n.year}
                  className="timeline-density-bar"
                  style={{
                    left: `${yearToPercent(n.year, range)}%`,
                    height: `${Math.max(12, Math.sqrt(n.count / maxNoteCount) * 100)}%`,
                  }}
                  title={`${n.count} note${n.count === 1 ? '' : 's'} from ${formatYear(n.year)}`}
                />
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  )
}

export default Timeline
