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
  // Set when the timeline is scoped to one pile: the works in it,
  // their authors, and the notes in it or on those works. Ideas
  // stay out — one broad idea would drag the axis back out.
  subset?: { type: 'pile'; id: string; name: string }
  // Works in the subset with no year, so they are counted, not
  // silently missing from the plot.
  undatedWorks?: number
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

export async function getTimelineData(pileId?: string): Promise<TimelineData | null> {
  const dated = (a: string, b: string) => ({
    $or: [{ [a]: { $type: 'number' } }, { [b]: { $type: 'number' } }],
  })

  // A pile subset: its works, those works' authors, and the notes
  // in the pile or on those works. Null means no such pile.
  let subset: TimelineData['subset']
  let undatedWorks: number | undefined
  let authorFilter: Record<string, unknown> = dated('birth_year', 'death_year')
  let ideaFilter: Record<string, unknown> | null = dated('start_year', 'end_year')
  let pileFilter: Record<string, unknown> = dated('start_year', 'end_year')
  let workFilter: Record<string, unknown> = { year: { $type: 'number' } }
  let noteMatch: Record<string, unknown> = {
    $or: [{ year: { $type: 'number' } }, { work: { $ne: null } }],
  }
  if (pileId) {
    const pile = await Pile.findById(pileId, { name: 1 }).lean().catch(() => null)
    if (!pile) return null
    subset = { type: 'pile', id: String(pile._id), name: pile.name ?? '' }
    const pileWorks = await Work.find(
      { piles: pile._id },
      { authors: 1, editors: 1, translators: 1, year: 1 }
    ).lean()
    undatedWorks = pileWorks.filter((w: any) => typeof w.year !== 'number').length
    const workIds = pileWorks.map((w: any) => w._id)
    const authorIds = [
      ...new Set(
        pileWorks.flatMap((w: any) => [
          ...(w.authors ?? []),
          ...(w.editors ?? []),
          ...(w.translators ?? []),
        ].map(String))
      ),
    ]
    authorFilter = { _id: { $in: authorIds }, ...dated('birth_year', 'death_year') }
    ideaFilter = null
    pileFilter = { _id: pile._id, ...dated('start_year', 'end_year') }
    workFilter = { _id: { $in: workIds }, year: { $type: 'number' } }
    noteMatch = {
      $and: [
        { $or: [{ piles: pile._id }, { work: { $in: workIds } }] },
        { $or: [{ year: { $type: 'number' } }, { work: { $ne: null } }] },
      ],
    }
  }

  const [authors, ideas, piles, works, noteYearRows] = await Promise.all([
    Auth.find(authorFilter, { name: 1, birth_year: 1, death_year: 1, yearsSource: 1 }).lean(),
    ideaFilter
      ? Idea.find(ideaFilter, { name: 1, start_year: 1, end_year: 1, yearsSource: 1 }).lean()
      : Promise.resolve([]),
    Pile.find(pileFilter, { name: 1, start_year: 1, end_year: 1 }).lean(),
    Work.find(workFilter, { name: 1, year: 1, yearsSource: 1 }).lean(),
    // A note with no year of its own borrows its work's year for
    // display only — the stored note is never stamped with it.
    Note.aggregate([
      // Only notes that can contribute a year reach the join.
      { $match: noteMatch },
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
  const data = buildTimeline({
    authors: authors.map((a: any) => ({ _id: a._id, name: a.name, start: a.birth_year, end: a.death_year, estimated: a.yearsSource === 'ai' })),
    ideas: ideas.map((i: any) => ({ _id: i._id, name: i.name, start: i.start_year, end: i.end_year, estimated: i.yearsSource === 'ai' })),
    piles: piles.map((p: any) => ({ _id: p._id, name: p.name, start: p.start_year, end: p.end_year })),
    works: works.map((w: any) => ({ _id: w._id, name: w.name, year: w.year, estimated: w.yearsSource === 'ai' })),
    noteYears: [...byYear.entries()].map(([year, count]) => ({ year, count })),
    derivedNoteCount,
  })
  if (subset) {
    data.subset = subset
    data.undatedWorks = undatedWorks
  }
  return data
}
