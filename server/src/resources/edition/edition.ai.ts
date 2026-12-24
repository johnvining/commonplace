import OpenAI from 'openai'
import config from '../../config/index.js'
import {
  chunk,
  dekFrom,
  validateAiAssessments,
  validateAiGroups,
  validateTranslations,
  SECTIONS,
  type AiAssessment,
  type AiGroup,
  type Cluster,
  type StoryTranslation,
  type TranslationInput,
} from './edition.pure.js'

// AI pass at edition build: group similar stories, assign each a
// fixed section, score long-term importance and vitriol (heated
// language; ranking penalizes it, settings-tunable). Same pattern
// as the rest of the server (fillYears/suggestions): OpenAI SDK,
// key from config.secrets.openaikey (OPENAI_API_KEY), gpt-4o-mini,
// JSON object response. No key, a failure, or a timeout never blocks
// the edition — the caller falls back to deterministic clustering
// and fallback scores, and the colophon notes grouping was basic.
//
// Prompts carry story title, dek, source/outlet, author, feed and
// word count, plus prior coverage and the reader's recent thumb
// comments (preference guidance for importance, capped).

export const EDITION_AI_MODEL = 'gpt-4o-mini'

export function isEditionAiConfigured(): boolean {
  return Boolean(config.secrets.openaikey)
}

let _openai: OpenAI | null = null
function openai(): OpenAI {
  if (!_openai) {
    _openai = new OpenAI({
      apiKey: config.secrets.openaikey,
      // No retry: a timed-out chunk retried just doubles the wait.
      // 60s cap, chunks run in parallel, pool capped upstream.
      timeout: 60_000,
      maxRetries: 0,
    })
  }
  return _openai
}

export interface AiStoryInput {
  id: string
  title: string
  dek: string
  source: string
  author: string | null
  wordCount: number
  clusterSize: number
}

export function aiInputForCluster(cluster: Cluster): AiStoryInput {
  const item = cluster.item
  return {
    id: item.id,
    title: item.title,
    dek: dekFrom(item.summary, item.markdown, 320),
    source: item.outlet ?? item.feedTitle,
    author: item.author,
    wordCount: item.wordCount,
    clusterSize: cluster.members.length,
  }
}

const PROMPT = [
  'You are the desk editor of a once-a-day newspaper built from RSS feeds and intake sources.',
  'For the stories below (JSON list), do these things:',
  '1. GROUP: group ONLY stories reporting the same specific event or development — the same happening, decision, announcement, death, verdict, or release, covered by more than one outlet. Same broad topic, same person, same country, same section, same outlet, or a shared word is NOT a group. Two essays on a theme are not a group, EXCEPT companion pieces from the same outlet on the same specific subject (same thinker, same work, same place) in the same issue — group those as related coverage, no disagreement line. A story and a different story about its subject are not a group. Most stories are singletons; when in doubt, leave a story ungrouped. A wrong group hides a story; a missed group costs nothing. For each group, only if the outlets frame that same event materially differently (different emphasis, blame, or interpretation — not just different wording), add a one-line "disagreement" naming the difference; otherwise omit it.',
  `2. SECTION: assign each story exactly one section from: ${SECTIONS.join(', ')}. Science belongs in Technology. Sports belongs in Arts and Culture. Technology is only computing, AI, devices, internet, and science/space subjects: a legal, immigration, court, election, or government story is Politics (US) or World (non-US) even when it mentions a company, a visa, data, or an app. Business is markets, companies-as-business, housing, insurance, consumer finance, economic forecasts, and the economy, even when it cites chips or AI as a cause; a central-bank or tax story driven by politics is Politics. World is ONLY non-US news: foreign politics, war, diplomacy, foreign government/court action — never culture, essays, history, science, business, or an artist obituary, wherever it happened. Arts and Culture includes artist/actor/singer obituaries and sports, except Green Bay Packers stories, which are Local, never Arts and Culture. Essays is reflective, historical, literary, or philosophical longform, not news, however opaque the headline. When a story fits two sections, file by its subject, not its outlet or the people in it. Never assign Weird as a section — weirdness is scored separately. Section is by topic only, after grouping: the outlet never decides. Local is ONLY stories whose subject is Madison, Wisconsin, or the Green Bay Packers, whatever the outlet; a local outlet's national or world story goes to its topic section, and a national outlet's Madison story is Local.`,
  '3. LONG-TERM IMPORTANCE: score each story 0-100 for whether it will still matter in a month or a year. Policy and law changes, scientific findings, structural economic or technological shifts, major works of culture, and turning points score high. Daily churn, incremental updates, routine announcements, and horse-race coverage score low. A sports score or game result is near the bottom unless it is a championship, a record, a retirement, or another lasting milestone. Packers stories are stricter still: score them 25 or below unless super important — a Super Bowl or championship-game appearance or win, a franchise-altering trade, signing, or departure, a head coach or general manager hired or fired, a star quarterback out for the season or retiring, or stadium, ownership, or league-altering news — and score only those 80 or above. Games, previews, recaps, ordinary injuries, quotes, standings, and the playoff race are routine Packers news, 25 or below, however dramatic the headline. Breaking news is not automatically important; ask what remains true and consequential later.',
  '4. VITRIOL: score each story 0-100 for heated, mocking, or contemptuous tone in the writing itself — irony and ridicule count, not just profanity or insult. Anchors: straight news reporting is 0-5 even about furious events. Dry or pointed opinion is 15-25. Mocking, ironic, snarky writing that calls things ridiculous or absurd, or dismisses opponents with loaded words (squabbles, nonsense, clownish), is 25-40. Angry, contemptuous, name-calling writing is 55-75. Outrage, insult, and ranting is 75-100. Judge the author\'s own voice; heated words quoted from a source count for less. A calm story about a furious event scores low; a smirking story about a calm event scores by its smirk.',
  '5. WEIRDNESS: score each story 0-100 for strangeness — how odd, incongruous, or delightful it is, entirely apart from importance. A bizarre animal incident or an absurd record scores high even though it matters little; a major policy story scores near 0 however important. This fills a small Weird section and never boosts normal ranking.',
  '6. NOVELTY: the input may include priorCoverage (topics/headlines from recent editions). Score each story 0-100 for how much is genuinely new compared with that prior coverage: a repeat or minor incremental update is low, a real development is high. With no matching prior coverage, score 100.',
  '7. INTERESTINGNESS: score each story 0-100 for how interesting it is to read — curiosity, delight, a sharp eye, an unusual subject or angle, beautiful or surprising material. This is the primary rank axis for style/culture pieces (Arts and Culture, Essays), which are NOT weighed by long-term importance: a wonderful essay on a minor subject scores high here and low on importance, and that is correct. Routine listings, celebrity churn, and press-release culture score low.',
  '8. READER PREFERENCE: the input may include preferenceComments — the reader\'s own short notes on why they thumbed past stories up or down. Use them only to nudge LONG-TERM IMPORTANCE (or INTERESTINGNESS for style/culture) for similar stories (a story matching a thumbs-up reason scores somewhat higher, matching a thumbs-down reason somewhat lower). They never change grouping, section, vitriol, or weirdness, and a clearly important story stays important.',
  'Also give each story a short topic label (2-5 words) and a rationale of at most 10 words covering the scores. Keep the reply compact.',
  'Reply with one JSON object only:',
  '{"groups":[{"ids":["<id>",...],"topic":"short label","disagreement":"one line, only when framing differs"}],',
  '"stories":[{"id":"<id>","section":"<section>","longTermImportance":0,"interestingness":0,"vitriol":0,"weirdness":0,"novelty":0,"rationale":"one line","topic":"short label"}]}',
  'Use only the ids given. Every story gets one entry in "stories".',
].join('\n')

export interface AiContext {
  /** Recent editions' topics/headlines, for novelty scoring. */
  priorCoverage: Array<{ topic: string | null; title: string; editionDate: string }>
  /** Reader's recent thumb comments, preference guidance. */
  preferenceComments?: Array<{
    value: 1 | -1
    comment: string
    title: string
  }>
}

export type AiFetcher = (
  inputs: AiStoryInput[],
  context?: AiContext
) => Promise<unknown>

const fetchFromAi: AiFetcher = async (inputs, context) => {
  const completion = await openai().chat.completions.create({
    messages: [
      { role: 'user', content: PROMPT },
      {
        role: 'user',
        content: JSON.stringify({
          stories: inputs,
          priorCoverage: (context?.priorCoverage ?? []).slice(0, 60),
          preferenceComments: (context?.preferenceComments ?? [])
            .slice(0, 20)
            .map((c) => ({
              thumb: c.value === 1 ? 'up' : 'down',
              comment: c.comment.slice(0, 200),
              story: c.title.slice(0, 120),
            })),
        }),
      },
    ],
    model: EDITION_AI_MODEL,
    response_format: { type: 'json_object' },
    max_tokens: 2600,
  })
  return JSON.parse(completion.choices[0]?.message.content ?? '')
}

export interface AiEditionResult {
  groups: AiGroup[]
  assessments: Map<string, AiAssessment>
  /** True only when AI ran successfully for every chunk. */
  aiUsed: boolean
}

/** One build-time pass, chunked. A failed chunk falls back for its
 *  stories only; aiUsed reports whether the whole paper got AI
 *  grouping (the colophon says "grouping was basic" otherwise). */
export async function analyzeClusters(
  clusters: Cluster[],
  fetcher: AiFetcher = fetchFromAi,
  context?: AiContext
): Promise<AiEditionResult> {
  const empty: AiEditionResult = {
    groups: [],
    assessments: new Map(),
    aiUsed: false,
  }
  if (!clusters.length) return { ...empty, aiUsed: isEditionAiConfigured() }
  if (fetcher === fetchFromAi && !isEditionAiConfigured()) return empty

  const groups: AiGroup[] = []
  const assessments = new Map<string, AiAssessment>()
  let allOk = true
  const parts = chunk(clusters)
  const started = Date.now()
  console.log(
    `[edition] AI grouping: ${clusters.length} candidates, ${parts.length} chunks`
  )
  // Bounded concurrency: sequential chunks made worst case
  // chunks x timeout; 6 at a time bounds it to a few minutes.
  let next = 0
  const worker = async () => {
    while (next < parts.length) {
      const index = next++
      const part = parts[index]
      const inputs = part.map(aiInputForCluster)
      const validIds = new Set(inputs.map((i) => i.id))
      const t = Date.now()
      try {
        const raw = (await fetcher(inputs, context)) as Record<
          string,
          unknown
        > | null
        if (!raw || typeof raw !== 'object') throw new Error('bad AI reply')
        groups.push(...validateAiGroups(raw.groups, validIds))
        for (const [id, assessment] of validateAiAssessments(
          raw.stories,
          validIds
        )) {
          assessments.set(id, assessment)
        }
        console.log(
          `[edition] AI chunk ${index + 1}/${parts.length} ok ${Date.now() - t}ms`
        )
      } catch (e) {
        allOk = false
        console.error(
          `[edition] AI chunk ${index + 1}/${parts.length} failed ${Date.now() - t}ms, using basic`,
          e
        )
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(6, parts.length) }, worker)
  )
  console.log(
    `[edition] AI grouping done in ${Date.now() - started}ms, aiUsed=${allOk}`
  )
  return { groups, assessments, aiUsed: allOk }
}

// --- translation ------------------------------------------------------
// Display only: title + dek of stories that made the paper, from
// feeds whose translate toggle is on. Reading stays in the
// original. One batched call per 20 stories, same model/key;
// failure leaves the original headline standing, never blocks.

export type TranslateFetcher = (
  inputs: TranslationInput[]
) => Promise<unknown>

const fetchTranslation: TranslateFetcher = async (inputs) => {
  const completion = await openai().chat.completions.create({
    messages: [
      {
        role: 'user',
        content: [
          'Translate each newspaper headline and dek into English.',
          'Faithful and plain: keep proper names, do not add or',
          'explain anything, keep the dek about the same length.',
          'Reply with one JSON object only:',
          '{"translations":[{"id":"<id>","title":"...","dek":"..."}]}',
          'Use only the ids given.',
        ].join(' '),
      },
      { role: 'user', content: JSON.stringify({ stories: inputs }) },
    ],
    model: EDITION_AI_MODEL,
    response_format: { type: 'json_object' },
    max_tokens: 2600,
  })
  return JSON.parse(completion.choices[0]?.message.content ?? '')
}

export async function translateStories(
  inputs: TranslationInput[],
  fetcher: TranslateFetcher = fetchTranslation
): Promise<Map<string, StoryTranslation>> {
  const out = new Map<string, StoryTranslation>()
  if (!inputs.length) return out
  if (fetcher === fetchTranslation && !isEditionAiConfigured()) return out
  for (const part of chunk(inputs)) {
    const validIds = new Set(part.map((i) => i.id))
    try {
      const raw = await fetcher(part)
      for (const [id, t] of validateTranslations(raw, validIds)) {
        out.set(id, t)
      }
    } catch (e) {
      console.error('[edition] translation chunk failed, originals stand', e)
    }
  }
  console.log(
    `[edition] translated ${out.size}/${inputs.length} displayed stories`
  )
  return out
}
