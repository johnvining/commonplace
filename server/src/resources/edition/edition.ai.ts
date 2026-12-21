import OpenAI from 'openai'
import config from '../../config/index.js'
import {
  chunk,
  dekFrom,
  validateAiAssessments,
  validateAiGroups,
  SECTIONS,
  type AiAssessment,
  type AiGroup,
  type Cluster,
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
// Prompts carry only story title, dek, source/outlet, author, feed
// folder, and word count. Nothing about the reader.

export const EDITION_AI_MODEL = 'gpt-4o-mini'

export function isEditionAiConfigured(): boolean {
  return Boolean(config.secrets.openaikey)
}

let _openai: OpenAI | null = null
function openai(): OpenAI {
  if (!_openai) {
    _openai = new OpenAI({
      apiKey: config.secrets.openaikey,
      // A daily build can wait a little, not forever: one retry,
      // 45s cap per chunk, then deterministic fallback publishes.
      timeout: 45_000,
      maxRetries: 1,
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
  folder: string | null
  wordCount: number
  clusterSize: number
}

export function aiInputForCluster(cluster: Cluster): AiStoryInput {
  const item = cluster.item
  return {
    id: item.id,
    title: item.title,
    dek: dekFrom(item.summary, item.markdown, 220),
    source: item.outlet ?? item.feedTitle,
    author: item.author,
    folder: item.folder,
    wordCount: item.wordCount,
    clusterSize: cluster.members.length,
  }
}

const PROMPT = [
  'You are the desk editor of a once-a-day newspaper built from RSS feeds.',
  'For the stories below (JSON list), do four things:',
  '1. GROUP: put stories about the same event or the same specific topic into one group — including different angles a newspaper would run as one story with related links. Do not group merely because stories share a broad subject. Singletons stay ungrouped.',
  `2. SECTION: assign each story exactly one section from: ${SECTIONS.join(', ')}. The feed folder is a hint, not a rule.`,
  '3. LONG-TERM IMPORTANCE: score each story 0-100 for whether it will still matter in a month or a year. Policy and law changes, scientific findings, structural economic or technological shifts, major works of culture, and turning points score high. Daily churn, incremental updates, routine announcements, and horse-race coverage score low. A sports score or game result is near the bottom unless it is a championship, a record, a retirement, or another lasting milestone. Breaking news is not automatically important; ask what remains true and consequential later.',
  '4. VITRIOL: score each story 0-100 for heated, vitriolic language — the tone of the writing itself, not how important or contentious the topic is. Measured, neutral reporting is near 0. Pointed or opinionated writing is around 30. Angry, contemptuous, or loaded language (insults, name-calling, outrage framing) is 60 or more. A rant is 90 or more. Judge the author\'s own voice; heated words quoted from a source count for less than the author using them. A calm story about a furious event scores low.',
  'Also give each story a short topic label (2-5 words) and a one-line rationale covering both scores.',
  'Reply with one JSON object only:',
  '{"groups":[{"ids":["<id>",...],"topic":"short label"}],',
  '"stories":[{"id":"<id>","section":"<section>","longTermImportance":0,"vitriol":0,"rationale":"one line","topic":"short label"}]}',
  'Use only the ids given. Every story gets one entry in "stories".',
].join('\n')

export type AiFetcher = (inputs: AiStoryInput[]) => Promise<unknown>

const fetchFromAi: AiFetcher = async (inputs) => {
  const completion = await openai().chat.completions.create({
    messages: [
      { role: 'user', content: PROMPT },
      { role: 'user', content: JSON.stringify(inputs) },
    ],
    model: EDITION_AI_MODEL,
    response_format: { type: 'json_object' },
    max_tokens: 4000,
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
  fetcher: AiFetcher = fetchFromAi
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
  for (const part of chunk(clusters)) {
    const inputs = part.map(aiInputForCluster)
    const validIds = new Set(inputs.map((i) => i.id))
    try {
      const raw = (await fetcher(inputs)) as Record<string, unknown> | null
      if (!raw || typeof raw !== 'object') throw new Error('bad AI reply')
      groups.push(...validateAiGroups(raw.groups, validIds))
      for (const [id, assessment] of validateAiAssessments(
        raw.stories,
        validIds
      )) {
        assessments.set(id, assessment)
      }
    } catch (e) {
      allOk = false
      console.error('[edition] AI grouping chunk failed, using basic', e)
    }
  }
  return { groups, assessments, aiUsed: allOk }
}
