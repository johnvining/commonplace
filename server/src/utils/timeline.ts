// Everything dated in the library on one axis (#187): author
// lifespans, idea and pile periods, work years, and note years
// (aggregated per year — notes are far too many to plot one by
// one). The shaping is pure so the range math is testable without
// a database; the controller only fetches.
import { Auth } from '../resources/auth/auth.model.js'
import Idea from '../resources/idea/idea.model.js'
import Pile from '../resources/pile/pile.model.js'
import Work from '../resources/work/work.model.js'
import Note from '../resources/note/note.model.js'

export interface TimelineSpan {
  id: string
  name: string
  start: number
  end: number | null
  // Years came from the AI fill (#329), so the UI can draw them
  // as estimates rather than facts the reader entered.
  estimated?: boolean
}

export interface TimelinePoint {
  id: string
  name: string
  year: number
  estimated?: boolean
}

export interface TimelineData {
  authors: TimelineSpan[]
  ideas: TimelineSpan[]
  piles: TimelineSpan[]
  works: TimelinePoint[]
  noteYears: Array<{ year: number; count: number }>
  // Notes counted above only because their work has a year.
  derivedNoteCount: number
  range: { min: number; max: number } | null
}

interface SpanInput {
  _id: unknown
  name?: string
  start?: number | null
  end?: number | null
  estimated?: boolean
}

const toSpan = (row: SpanInput): TimelineSpan | null => {
  const start = typeof row.start === 'number' ? row.start : null
  const end = typeof row.end === 'number' ? row.end : null
  if (start == null && end == null) return null
  return {
    id: String(row._id),
    name: row.name ?? '',
    start: start ?? (end as number),
    end,
    estimated: Boolean(row.estimated),
  }
}

export function buildTimeline(input: {
  authors: SpanInput[]
  ideas: SpanInput[]
  piles: SpanInput[]
  works: Array<{ _id: unknown; name?: string; year?: number | null; estimated?: boolean }>
  noteYears: Array<{ year: number; count: number }>
  derivedNoteCount?: number
}): TimelineData {
  const byStartThenName = (a: TimelineSpan, b: TimelineSpan) =>
    a.start - b.start || a.name.localeCompare(b.name)
  const authors = input.authors.map(toSpan).filter((x): x is TimelineSpan => x !== null).sort(byStartThenName)
  const ideas = input.ideas.map(toSpan).filter((x): x is TimelineSpan => x !== null).sort(byStartThenName)
  const piles = input.piles.map(toSpan).filter((x): x is TimelineSpan => x !== null).sort(byStartThenName)
  const works: TimelinePoint[] = input.works
    .filter((w) => typeof w.year === 'number')
    .map((w) => ({ id: String(w._id), name: w.name ?? '', year: w.year as number, estimated: Boolean(w.estimated) }))
    .sort((a, b) => a.year - b.year || a.name.localeCompare(b.name))
  const noteYears = [...input.noteYears]
    .filter((n) => Number.isFinite(n.year) && n.count > 0)
    .sort((a, b) => a.year - b.year)

  const years: number[] = []
  for (const span of [...authors, ...ideas, ...piles]) {
    years.push(span.start)
    if (span.end != null) years.push(span.end)
  }
  for (const work of works) years.push(work.year)
  for (const n of noteYears) years.push(n.year)

  let range: TimelineData['range'] = null
  if (years.length) {
    let min = Math.min(...years)
    let max = Math.max(...years)
    if (min === max) {
      min -= 5
      max += 5
    } else {
      const pad = Math.max(1, Math.round((max - min) * 0.02))
      min -= pad
      max += pad
    }
    range = { min, max }
  }

  return { authors, ideas, piles, works, noteYears, derivedNoteCount: input.derivedNoteCount ?? 0, range }
}

export async function getTimelineData(): Promise<TimelineData> {
  const dated = (a: string, b: string) => ({
    $or: [{ [a]: { $type: 'number' } }, { [b]: { $type: 'number' } }],
  })
  const [authors, ideas, piles, works, noteYearRows] = await Promise.all([
    Auth.find(dated('birth_year', 'death_year'), { name: 1, birth_year: 1, death_year: 1, yearsSource: 1 }).lean(),
    Idea.find(dated('start_year', 'end_year'), { name: 1, start_year: 1, end_year: 1, yearsSource: 1 }).lean(),
    Pile.find(dated('start_year', 'end_year'), { name: 1, start_year: 1, end_year: 1 }).lean(),
    Work.find({ year: { $type: 'number' } }, { name: 1, year: 1, yearsSource: 1 }).lean(),
    // A note with no year of its own borrows its work's year for
    // display only — the stored note is never stamped with it.
    Note.aggregate([
      // Only notes that can contribute a year reach the join.
      { $match: { $or: [{ year: { $type: 'number' } }, { work: { $ne: null } }] } },
      {
        $lookup: {
          from: 'works',
          localField: 'work',
          foreignField: '_id',
          as: 'workDocs',
        },
      },
      {
        $addFields: {
          effectiveYear: {
            $cond: [
              { $isNumber: '$year' },
              '$year',
              { $arrayElemAt: ['$workDocs.year', 0] },
            ],
          },
          derivedYear: { $not: { $isNumber: '$year' } },
        },
      },
      { $match: { $expr: { $isNumber: '$effectiveYear' } } },
      {
        $group: {
          _id: { year: '$effectiveYear', derived: '$derivedYear' },
          count: { $sum: 1 },
        },
      },
      { $sort: { '_id.year': 1 } },
    ]),
  ])
  const byYear = new Map<number, number>()
  let derivedNoteCount = 0
  for (const row of noteYearRows as any[]) {
    const year = row._id.year as number
    byYear.set(year, (byYear.get(year) ?? 0) + row.count)
    if (row._id.derived) derivedNoteCount += row.count
  }
  return buildTimeline({
    authors: authors.map((a: any) => ({ _id: a._id, name: a.name, start: a.birth_year, end: a.death_year, estimated: a.yearsSource === 'ai' })),
    ideas: ideas.map((i: any) => ({ _id: i._id, name: i.name, start: i.start_year, end: i.end_year, estimated: i.yearsSource === 'ai' })),
    piles: piles.map((p: any) => ({ _id: p._id, name: p.name, start: p.start_year, end: p.end_year })),
    works: works.map((w: any) => ({ _id: w._id, name: w.name, year: w.year, estimated: w.yearsSource === 'ai' })),
    noteYears: [...byYear.entries()].map(([year, count]) => ({ year, count })),
    derivedNoteCount,
  })
}
