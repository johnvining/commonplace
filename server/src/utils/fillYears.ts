// Fill missing life/period/publication years for authors, ideas,
// and works (#329), for the timeline to graph. One call per
// record, only ever into empty fields: a year already there —
// typed or previously filled — is never replaced, and anything
// the model will not stand behind (implausible range, start
// after end, or less than the confidence a record kind needs)
// is skipped with the reason logged. The same record fill runs
// from the maintenance backlog and, deferred, whenever a new
// record is created without its years.
//
// Works are stricter (workYearPlan.ts): a dated source — article
// publishedAt, a date in the URL — fills the year with no AI
// call, and the AI is asked only about book-shaped works
// (credited author, no URL, no outlet, no saved article). A
// title-only guess at a news headline is how a Dec 2026 WSJ
// piece got year 2023.
import OpenAI from 'openai'
import config from '../config'
import Article from '../resources/article/article.model.js'
import { Auth } from '../resources/auth/auth.model.js'
import Idea from '../resources/idea/idea.model.js'
import Work from '../resources/work/work.model.js'
import { isOcrConfigured } from './autoOcr.js'
import { planWorkYear, type WorkYearPlan } from './workYearPlan.js'

const openai = new OpenAI({
  apiKey: config.secrets.openaikey,
  timeout: 60_000,
  maxRetries: 3,
})

export interface YearsSuggestion {
  start: number | null
  end: number | null
  confidence: 'high' | 'medium' | 'low'
  basis: string
}

export type YearsRecordKind = 'author' | 'idea' | 'work'

export type YearsFetcher = (
  kind: YearsRecordKind,
  name: string,
  person: boolean,
  context?: string
) => Promise<YearsSuggestion | null>

const yearOrNull = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) && n >= -10000 && n <= 2100
    ? n
    : null
}

export function normalizeYearsSuggestion(raw: unknown): YearsSuggestion | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const start = yearOrNull(r.start)
  const end = yearOrNull(r.end)
  if (start == null && end == null) return null
  if (start != null && end != null && start > end) return null
  const confidence =
    r.confidence === 'high' || r.confidence === 'medium' ? r.confidence : 'low'
  return {
    start,
    end,
    confidence,
    basis: typeof r.basis === 'string' ? r.basis.slice(0, 200) : '',
  }
}

export const fetchYearsFromAi: YearsFetcher = async (kind, name, person, context) => {
  const subject = kind === 'work'
    ? `the published work "${name}"${context ? ` by ${context}` : ''} (start = year first published or released, end = null)`
    : kind === 'author' || person
      ? `the person "${name}" (start = birth year, end = death year, end null if living)`
      : `the idea, movement, school, or period "${name}" (start = the year it originated, end = the year it ended as a distinct movement or period, end null if ongoing)`
  const completion = await openai.chat.completions.create({
    messages: [
      {
        role: 'user',
        content: [
          `Give the years for ${subject}.`,
          'Reply with one JSON object: {"start": int|null, "end": int|null, "confidence": "high"|"medium"|"low", "basis": "one short phrase"}.',
          'Years are integers, negative for BC (384 BC is -384).',
          'If this is not a specifically datable named person, idea, movement, or period, or you are not reasonably sure of a year, use null for it — never guess from a similar-sounding name.',
        ].join(' '),
      },
    ],
    model: 'gpt-4o-mini',
    response_format: { type: 'json_object' },
    max_tokens: 200,
  })
  try {
    return normalizeYearsSuggestion(
      JSON.parse(completion.choices[0]?.message.content ?? '')
    )
  } catch {
    return null
  }
}

const isMissing = (v: unknown) => v === undefined || v === null

export interface FillYearsOutcome {
  status: 'filled' | 'skipped'
  name?: string
  reason?: string
  fields?: Record<string, number>
  suggestion?: YearsSuggestion | null
  source?: string
  basis?: string
}

// Authors' life years are ordinary reference facts, so a medium
// suggestion may fill them. Ideas and works are far more often
// ambiguous (a generic word, a title shared by many books), so
// only a clear, high-confidence date is accepted for them.
const confidenceAccepted = (kind: YearsRecordKind, suggestion: YearsSuggestion) =>
  kind === 'author' ? suggestion.confidence !== 'low' : suggestion.confidence === 'high'

async function setFieldIfMissing(
  model: { updateOne: (filter: any, update: any) => Promise<any> },
  id: unknown,
  field: string,
  value: number
): Promise<boolean> {
  const result = await model.updateOne(
    { _id: id, $or: [{ [field]: { $exists: false } }, { [field]: null }] },
    { $set: { [field]: value } }
  )
  return Boolean(result?.modifiedCount)
}

async function markChecked(
  model: { updateOne: (filter: any, update: any) => Promise<any> },
  id: unknown,
  filled?: { source: string; basis: string } | null
) {
  const set: Record<string, unknown> = { yearsCheckedAt: new Date() }
  if (filled) {
    set.yearsSource = filled.source
    set.yearsBasis = filled.basis
  }
  await model.updateOne({ _id: id }, { $set: set })
}

export async function fillYearsForRecord(
  kind: YearsRecordKind,
  id: unknown,
  {
    fetcher = fetchYearsFromAi,
    force = false,
  }: { fetcher?: YearsFetcher; force?: boolean } = {}
): Promise<FillYearsOutcome> {
  let model: { updateOne: (filter: any, update: any) => Promise<any> }
  let record: any
  let name = ''
  let person = kind === 'author'
  let context: string | undefined
  let wanted: Array<{ field: string; from: 'start' | 'end'; current: unknown }> = []
  let workPlan: WorkYearPlan | null = null
  let earliestBirth: number | null = null

  if (kind === 'author') {
    model = Auth as any
    record = await Auth.findById(id).lean()
    if (!record?.name) return { status: 'skipped', reason: 'author not found' }
    name = record.name
    wanted = [
      { field: 'birth_year', from: 'start', current: record.birth_year },
      { field: 'death_year', from: 'end', current: record.death_year },
    ]
  } else if (kind === 'idea') {
    model = Idea as any
    record = await Idea.findById(id).lean()
    if (!record?.name) return { status: 'skipped', reason: 'idea not found' }
    name = record.name
    person = Boolean(record.person)
    wanted = [
      { field: 'start_year', from: 'start', current: record.start_year },
      { field: 'end_year', from: 'end', current: record.end_year },
    ]
  } else {
    model = Work as any
    record = await Work.findById(id)
      .populate('authors', 'name birth_year')
      .populate('editors', 'name birth_year')
      .populate('translators', 'name birth_year')
      .lean()
    if (!record?.name) return { status: 'skipped', reason: 'work not found' }
    const people = [...(record.authors ?? []), ...(record.editors ?? []), ...(record.translators ?? [])]
    const credited = people.map((a: any) => a?.name).filter(Boolean)
    context = credited.length ? credited.join(', ') : undefined
    const births = people
      .map((a: any) => a?.birth_year)
      .filter((y: unknown): y is number => typeof y === 'number')
    earliestBirth = births.length ? Math.min(...births) : null
    name = record.original_name && record.original_name !== record.name
      ? `${record.original_name} (${record.name})`
      : record.name
    wanted = [{ field: 'year', from: 'start', current: record.year }]
    if (isMissing(record.year)) {
      const article = await Article.findOne({ work: record._id })
        .select('publishedAt url canonicalUrl')
        .lean()
      workPlan = planWorkYear({
        url: record.url,
        outlet: record.outlet,
        creditedNames: credited,
        article,
      })
    }
  }

  if (wanted.every((w) => !isMissing(w.current))) {
    return { status: 'skipped', name, reason: 'years already present' }
  }

  // A dated source fills a work's year with no AI call, even if
  // an earlier check already stamped the record: publishedAt can
  // arrive after creation (backfill), and it outranks the stamp.
  if (workPlan?.action === 'fill') {
    if (!(await setFieldIfMissing(model, record._id, 'year', workPlan.year))) {
      return { status: 'skipped', name, reason: 'nothing new to fill' }
    }
    await markChecked(model, record._id, { source: workPlan.source, basis: workPlan.basis })
    return {
      status: 'filled',
      name,
      fields: { year: workPlan.year },
      source: workPlan.source,
      basis: workPlan.basis,
    }
  }
  // No dated source and not book-shaped: leave the year blank.
  // No checked stamp — an author, URL date, or publishedAt added
  // later should still get its chance on the next run.
  if (workPlan?.action === 'skip') {
    return { status: 'skipped', name, reason: workPlan.reason }
  }

  if (!force && record.yearsCheckedAt) {
    return { status: 'skipped', name, reason: 'already checked' }
  }

  let suggestion: YearsSuggestion | null
  try {
    suggestion = await fetcher(kind, name, person, context)
  } catch {
    // A transient failure must not stamp the record checked.
    return { status: 'skipped', name, reason: 'fetch failed' }
  }
  await markChecked(model, record._id)
  if (!suggestion) return { status: 'skipped', name, reason: 'no datable years', suggestion }
  if (!confidenceAccepted(kind, suggestion)) {
    return { status: 'skipped', name, reason: `${suggestion.confidence} confidence`, suggestion }
  }
  // Book-shaped is not proof: a work cannot be published in the
  // future, or before its earliest credited author was born.
  if (kind === 'work' && suggestion.start != null) {
    if (suggestion.start > new Date().getFullYear()) {
      return { status: 'skipped', name, reason: 'future year', suggestion }
    }
    if (earliestBirth !== null && suggestion.start < earliestBirth) {
      return { status: 'skipped', name, reason: 'before author birth', suggestion }
    }
  }

  const fields: Record<string, number> = {}
  for (const w of wanted) {
    const value = suggestion[w.from]
    if (!isMissing(w.current) || value == null) continue
    if (await setFieldIfMissing(model, record._id, w.field, value)) fields[w.field] = value
  }
  if (!Object.keys(fields).length) {
    return { status: 'skipped', name, reason: 'nothing new to fill', suggestion }
  }
  const basis = suggestion.basis || suggestion.confidence
  await markChecked(model, record._id, { source: 'ai', basis })
  return { status: 'filled', name, fields, suggestion, source: 'ai', basis }
}

// Deferred fill for newly created records: debounced per record
// (a work often gets its authors a request later, and they make
// its title datable), serialized so an import cannot burst calls,
// and unref'd so a pending fill never keeps the server alive.
const pendingFills = new Map<string, ReturnType<typeof setTimeout>>()
let fillQueue: Promise<unknown> = Promise.resolve()

export function scheduleYearsFill(
  kind: YearsRecordKind,
  id: unknown,
  { delayMs = 10_000, fetcher }: { delayMs?: number; fetcher?: YearsFetcher } = {}
): boolean {
  if (!id) return false
  if (!fetcher && (process.env.VITEST || !isOcrConfigured())) return false
  const key = `${kind}:${String(id)}`
  const existing = pendingFills.get(key)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(() => {
    pendingFills.delete(key)
    fillQueue = fillQueue
      .then(async () => {
        const outcome = await fillYearsForRecord(kind, id, { fetcher })
        if (outcome.status === 'filled') {
          console.log(
            `[years] ${kind} "${outcome.name}": ` +
              Object.entries(outcome.fields ?? {}).map(([k, v]) => `${k}=${v}`).join(', ')
          )
        }
      })
      .catch((e) => console.error('[years] deferred fill failed', e))
  }, delayMs)
  timer.unref?.()
  pendingFills.set(key, timer)
  return true
}

export const pendingYearsFillCount = () => pendingFills.size

const missingAny = (...fields: string[]) => ({
  $or: fields.flatMap((f) => [{ [f]: { $exists: false } }, { [f]: null }]),
})

export async function runFillYears({
  dryRun,
  log,
  fetcher,
}: {
  dryRun: boolean
  log: (line: string) => void
  fetcher?: YearsFetcher
}) {
  if (!dryRun && !fetcher && !isOcrConfigured()) {
    throw new Error('No OpenAI key configured (OPENAI_API_KEY)')
  }
  const [authors, ideas, works] = await Promise.all([
    Auth.find(missingAny('birth_year', 'death_year'), { name: 1 }).sort({ name: 1 }).lean(),
    Idea.find(missingAny('start_year', 'end_year'), { name: 1 }).sort({ name: 1 }).lean(),
    Work.find(missingAny('year'), { name: 1 }).sort({ name: 1 }).lean(),
  ])
  log(
    `${authors.length} authors, ${ideas.length} ideas, and ${works.length} works are missing a year; ` +
      `${dryRun ? 'would fill' : 'filling'} from dated sources first, model only where allowed (dry run makes no calls)`
  )
  if (dryRun) return { filled: 0, skipped: 0 }

  let filled = 0
  let skipped = 0
  const candidates: Array<[YearsRecordKind, unknown, string]> = [
    ...authors.map((r: any) => ['author', r._id, r.name] as [YearsRecordKind, unknown, string]),
    ...ideas.map((r: any) => ['idea', r._id, r.name] as [YearsRecordKind, unknown, string]),
    ...works.map((r: any) => ['work', r._id, r.name] as [YearsRecordKind, unknown, string]),
  ]
  for (const [kind, id, name] of candidates) {
    if (!name) continue
    // A maintenance run is an explicit ask, so it re-checks even
    // records the deferred jobs already stamped as checked.
    const outcome = await fillYearsForRecord(kind, id, { fetcher, force: true })
    if (outcome.status === 'filled') {
      filled++
      log(
        `${kind} "${outcome.name}": ${Object.entries(outcome.fields ?? {}).map(([k, v]) => `${k}=${v}`).join(', ')}` +
          ` (${outcome.source ?? ''}${outcome.basis ? `; ${outcome.basis}` : ''})`
      )
    } else {
      skipped++
      log(`${kind} "${outcome.name ?? name}": skipped (${outcome.reason ?? 'no datable years'})`)
    }
  }
  log(`Done: ${filled} filled, ${skipped} skipped`)
  return { filled, skipped }
}

