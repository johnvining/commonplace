import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import { markdownToPlainText } from './articleFetch.js'

// Article listening (read-later TTS). Port of the Dec 15 2026 standalone
// demo (~/workspace/read-later-tts/demo/demo.py): normalize -> chunk on
// sentence boundaries -> synthesize per chunk with character alignment ->
// stitch audio -> merge alignment into word timings -> cache per article.
//
// Provider: ElevenLabs with-timestamps endpoint. The API key comes from
// the server environment only (ELEVENLABS_API_KEY); it is never stored in
// the database, logged, or sent anywhere but api.elevenlabs.io. With no
// key (or TTS_MOCK=1) renders are MOCK: placeholder tone blips timed to
// reading speed with synthetic alignment, clearly labelled as mock in
// the status payload and both UIs. Everything else — chunking,
// stitching, caching, highlighting, seeking — is the real pipeline, so
// going live is only setting the env var and restarting the server.

export const DEFAULT_VOICE_ID = '21m00Tcm4TlvDq8ikWAM' // Rachel, premade placeholder
export const DEFAULT_MODEL_ID = 'eleven_v4_turbo'
export const DEFAULT_OUTPUT_FORMAT = 'pcm_22050'
export const CHUNK_CHARS = 9000
// First chunk is small so progressive playback can start after
// ~1,500 chars render (~10-15s live, estimated) instead of waiting
// for a full 9k chunk. Later chunks stay at CHUNK_CHARS.
export const FIRST_CHUNK_CHARS = 1500

// $ per 1k chars, list prices from the Dec 15 2026 research report.
const PRICE_PER_1K: Record<string, number> = {
  eleven_v4_turbo: 0.04,
  eleven_v4: 0.08,
  eleven_multilingual_v2: 0.08,
  eleven_flash_v2_5: 0.04,
}

export type ElevenLabsNormalization = 'auto' | 'on' | 'off'

// Alignment payload version. v2 (Dec 15 2026) adds spokenText,
// imageDescriptionRanges, and per-word imageDescription flags, and
// renders with ElevenLabs normalization off by default. The version
// is part of the cache key and chunk hash, so a pre-v2 ready render
// re-renders once on the next manual Listen instead of serving an
// old payload (or old-normalization audio) as new. Auto-prepare is
// off in prod, so nothing re-bills in the background.
export const TTS_ALIGNMENT_VERSION = 2

// Random voice per article, matched to the writer's gender when it
// can be inferred from the byline/author names. Selection is seeded
// by the article id, so it looks random across articles but is
// stable for one article across replays, retries, and restarts;
// the chosen voice is also persisted on the article (tts.voiceId /
// voiceName / authorGender / voiceBasis) at render time. Existing
// ready audio keeps its voice: the render path reuses the stored
// voiceId, so shipping this never re-renders (or re-bills) audio
// that already exists. ELEVENLABS_VOICE_ID, when set, pins one
// voice for every article (the old behaviour, for A/B tests).
// TTS_VOICES_MALE / TTS_VOICES_FEMALE override the pools:
// comma-separated voice ids, optionally "id:Name:Age". Age matching:
// when the first author on the work has a birth year on record, the
// voice age band matches the author's age at publication (else at
// death, else now), capped to 18-70 so deceased authors do not get
// a centuries-old voice; with no birth year the age is random
// (seeded, like the rest of the pick). All chunks of an article use
// the one persisted voice — chunk renders never re-pick.
export interface TtsVoice {
  id: string
  name: string
  // Approximate perceived age of the voice, for age matching.
  age: number
}

export const TTS_VOICES_MALE: TtsVoice[] = [
  { id: 'bIHbv24MWmeRgasZH58o', name: 'Will', age: 25 },
  { id: 'TX3LPaxmHKxFdv7VOQHJ', name: 'Liam', age: 25 },
  { id: 'TxGEqnHWrfWFTfGW9XjX', name: 'Josh', age: 28 },
  { id: 'yoZ06aMxZJJ28mfd3POQ', name: 'Sam', age: 30 },
  { id: 'ErXwobaYiN019PkySvjV', name: 'Antoni', age: 32 },
  { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam', age: 35 },
  { id: 'onwK4e9ZLuTAKqWW03F9', name: 'Daniel', age: 40 },
  { id: 'VR6AewLTigWG4xSOukaG', name: 'Arnold', age: 45 },
  { id: 'N2lVS1w4EtoT3dr4eOWO', name: 'Callum', age: 45 },
  { id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George', age: 50 },
  { id: 'CwhRBWXzGAHq8TQ4Fs17', name: 'Roger', age: 55 },
  { id: 'pqHfZKP75CvOlQylNhV4', name: 'Bill', age: 65 },
]

export const TTS_VOICES_FEMALE: TtsVoice[] = [
  { id: 'MF3mGyEYCl7XYWbV9V6O', name: 'Elli', age: 25 },
  { id: 'jsCqWAovK2LkecY7zXl4', name: 'Freya', age: 25 },
  { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Bella', age: 28 },
  { id: 'cgSgspJ2msm6clMCkdW9', name: 'Jessica', age: 28 },
  { id: 'XB0fDUnXU5powFXDhCwa', name: 'Charlotte', age: 30 },
  { id: 'pFZP5JQG7iQjIQuC4Bku', name: 'Lily', age: 30 },
  { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel', age: 32 },
  { id: 'AZnzlk1XvdvUeBnXmlld', name: 'Domi', age: 35 },
  { id: 'XrExE9yKIg1WjnnlVkGX', name: 'Matilda', age: 45 },
  { id: 'ThT5KcBeYPX3keUQqHPh', name: 'Dorothy', age: 55 },
  { id: 'Xb7hH8MSUJpSbSDYk0k2', name: 'Alice', age: 60 },
]

export type AuthorGender = 'male' | 'female' | 'unknown'

export interface TtsVoiceChoice {
  voiceId: string
  voiceName: string
  voiceAge: number | null
  authorGender: AuthorGender
  // Why this pool: 'author-name' | 'unknown-author' | 'pinned-env'
  // | 'stored'.
  basis: string
  // Target author age the voice was matched to, and why:
  // 'author-age-publication' | 'author-age-at-death' |
  // 'author-age-current' | 'random-age' | 'pinned-env' | 'stored'.
  authorAge: number | null
  ageBasis: string
}

export interface TtsAuthorAgeInput {
  birthYear?: number | null
  deathYear?: number | null
  publicationYear?: number | null
  currentYear?: number
}

function parseVoicePool(
  value: string | undefined,
  fallback: TtsVoice[]
): TtsVoice[] {
  const voices = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [id, name, age] = entry.split(':')
      const parsedAge = Number(age)
      return {
        id: id.trim(),
        name: name?.trim() || id.trim(),
        age: Number.isFinite(parsedAge) && parsedAge > 0 ? parsedAge : 35,
      }
    })
    .filter((v) => v.id)
  return voices.length ? voices : fallback
}

export function ttsVoicePools(env: NodeJS.ProcessEnv = process.env) {
  return {
    male: parseVoicePool(env.TTS_VOICES_MALE, TTS_VOICES_MALE),
    female: parseVoicePool(env.TTS_VOICES_FEMALE, TTS_VOICES_FEMALE),
  }
}

// Conservative first-name lists: only names strongly gendered in
// common English-language bylines. Anything else — initials,
// unisex names, unlisted names — is 'unknown' and draws from the
// combined pool rather than guessing wrong.
const MALE_FIRST_NAMES = new Set(
  (
    'james john robert michael william david richard joseph thomas charles daniel matthew anthony donald mark paul steven andrew kenneth kevin brian george timothy ronald edward jeffrey ryan jacob gary nicholas eric jonathan stephen larry justin scott frank brandon benjamin samuel gregory alexander patrick jack dennis jerry tyler aaron jose adam nathan henry douglas zachary kyle noah ethan jeremy walter keith christian roger terry austin sean gerald harold bryan billy bruce gabriel logan alan juan albert willie philip randy roy eugene russell elijah louis bobby johnny bradley ernest saul norman gore truman ralph langston claude fyodor leo anton ivan marcel victor oscar bram edgar herman nathaniel theodore ezra hugh ian jared jason javier jay jeff jeremiah jerome jerrold jesse jesus jethro'
  ).split(' ')
)

const FEMALE_FIRST_NAMES = new Set(
  (
    'mary patricia jennifer linda elizabeth barbara susan jessica sarah karen nancy lisa betty margaret sandra ashley kimberly emily michelle amanda melissa deborah stephanie rebecca sharon laura cynthia kathleen amy angela shirley anna brenda pamela emma nicole helen samantha katherine christine debra rachel carolyn catherine janet ruth maria olivia heather diane julie joyce victoria kelly christina lauren joan evelyn judith andrea hannah megan cheryl jacqueline martha madison teresa gloria sara janice grace julia judy theresa rose beverly denise marilyn amber danielle abigail brittany diana natalie sophia alexis lori kayla alice virginia sylvia simone doris iris muriel flannery eudora willa edith gertrude marianne adrienne audre toni maya zora nella pearl harriet louisa charlotte anne jane agatha agnes aileen aimee aisha akiko alana alba albertina alberta albina'
  ).split(' ')
)

function firstNameOf(authorName: string): string | null {
  let name = authorName.trim()
  if (!name) return null
  // "Last, First" bylines.
  if (name.includes(',')) {
    const after = name.split(',').slice(1).join(' ').trim()
    if (after) name = after
  }
  name = name.replace(/^(by|dr\.?|prof\.?|mr\.?|mrs\.?|ms\.?|miss)\s+/i, '')
  const token = name.split(/[\s.]+/).filter(Boolean)[0]
  if (!token || token.length < 2) return null
  return token
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z'-]/g, '')
}

export function inferAuthorGender(
  authorNames: Array<string | null | undefined>
): { gender: AuthorGender; basis: string } {
  // First author on the work decides; a byline's first name likewise.
  for (const authorName of authorNames) {
    if (!authorName) continue
    const firstPart = authorName.split(/\s+(?:and|&)\s+/i)[0]
    const first = firstNameOf(firstPart)
    if (!first) continue
    if (MALE_FIRST_NAMES.has(first)) {
      return { gender: 'male', basis: 'author-name' }
    }
    if (FEMALE_FIRST_NAMES.has(first)) {
      return { gender: 'female', basis: 'author-name' }
    }
    return { gender: 'unknown', basis: 'unknown-author' }
  }
  return { gender: 'unknown', basis: 'unknown-author' }
}

// Target voice age for an author, or null for a random age.
export function authorTargetAge(
  input: TtsAuthorAgeInput
): { age: number; basis: string } | null {
  const birth = input.birthYear
  if (!birth || !Number.isFinite(birth) || birth < 1) return null
  const currentYear = input.currentYear ?? new Date().getFullYear()
  const death = input.deathYear && input.deathYear >= birth ? input.deathYear : null
  const published = input.publicationYear
  let referenceYear: number
  let basis: string
  if (
    published &&
    published >= birth &&
    published <= currentYear &&
    (!death || published <= death)
  ) {
    referenceYear = published
    basis = 'author-age-publication'
  } else if (death) {
    referenceYear = death
    basis = 'author-age-at-death'
  } else {
    referenceYear = currentYear
    basis = 'author-age-current'
  }
  const age = Math.min(70, Math.max(18, referenceYear - birth))
  return { age, basis }
}

// Pick the voice for one article. `seed` is the article id: the
// hash makes the pick look random across articles while staying
// identical for the same article on every call.
export function selectTtsVoice(
  seed: string,
  authorNames: Array<string | null | undefined>,
  env: NodeJS.ProcessEnv = process.env,
  ageInput: TtsAuthorAgeInput = {}
): TtsVoiceChoice {
  const { gender, basis } = inferAuthorGender(authorNames)
  const target = authorTargetAge(ageInput)
  const pinned = env.ELEVENLABS_VOICE_ID?.trim()
  if (pinned) {
    const pools = ttsVoicePools(env)
    const known = [...pools.male, ...pools.female].find((v) => v.id === pinned)
    return {
      voiceId: pinned,
      voiceName: known?.name ?? pinned,
      voiceAge: known?.age ?? null,
      authorGender: gender,
      basis: 'pinned-env',
      authorAge: target?.age ?? null,
      ageBasis: 'pinned-env',
    }
  }
  const pools = ttsVoicePools(env)
  const pool =
    gender === 'male'
      ? pools.male
      : gender === 'female'
        ? pools.female
        : [...pools.male, ...pools.female]
  const hash = createHash('sha256').update(`tts-voice:${seed}`).digest()
  // With a target age, pick (seeded) among the closest-aged voices
  // in the pool; without one, any voice in the pool — random age.
  const candidates = target
    ? [...pool]
        .sort(
          (a, b) =>
            Math.abs(a.age - target.age) - Math.abs(b.age - target.age)
        )
        .slice(0, Math.min(3, pool.length))
    : pool
  const voice = candidates[hash.readUInt32BE(0) % candidates.length]
  return {
    voiceId: voice.id,
    voiceName: voice.name,
    voiceAge: voice.age,
    authorGender: gender,
    basis,
    authorAge: target?.age ?? null,
    ageBasis: target?.basis ?? 'random-age',
  }
}

// Spoken intro for newly generated audio: author and publishing
// date, only what is on record — never a guessed date. Year-only
// when only a year is known. Returns null when neither is known.
export function ttsIntroText(input: {
  authorName?: string | null
  publishedAt?: Date | string | null
  publicationYear?: number | null
}): string | null {
  const author = input.authorName
    ?.trim()
    .replace(/^by\s+/i, '')
    .replace(/[.,;:]+$/, '')
  const authorPart =
    author && author.length <= 80 ? `By ${author}` : null
  let datePart: string | null = null
  const published = input.publishedAt ? new Date(input.publishedAt) : null
  if (published && !Number.isNaN(published.getTime())) {
    const month = published.toLocaleString('en-US', {
      month: 'long',
      timeZone: 'UTC',
    })
    datePart = `published ${month} ${published.getUTCDate()}, ${published.getUTCFullYear()}`
  } else if (
    input.publicationYear &&
    input.publicationYear >= 1000 &&
    input.publicationYear <= 2100
  ) {
    datePart = `published in ${input.publicationYear}`
  }
  if (authorPart && datePart) return `${authorPart}, ${datePart}.`
  if (authorPart) return `${authorPart}.`
  if (datePart) return `${datePart[0].toUpperCase()}${datePart.slice(1)}.`
  return null
}

export function ttsVoiceName(
  voiceId: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (!voiceId) return null
  const pools = ttsVoicePools(env)
  return [...pools.male, ...pools.female].find((v) => v.id === voiceId)?.name ?? null
}

export interface TtsConfig {
  apiKey: string | null
  voiceId: string
  modelId: string
  outputFormat: string
  mock: boolean
  cacheDir: string
  // apply_text_normalization sent to ElevenLabs. The server already
  // normalizes (normalizeForSpeech), so a second ElevenLabs pass is
  // one more source of word drift: default 'off' (Dec 15 2026, for
  // John's ear test). TTS_ELEVENLABS_NORMALIZE=auto (or on/1) in
  // the server env re-enables it; restart the server to flip.
  elevenLabsNormalize: ElevenLabsNormalization
}

export function elevenLabsNormalization(
  env: NodeJS.ProcessEnv = process.env
): ElevenLabsNormalization {
  const value = env.TTS_ELEVENLABS_NORMALIZE?.trim().toLowerCase()
  if (value === 'auto') return 'auto'
  if (value === 'on' || value === '1' || value === 'true' || value === 'yes') {
    return 'on'
  }
  return 'off'
}

export function ttsConfig(env: NodeJS.ProcessEnv = process.env): TtsConfig {
  const apiKey = env.ELEVENLABS_API_KEY?.trim() || null
  return {
    apiKey,
    voiceId: env.ELEVENLABS_VOICE_ID?.trim() || DEFAULT_VOICE_ID,
    modelId: env.ELEVENLABS_MODEL_ID?.trim() || DEFAULT_MODEL_ID,
    outputFormat: env.ELEVENLABS_OUTPUT_FORMAT?.trim() || DEFAULT_OUTPUT_FORMAT,
    // No key means mock. TTS_MOCK=1 forces mock even with a key, so a
    // trial instance can never bill by accident.
    mock: !apiKey || env.TTS_MOCK === '1',
    // Survives container rebuilds when this is a mounted volume (see
    // docker-compose.yml tts-cache). Default sits next to image-store.
    cacheDir: env.TTS_CACHE_DIR?.trim() || path.join(process.cwd(), 'tts-cache'),
    elevenLabsNormalize: elevenLabsNormalization(env),
  }
}

export interface TtsWord {
  w: string
  start: number
  end: number
  // Character offsets into the normalized spoken text (see
  // spokenTextForArticle), so a client can map a word back to the
  // text it rendered. Normalized words (expanded numbers etc.) may
  // not appear verbatim in the article body; clients skip those.
  charStart: number
  charEnd: number
  // True when the word came from a vision-LLM image description
  // ("Image: ..."), which is not in the article body. Clients must
  // not highlight these or let them re-lock the highlight walk.
  // Absent on body words and on pre-v2 cached payloads.
  imageDescription?: boolean
}

export interface TtsCharRange {
  charStart: number
  charEnd: number
}

export interface TtsAlignment {
  // Payload version (TTS_ALIGNMENT_VERSION). Absent on pre-v2 cache.
  version: number
  duration: number
  mock: boolean
  // Exact text synthesized: the chunk texts joined with a single
  // space. Word charStart/charEnd and imageDescriptionRanges index
  // into this string, so any highlight drift is debuggable from
  // the payload alone.
  spokenText: string
  // Char ranges of the image-description paragraphs in spokenText,
  // in spoken order. Empty when the article had no descriptions.
  imageDescriptionRanges: TtsCharRange[]
  words: TtsWord[]
}

export interface TtsRenderResult {
  audio: Buffer
  audioFile: string
  contentType: string
  alignment: TtsAlignment
  chars: number
  chunks: number
  durationSeconds: number
  estCostUsd: number
  mock: boolean
  modelId: string | null
  voiceId: string | null
  outputFormat: string
  cacheKey: string
}

// One rendered chunk, playable on its own while later chunks are
// still rendering (progressive playback). startSeconds is its offset
// in the full article audio; words in the per-chunk alignment file
// are relative to the chunk start (time and char offsets), so they
// can be re-globalized if an earlier chunk is re-rendered.
export interface TtsChunkInfo {
  index: number
  chars: number
  charStart: number
  startSeconds: number
  durationSeconds: number
}

export interface TtsChunkRender {
  info: TtsChunkInfo
  audio: Buffer
  // Full-article coordinate text + image ranges (see TtsAlignment),
  // carried so partial alignment can echo them while rendering.
  spokenText: string
  imageDescriptionRanges: TtsCharRange[]
  // Word timings relative to this chunk (start/end seconds from the
  // chunk start, charStart/charEnd from the chunk text start).
  words: TtsWord[]
  reused: boolean
}

// ---------------------------------------------------------------- text

const ONES = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight',
  'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen',
  'sixteen', 'seventeen', 'eighteen', 'nineteen',
]
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

export function numberToWords(n: number): string {
  if (!Number.isFinite(n)) return String(n)
  if (n < 0) return 'minus ' + numberToWords(-n)
  if (n < 20) return ONES[n]
  if (n < 100) {
    const rest = n % 10
    return TENS[Math.floor(n / 10)] + (rest ? '-' + ONES[rest] : '')
  }
  if (n < 1000) {
    const rest = n % 100
    return ONES[Math.floor(n / 100)] + ' hundred' + (rest ? ' ' + numberToWords(rest) : '')
  }
  const scales: Array<[number, string]> = [
    [1_000_000_000, 'billion'],
    [1_000_000, 'million'],
    [1_000, 'thousand'],
  ]
  for (const [value, name] of scales) {
    if (n >= value) {
      const rest = n % value
      return (
        numberToWords(Math.floor(n / value)) +
        ' ' +
        name +
        (rest ? ' ' + numberToWords(rest) : '')
      )
    }
  }
  return String(n)
}

function yearToWords(year: number): string {
  if (year >= 2000 && year < 2010) return 'two thousand' + (year % 100 ? ' ' + ONES[year % 100] : '')
  if (year >= 2010 && year < 2100) return 'twenty ' + numberToWords(year % 100)
  if (year >= 1100 && year < 2000) {
    const rest = year % 100
    return numberToWords(Math.floor(year / 100)) + (rest ? ' ' + (rest < 10 ? 'oh ' + ONES[rest] : numberToWords(rest)) : ' hundred')
  }
  return numberToWords(year)
}

const MONTHS: Record<string, string> = {
  jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May',
  jun: 'June', jul: 'July', aug: 'August', sep: 'September', sept: 'September',
  oct: 'October', nov: 'November', dec: 'December',
  january: 'January', february: 'February', march: 'March', april: 'April',
  june: 'June', july: 'July', august: 'August', september: 'September',
  october: 'October', november: 'November', december: 'December',
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December',
]

const ORDINALS: Record<string, string> = {
  one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth',
  nine: 'ninth', twelve: 'twelfth',
}
function ordinalWords(n: number): string {
  const words = numberToWords(n)
  const parts = words.split(/([\s-])/)
  const last = parts[parts.length - 1]
  if (ORDINALS[last]) parts[parts.length - 1] = ORDINALS[last]
  else if (last.endsWith('y')) parts[parts.length - 1] = last.slice(0, -1) + 'ieth'
  else parts[parts.length - 1] = last + 'th'
  return parts.join('')
}

const ABBREVIATIONS: Array<[RegExp, string]> = [
  [/\bDr\./g, 'Doctor'],
  [/\bMr\./g, 'Mister'],
  [/\bMrs\./g, 'Missus'],
  [/\bMs\./g, 'Miss'],
  [/\bProf\./g, 'Professor'],
  [/\bSt\./g, 'Saint'],
  [/\bvs\./gi, 'versus'],
  [/\betc\./gi, 'etcetera'],
  [/\be\.g\./gi, 'for example'],
  [/\bi\.e\./gi, 'that is'],
  [/\bapprox\./gi, 'approximately'],
  [/\bFig\./g, 'Figure'],
  [/\bNo\.\s*(?=\d)/g, 'number '],
  [/\bU\.S\.A?\./g, 'U S'],
  [/\bU\.K\./g, 'U K'],
  [/\bD\.C\./g, 'D C'],
]

// Spoken form of plain text: expand what a voice would otherwise
// misread. Doing it here keeps mock and live renders aligned to
// the same text (and the alignment offsets meaningful to clients);
// ElevenLabs normalization is off by default so it cannot drift
// the words a second time (see TtsConfig.elevenLabsNormalize).
export function normalizeForSpeech(text: string): string {
  let out = text.replace(/\r\n/g, '\n')
  // Linked-image leftovers [](url) / [][ref] are bracket noise.
  out = out.replace(/\[\]\([^)]*\)/g, ' ')
  out = out.replace(/\[\]\[[^\]]*\]/g, ' ')
  // Bare URLs and emails are not speakable prose.
  out = out.replace(/https?:\/\/\S+/g, ' ')
  out = out.replace(/\bwww\.\S+/g, ' ')
  out = out.replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, ' ')
  for (const [pattern, replacement] of ABBREVIATIONS) {
    out = out.replace(pattern, replacement)
  }
  // Dates: December 15, 2026 / Dec. 15 2026
  out = out.replace(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g,
    (_m, month: string, day: string, year: string) =>
      `${MONTHS[month.toLowerCase()]} ${ordinalWords(Number(day))}, ${yearToWords(Number(year))}`
  )
  // Dates: 12/15/2026 (US order, matching the rest of the app)
  out = out.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (_m, m: string, d: string, y: string) => {
    const month = MONTH_NAMES[Number(m) - 1]
    return month ? `${month} ${ordinalWords(Number(d))}, ${yearToWords(Number(y))}` : _m
  })
  // Currency: $1,200.50 / $5 / $2.5 million
  out = out.replace(
    /\$([\d,]+(?:\.\d+)?)\s*(million|billion|thousand)?\b/gi,
    (_m, amount: string, scale?: string) => {
      const value = Number(amount.replace(/,/g, ''))
      if (scale) return `${decimalToWords(amount)} ${scale.toLowerCase()} dollars`
      const dollars = Math.floor(value)
      const cents = Math.round((value - dollars) * 100)
      let spoken = `${numberToWords(dollars)} ${dollars === 1 ? 'dollar' : 'dollars'}`
      if (cents) spoken += ` and ${numberToWords(cents)} ${cents === 1 ? 'cent' : 'cents'}`
      return spoken
    }
  )
  // Percent: 12.5%
  out = out.replace(/([\d,]+(?:\.\d+)?)\s*%/g, (_m, amount: string) =>
    `${decimalToWords(amount)} percent`
  )
  // Standalone years read as years, not quantities.
  out = out.replace(/\b(1[1-9]\d\d|20\d\d)\b/g, (m) => yearToWords(Number(m)))
  // Remaining numbers (comma-grouped, decimals, plain integers).
  out = out.replace(/\b\d[\d,]*(?:\.\d+)?\b/g, (m) => decimalToWords(m))
  out = out.replace(/[ \t]+/g, ' ')
  out = out.replace(/\n{3,}/g, '\n\n')
  // Tidy spaces left where URLs/emails were removed.
  out = out.replace(/ +([.,!?;:])/g, '$1')
  return out.trim()
}

function decimalToWords(amount: string): string {
  const clean = amount.replace(/,/g, '')
  if (!clean.includes('.')) return numberToWords(Number(clean))
  const [whole, fraction] = clean.split('.')
  const digits = fraction.split('').map((d) => ONES[Number(d)]).join(' ')
  return `${numberToWords(Number(whole))} point ${digits}`
}

// ---------------------------------------------------- image descriptions
// Images in the article text are described by a vision LLM on manual
// Listen/Prepare only (see utils/ttsImages.ts) and spoken at the
// image's position, so listening does not silently skip charts and
// photos. Extraction and spoken-text insertion are pure here; the
// fetching/LLM/cache work lives in ttsImages.ts.

export const MAX_TTS_IMAGES = 20

export interface ArticleImage {
  url: string
  alt: string
  // Markdown block (blank-line separated) the image sits in; the
  // description paragraph is inserted after that block's text.
  blockIndex: number
  // Alt text plus nearby caption/block text, for the LLM prompt.
  context: string
}

const SKIP_IMAGE_URL =
  /pixel|spacer|tracking|beacon|favicon|\/open\?|open\.substack|\.(svg|ico)(\?|#|$)/i

function markdownBlocks(md: string): string[] {
  return md
    .replace(/```[^\n]*\n([\s\S]*?)\n```/g, '\n\n$1\n\n')
    .split(/\n\s*\n/)
}

// Content images in markdown order: ![alt](url), linked
// [![alt](url)](link), and raw <img> tags. Deduped by URL (first
// position wins), capped, tracking/decorative forms skipped.
export function extractArticleImages(
  markdown: string,
  max: number = MAX_TTS_IMAGES
): ArticleImage[] {
  const blocks = markdownBlocks(markdown ?? '')
  const seen = new Set<string>()
  const images: ArticleImage[] = []
  const push = (url: string, alt: string, blockIndex: number) => {
    const cleanUrl = url.trim().replace(/^<|>$/g, '')
    if (
      !cleanUrl ||
      seen.has(cleanUrl) ||
      images.length >= max ||
      !/^https?:\/\//i.test(cleanUrl) ||
      SKIP_IMAGE_URL.test(cleanUrl)
    ) {
      return
    }
    seen.add(cleanUrl)
    const blockText = markdownToPlainText(blocks[blockIndex] ?? '').text
    const nextText = markdownToPlainText(blocks[blockIndex + 1] ?? '').text
    // A short following block is usually the caption.
    const caption = nextText && nextText.length <= 240 ? nextText : ''
    const context = [alt.trim(), blockText, caption]
      .filter(Boolean)
      .join(' — ')
      .slice(0, 600)
    images.push({ url: cleanUrl, alt: alt.trim(), blockIndex, context })
  }
  blocks.forEach((block, blockIndex) => {
    for (const m of block.matchAll(
      /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g
    )) {
      push(m[2], m[1], blockIndex)
    }
    for (const m of block.matchAll(/<img\b[^>]*>/gi)) {
      const tag = m[0]
      const src = /\bsrc\s*=\s*"([^"]+)"|\bsrc\s*=\s*'([^']+)'/i.exec(tag)
      const alt = /\balt\s*=\s*"([^"]*)"|\balt\s*=\s*'([^']*)'/i.exec(tag)
      if (src) push(src[1] ?? src[2], alt?.[1] ?? alt?.[2] ?? '', blockIndex)
    }
  })
  return images
}

export function imageDescriptionsEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const value = env.TTS_IMAGE_DESCRIPTIONS?.trim().toLowerCase()
  return value !== '0' && value !== 'false' && value !== 'no'
}

// The exact text that will be synthesized for an article: title first
// (as the web v0 Listen button did), then the body paragraphs. When
// image descriptions are supplied (url -> description, manual renders
// only), each is inserted as its own "Image: ..." paragraph after
// the block the image sits in. With no descriptions the text — and
// therefore the cache key — is exactly as before this feature.
//
// Also returns the normalized image-description paragraphs in spoken
// order, so renderTts can mark their words/ranges in the alignment
// payload instead of clients guessing which words are descriptions.
export interface SpokenText {
  text: string
  imageDescriptionTexts: string[]
  // Normalized spoken intro ("By ..., published ..."), when one was
  // supplied. It leads the text and is not article body: renderTts
  // marks its words non-body (same flag as image descriptions) so
  // highlight-as-it-reads never tries to map them onto the page.
  introText: string | null
}

export function spokenTextWithImageDescriptions(
  article: {
    title?: string | null
    markdown?: string | null
    // Spoken intro for new renders (see ttsIntroText); omit for
    // cache checks against audio rendered before intros existed.
    intro?: string | null
  },
  descriptions?: Map<string, string>
): SpokenText {
  const markdown = article.markdown ?? ''
  const { paragraphs } = markdownToPlainText(markdown)
  const title = article.title?.trim()
  // Extracted markdown often opens with the title as a heading;
  // don't speak it twice.
  const titleInBody =
    title &&
    paragraphs[0]?.toLowerCase().replace(/[^a-z0-9 ]/g, '') ===
      title.toLowerCase().replace(/[^a-z0-9 ]/g, '')
  const titlePart = title && !titleInBody ? [title] : []
  const parts: Array<{ text: string; image: boolean; intro?: boolean }> = [
    ...(article.intro?.trim()
      ? [{ text: article.intro.trim(), image: false, intro: true }]
      : []),
    ...titlePart.map((text) => ({ text, image: false })),
  ]
  let inserted = false
  if (descriptions?.size) {
    const images = extractArticleImages(markdown)
    const byBlock = new Map<number, string[]>()
    for (const image of images) {
      const description = descriptions.get(image.url)?.trim()
      if (!description) continue
      const list = byBlock.get(image.blockIndex) ?? []
      list.push(`Image: ${description}`)
      byBlock.set(image.blockIndex, list)
    }
    if (byBlock.size) {
      inserted = true
      markdownBlocks(markdown).forEach((block, blockIndex) => {
        for (const text of markdownToPlainText(block).paragraphs) {
          parts.push({ text, image: false })
        }
        for (const text of byBlock.get(blockIndex) ?? []) {
          parts.push({ text, image: true })
        }
      })
    }
  }
  if (!inserted) {
    for (const text of paragraphs) parts.push({ text, image: false })
  }
  // Normalize per paragraph, then join. Equivalent to normalizing
  // the joined text (no rule crosses a paragraph break) and it
  // keeps each description paragraph identifiable after expansion.
  const normalized = parts
    .map((part) => ({
      text: normalizeForSpeech(part.text),
      image: part.image,
      intro: part.intro ?? false,
    }))
    .filter((part) => part.text)
  return {
    text: normalized.map((part) => part.text).join('\n\n'),
    imageDescriptionTexts: normalized
      .filter((part) => part.image)
      .map((part) => part.text),
    introText: normalized.find((part) => part.intro)?.text ?? null,
  }
}

export function spokenTextForArticle(
  article: {
    title?: string | null
    markdown?: string | null
  },
  descriptions?: Map<string, string>
): string {
  return spokenTextWithImageDescriptions(article, descriptions).text
}

// Locate each image-description paragraph in the coordinate text
// (chunk texts joined with a single space; see renderTts). Chunking
// preserves sentence text verbatim apart from whitespace joins, so
// a sequential search in spoken order finds each paragraph —
// including a repeated description, which matches its next copy.
// A paragraph that cannot be found (pathological hard-split) is
// omitted rather than mis-marked.
export function imageDescriptionRanges(
  coordinateText: string,
  descriptionTexts: string[]
): TtsCharRange[] {
  const ranges: TtsCharRange[] = []
  let cursor = 0
  for (const description of descriptionTexts) {
    const flat = description.replace(/\s+/g, ' ').trim()
    if (!flat) continue
    const at = coordinateText.indexOf(flat, cursor)
    if (at < 0) continue
    ranges.push({ charStart: at, charEnd: at + flat.length })
    cursor = at + flat.length
  }
  return ranges
}

// Split on sentence boundaries into chunks of at most `limit` chars.
// Smaller chunks limit long-form drift and let previous/next context
// smooth the joins. Paragraph breaks become sentence breaks.
export function chunkText(
  text: string,
  limit: number = CHUNK_CHARS,
  firstLimit: number = limit
): string[] {
  const limitFor = (index: number) => (index === 0 ? firstLimit : limit)
  const sentences = text
    .replace(/\n+/g, ' ')
    .split(/(?<=[.!?])\s+/)
  const chunks: string[] = []
  let cur = ''
  const flush = () => {
    if (cur) chunks.push(cur)
    cur = ''
  }
  for (let sentence of sentences) {
    sentence = sentence.trim()
    if (!sentence) continue
    // The chunk under construction is chunks.length (0-based); a
    // hard-split piece also counts, so later pieces use full limit.
    if (sentence.length > limitFor(chunks.length)) {
      // Pathological sentence: hard-split on words.
      flush()
      while (sentence.length > limitFor(chunks.length)) {
        const lim = limitFor(chunks.length)
        const cut = sentence.lastIndexOf(' ', lim)
        const at = cut > 0 ? cut : lim
        chunks.push(sentence.slice(0, at))
        sentence = sentence.slice(at + 1)
      }
    }
    if (cur && cur.length + 1 + sentence.length > limitFor(chunks.length)) {
      flush()
      cur = sentence
    } else {
      cur = cur ? `${cur} ${sentence}` : sentence
    }
  }
  flush()
  return chunks
}

// The chunking renders actually use: small first chunk for
// progressive start, full-size chunks after.
export function chunkTextForSpeech(text: string): string[] {
  return chunkText(text, CHUNK_CHARS, FIRST_CHUNK_CHARS)
}

// ------------------------------------------------------------- alignment

export interface CharAlignment {
  characters: string[]
  character_start_times_seconds: number[]
  character_end_times_seconds: number[]
}

// Collapse character alignment into word timings. `timeOffset` is the
// chunk's start in the stitched audio; `charOffset` is the chunk's
// start in the normalized spoken text. Chunks are joined with a single
// space in spoken-text coordinates (see renderTts), matching how
// chunkText joins sentences.
export function wordsFromAlignment(
  align: CharAlignment,
  timeOffset: number,
  charOffset: number
): TtsWord[] {
  const words: TtsWord[] = []
  let cur: TtsWord | null = null
  const chars = align.characters ?? []
  const starts = align.character_start_times_seconds ?? []
  const ends = align.character_end_times_seconds ?? []
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (/\s/.test(ch)) {
      if (cur) {
        words.push(cur)
        cur = null
      }
    } else if (!cur) {
      cur = {
        w: ch,
        start: round3(timeOffset + (starts[i] ?? 0)),
        end: round3(timeOffset + (ends[i] ?? starts[i] ?? 0)),
        charStart: charOffset + i,
        charEnd: charOffset + i + 1,
      }
    } else {
      cur.w += ch
      cur.end = round3(timeOffset + (ends[i] ?? starts[i] ?? 0))
      cur.charEnd = charOffset + i + 1
    }
  }
  if (cur) words.push(cur)
  return words
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

export function ttsCacheKey(text: string, config: TtsConfig): string {
  const source = config.mock
    ? `v${TTS_ALIGNMENT_VERSION}\nmock\n${text}`
    : `v${TTS_ALIGNMENT_VERSION}\n${config.modelId}\n${config.voiceId}\n${config.outputFormat}\nnormalize=${config.elevenLabsNormalize}\n${text}`
  return createHash('sha256').update(source).digest('hex').slice(0, 16)
}

// ------------------------------------------------------------- synthesis

const MOCK_RATE = 22050 // Hz, mono 16-bit

function wavBuffer(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16) // fmt chunk size
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28) // byte rate
  header.writeUInt16LE(2, 32) // block align
  header.writeUInt16LE(16, 34) // bits per sample
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

// Extract the PCM payload + sample rate from a canonical WAV buffer
// (the ones wavBuffer and the live PCM path produce).
export function wavPcm(wav: Buffer): { pcm: Buffer; sampleRate: number } {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('Not a WAV buffer')
  }
  const sampleRate = wav.readUInt32LE(24)
  // Walk chunks to the data chunk rather than assuming offset 44.
  let offset = 12
  while (offset + 8 <= wav.length) {
    const id = wav.toString('ascii', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    if (id === 'data') {
      return { pcm: wav.subarray(offset + 8, offset + 8 + size), sampleRate }
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error('WAV buffer has no data chunk')
}

export function stitchAudio(
  parts: Buffer[],
  outputFormat: string,
  mock: boolean
): { audio: Buffer; audioFile: string; contentType: string } {
  if (mock || outputFormat.startsWith('pcm_')) {
    // WAV parts re-framed sample-exact, so word offsets stay true.
    const decoded = parts.map(wavPcm)
    const sampleRate = decoded[0]?.sampleRate ?? MOCK_RATE
    const pcm = Buffer.concat(decoded.map((d) => d.pcm))
    return { audio: wavBuffer(pcm, sampleRate), audioFile: 'audio.wav', contentType: 'audio/wav' }
  }
  // MP3 parts concatenated; browsers and AVPlayer play this fine, but
  // word offsets come from alignment end times, so a small drift can
  // accumulate across chunks. PCM (the default) avoids that.
  return { audio: Buffer.concat(parts), audioFile: 'audio.mp3', contentType: 'audio/mpeg' }
}

interface ChunkResult {
  audio: Buffer
  alignment: CharAlignment
  duration: number
}

// Placeholder audio: a soft tone blip per word, timed ~150 wpm.
// Deterministic pitch from the word's characters.
export function mockChunk(text: string): ChunkResult {
  const words = text.split(/\s+/).filter(Boolean)
  const frames: number[] = []
  const chars: string[] = []
  const starts: number[] = []
  const ends: number[] = []
  let t = 0
  words.forEach((word, i) => {
    const dur = 0.16 + 0.045 * word.length
    const gap = /[.!?]$/.test(word) ? 0.28 : 0.07
    const hash = [...word].reduce((sum, ch) => sum + ch.charCodeAt(0), 0)
    const freq = 320 + (hash % 5) * 60
    const n = Math.floor(dur * MOCK_RATE)
    for (let j = 0; j < n; j++) {
      const env = Math.sin((Math.PI * j) / n)
      frames.push(Math.floor(6000 * env * Math.sin((2 * Math.PI * freq * j) / MOCK_RATE)))
    }
    const gapFrames = Math.floor(gap * MOCK_RATE)
    for (let j = 0; j < gapFrames; j++) frames.push(0)
    for (let k = 0; k < word.length; k++) {
      chars.push(word[k])
      starts.push(t + (dur * k) / word.length)
      ends.push(t + (dur * (k + 1)) / word.length)
    }
    if (i < words.length - 1) {
      chars.push(' ')
      starts.push(t + dur)
      ends.push(t + dur + gap)
    }
    t += dur + gap
  })
  const pcm = Buffer.alloc(frames.length * 2)
  frames.forEach((sample, i) => pcm.writeInt16LE(sample, i * 2))
  return {
    audio: wavBuffer(pcm, MOCK_RATE),
    alignment: {
      characters: chars,
      character_start_times_seconds: starts,
      character_end_times_seconds: ends,
    },
    duration: t,
  }
}

// ElevenLabs request body (pure, so the normalization mode is
// unit-testable without a live render). apply_text_normalization
// accepts 'auto' | 'on' | 'off'; ours defaults to 'off' because
// normalizeForSpeech already expanded numbers/dates/abbreviations.
export function elevenLabsRequestBody(
  text: string,
  prevText: string,
  nextText: string,
  config: TtsConfig
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    text,
    model_id: config.modelId,
    apply_text_normalization: config.elevenLabsNormalize,
  }
  if (prevText) body.previous_text = prevText.slice(-300)
  if (nextText) body.next_text = nextText.slice(0, 300)
  return body
}

// Provider rate limits (issue #571): requests are serialized
// process-wide so a manual Listen/Prepare plus auto-prepare cannot
// burst the provider, a 429 is retried with backoff honoring
// Retry-After, and the error that reaches the UI is always a plain
// sentence — the raw provider body goes to the server log only.
export const TTS_MAX_ATTEMPTS = 4
const TTS_RETRY_BASE_MS = [2_000, 5_000, 15_000]
const TTS_RETRY_AFTER_CAP_MS = 120_000

// Delay before the next attempt, or null when not retryable.
// attempt is the 0-based index of the attempt that just failed.
export function ttsRetryDelayMs(
  status: number,
  retryAfter: string | null,
  attempt: number,
  now: number = Date.now()
): number | null {
  if (status !== 429 || attempt >= TTS_MAX_ATTEMPTS - 1) return null
  if (retryAfter) {
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, TTS_RETRY_AFTER_CAP_MS)
    }
    const at = Date.parse(retryAfter)
    if (!Number.isNaN(at)) {
      return Math.min(Math.max(at - now, 0), TTS_RETRY_AFTER_CAP_MS)
    }
  }
  return TTS_RETRY_BASE_MS[Math.min(attempt, TTS_RETRY_BASE_MS.length - 1)]
}

// The only provider-error text clients ever see.
export function ttsProviderErrorMessage(status: number): string {
  return status === 429
    ? 'Audio is rate limited right now. Try again in a few minutes.'
    : `Audio provider returned an error (HTTP ${status}). Try again.`
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// One live provider request at a time, across all articles.
let liveQueue: Promise<unknown> = Promise.resolve()
function serializeLive<T>(fn: () => Promise<T>): Promise<T> {
  const run = liveQueue.then(fn, fn)
  liveQueue = run.catch(() => {})
  return run
}

async function liveChunk(
  text: string,
  prevText: string,
  nextText: string,
  config: TtsConfig
): Promise<ChunkResult> {
  return serializeLive(() => liveChunkAttempt(text, prevText, nextText, config))
}

async function liveChunkAttempt(
  text: string,
  prevText: string,
  nextText: string,
  config: TtsConfig
): Promise<ChunkResult> {
  const body = elevenLabsRequestBody(text, prevText, nextText, config)
  const url =
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(config.voiceId)}` +
    `/with-timestamps?output_format=${encodeURIComponent(config.outputFormat)}`
  let response: Response
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'xi-api-key': config.apiKey as string,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(300_000),
      })
    } catch (e) {
      console.error('[tts] provider request failed', e)
      throw new Error('Audio provider could not be reached. Try again.')
    }
    if (response.ok) break
    const detail = (await response.text().catch(() => '')).slice(0, 500)
    console.error(
      `[tts] provider HTTP ${response.status} (attempt ${attempt + 1}/${TTS_MAX_ATTEMPTS}): ${detail}`
    )
    const delay = ttsRetryDelayMs(
      response.status,
      response.headers.get('retry-after'),
      attempt
    )
    if (delay === null) {
      throw new Error(ttsProviderErrorMessage(response.status))
    }
    await sleep(delay)
  }
  const payload = (await response.json()) as {
    audio_base64?: string
    alignment?: CharAlignment
    normalized_alignment?: CharAlignment
  }
  if (!payload.audio_base64) throw new Error('ElevenLabs returned no audio')
  const alignment = payload.normalized_alignment ?? payload.alignment
  if (!alignment) {
    // The one unverified thing in the research: with-timestamps on
    // v4 Turbo. Say exactly how to recover, as the demo did.
    throw new Error(
      `ElevenLabs returned no alignment — timestamps may not be supported ` +
        `on model ${config.modelId}. Retry with ` +
        `ELEVENLABS_MODEL_ID=eleven_multilingual_v2 (set it in the server ` +
        `environment and restart, then render again).`
    )
  }
  let audio: Buffer = Buffer.from(payload.audio_base64, 'base64')
  let duration: number
  if (config.outputFormat.startsWith('pcm_')) {
    const rate = Number(config.outputFormat.split('_')[1]) || 22050
    duration = audio.length / (rate * 2) // mono 16-bit
    audio = wavBuffer(audio, rate)
  } else {
    const ends = alignment.character_end_times_seconds
    duration = ends.length ? ends[ends.length - 1] : 0
  }
  return { audio, alignment, duration }
}

// Render the full spoken text. Pure with respect to the database:
// the controller owns status and cache files. Progressive: onChunk
// is awaited after each chunk synthesizes (or is reused), so the
// controller can publish that chunk for playback while later chunks
// render. reuseChunk lets a retry skip chunks already synthesized
// for this exact text/voice/model — completed chunks never re-bill.
export async function renderTts(
  text: string,
  config: TtsConfig,
  opts: {
    // Normalized "Image: ..." paragraphs in spoken order; their
    // words are flagged imageDescription in the alignment.
    imageDescriptionTexts?: string[]
    onChunk?: (chunk: TtsChunkRender, total: number) => Promise<void> | void
    reuseChunk?: (
      index: number,
      chunkText: string
    ) => Promise<{ audio: Buffer; durationSeconds: number; words: TtsWord[] } | null>
  } = {}
): Promise<TtsRenderResult> {
  const chunks = chunkTextForSpeech(text)
  if (!chunks.length) throw new Error('Article has no speakable text')
  // Coordinate text: chunk texts joined with a single space. Word
  // char offsets index into this (charOffset below advances by
  // chunk length + 1), so it is the spokenText echoed in the
  // alignment payload.
  const spokenText = chunks.join(' ')
  const ranges = imageDescriptionRanges(
    spokenText,
    opts.imageDescriptionTexts ?? []
  )
  const inImageRange = (charStart: number) =>
    ranges.some((r) => charStart >= r.charStart && charStart < r.charEnd)
  const parts: Buffer[] = []
  const words: TtsWord[] = []
  let timeOffset = 0
  let charOffset = 0
  for (let i = 0; i < chunks.length; i++) {
    const reused = opts.reuseChunk ? await opts.reuseChunk(i, chunks[i]) : null
    let audio: Buffer
    let duration: number
    let relativeWords: TtsWord[]
    if (reused) {
      audio = reused.audio
      duration = reused.durationSeconds
      relativeWords = reused.words
    } else {
      const chunk = config.mock
        ? mockChunk(chunks[i])
        : await liveChunk(
            chunks[i],
            i > 0 ? chunks[i - 1] : '',
            i + 1 < chunks.length ? chunks[i + 1] : '',
            config
          )
      audio = chunk.audio
      duration = chunk.duration
      relativeWords = wordsFromAlignment(chunk.alignment, 0, 0)
    }
    parts.push(audio)
    // Flag description words on the relative words too, so the
    // per-chunk cache (and partial alignment built from it)
    // carries the marking. Reused v2 chunks already have it;
    // re-deriving from the range keeps it exact either way.
    relativeWords = relativeWords.map((w) =>
      inImageRange(w.charStart + charOffset)
        ? { ...w, imageDescription: true }
        : w
    )
    words.push(
      ...relativeWords.map((w) => ({
        ...w,
        start: round3(w.start + timeOffset),
        end: round3(w.end + timeOffset),
        charStart: w.charStart + charOffset,
        charEnd: w.charEnd + charOffset,
      }))
    )
    const info: TtsChunkInfo = {
      index: i,
      chars: chunks[i].length,
      charStart: charOffset,
      startSeconds: round3(timeOffset),
      durationSeconds: round3(duration),
    }
    timeOffset += duration
    // Chunks join with one space in spoken-text coordinates. (The
    // alignment's own characters are what charStart/charEnd index;
    // when ElevenLabs normalizes further, normalized_alignment is
    // preferred above, so offsets track the spoken form.)
    charOffset += chunks[i].length + 1
    await opts.onChunk?.(
      {
        info,
        audio,
        words: relativeWords,
        reused: !!reused,
        spokenText,
        imageDescriptionRanges: ranges,
      },
      chunks.length
    )
  }
  const { audio, audioFile, contentType } = stitchAudio(parts, config.outputFormat, config.mock)
  const durationSeconds = Math.round(timeOffset * 100) / 100
  return {
    audio,
    audioFile,
    contentType,
    alignment: {
      version: TTS_ALIGNMENT_VERSION,
      duration: durationSeconds,
      mock: config.mock,
      spokenText,
      imageDescriptionRanges: ranges,
      words,
    },
    chars: text.length,
    chunks: chunks.length,
    durationSeconds,
    estCostUsd: config.mock
      ? 0
      : Math.round((text.length / 1000) * (PRICE_PER_1K[config.modelId] ?? 0.08) * 10000) / 10000,
    mock: config.mock,
    modelId: config.mock ? null : config.modelId,
    voiceId: config.mock ? null : config.voiceId,
    outputFormat: config.mock ? 'mock' : config.outputFormat,
    cacheKey: ttsCacheKey(text, config),
  }
}

// ------------------------------------------------------------- cache I/O

export function ttsArticleDir(config: TtsConfig, articleId: string): string {
  return path.join(config.cacheDir, articleId)
}

export function ttsAudioPath(
  config: TtsConfig,
  articleId: string,
  cacheKey: string,
  audioFile: string
): string {
  return path.join(ttsArticleDir(config, articleId), `${cacheKey}-${audioFile}`)
}

export function ttsAlignmentPath(
  config: TtsConfig,
  articleId: string,
  cacheKey: string
): string {
  return path.join(ttsArticleDir(config, articleId), `${cacheKey}-alignment.json`)
}

async function writeAtomic(file: string, data: Buffer | string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(tmp, data)
  await fs.rename(tmp, file)
}

export async function writeTtsCache(
  config: TtsConfig,
  articleId: string,
  result: TtsRenderResult
): Promise<void> {
  await writeAtomic(
    ttsAudioPath(config, articleId, result.cacheKey, result.audioFile),
    result.audio
  )
  await writeAtomic(
    ttsAlignmentPath(config, articleId, result.cacheKey),
    JSON.stringify(result.alignment)
  )
}

export async function ttsCacheExists(
  config: TtsConfig,
  articleId: string,
  cacheKey: string,
  audioFile: string
): Promise<boolean> {
  try {
    await Promise.all([
      fs.access(ttsAudioPath(config, articleId, cacheKey, audioFile)),
      fs.access(ttsAlignmentPath(config, articleId, cacheKey)),
    ])
    return true
  } catch {
    return false
  }
}

// ------------------------------------------------------- chunk cache
// Per-chunk files next to the stitched audio, same cacheKey prefix:
// <cacheKey>-chunk-<i>.wav|mp3 + <cacheKey>-chunk-<i>-alignment.json
// (relative word timings + validation hash). Legacy ready renders
// (pre-progressive) have only the stitched file + full alignment and
// no chunk files; they keep playing via the full endpoints and are
// never re-rendered for chunking's sake. The cacheKey itself did not
// change, so existing ready renders stay idempotent.

export function ttsChunkAudioFile(config: TtsConfig): string {
  return config.mock || config.outputFormat.startsWith('pcm_')
    ? 'chunk.wav'
    : 'chunk.mp3'
}

export function ttsChunkAudioPath(
  config: TtsConfig,
  articleId: string,
  cacheKey: string,
  index: number
): string {
  const ext = ttsChunkAudioFile(config).split('.')[1]
  return path.join(
    ttsArticleDir(config, articleId),
    `${cacheKey}-chunk-${index}.${ext}`
  )
}

export function ttsChunkAlignmentPath(
  config: TtsConfig,
  articleId: string,
  cacheKey: string,
  index: number
): string {
  return path.join(
    ttsArticleDir(config, articleId),
    `${cacheKey}-chunk-${index}-alignment.json`
  )
}

// Binds a cached chunk to the exact chunk text + voice/model/format
// (or mock), so reuse can never serve audio for different text.
export function ttsChunkHash(chunkText: string, config: TtsConfig): string {
  const source = config.mock
    ? `v${TTS_ALIGNMENT_VERSION}\nmock\n${chunkText}`
    : `v${TTS_ALIGNMENT_VERSION}\n${config.modelId}\n${config.voiceId}\n${config.outputFormat}\nnormalize=${config.elevenLabsNormalize}\n${chunkText}`
  return createHash('sha256').update(source).digest('hex').slice(0, 16)
}

export interface TtsChunkAlignmentFile {
  index: number
  chars: number
  charStart: number
  durationSeconds: number
  mock: boolean
  chunkHash: string
  words: TtsWord[] // relative to chunk start
  // Full-article coordinate text + image ranges, so partial
  // alignment can echo them before the render completes.
  spokenText?: string
  imageDescriptionRanges?: TtsCharRange[]
}

export async function writeTtsChunkCache(
  config: TtsConfig,
  articleId: string,
  cacheKey: string,
  chunk: TtsChunkRender,
  chunkText: string
): Promise<void> {
  await writeAtomic(
    ttsChunkAudioPath(config, articleId, cacheKey, chunk.info.index),
    chunk.audio
  )
  const alignment: TtsChunkAlignmentFile = {
    index: chunk.info.index,
    chars: chunk.info.chars,
    charStart: chunk.info.charStart,
    durationSeconds: chunk.info.durationSeconds,
    mock: config.mock,
    chunkHash: ttsChunkHash(chunkText, config),
    words: chunk.words,
    spokenText: chunk.spokenText,
    imageDescriptionRanges: chunk.imageDescriptionRanges,
  }
  await writeAtomic(
    ttsChunkAlignmentPath(config, articleId, cacheKey, chunk.info.index),
    JSON.stringify(alignment)
  )
}

// A previously synthesized chunk for reuse, or null. Validates the
// hash and mock flag; anything mismatched is re-synthesized.
export async function readTtsChunkCache(
  config: TtsConfig,
  articleId: string,
  cacheKey: string,
  index: number,
  chunkText: string
): Promise<{ audio: Buffer; durationSeconds: number; words: TtsWord[] } | null> {
  try {
    const raw = await fs.readFile(
      ttsChunkAlignmentPath(config, articleId, cacheKey, index),
      'utf8'
    )
    const alignment = JSON.parse(raw) as TtsChunkAlignmentFile
    if (
      alignment.chunkHash !== ttsChunkHash(chunkText, config) ||
      alignment.mock !== config.mock ||
      !Array.isArray(alignment.words)
    ) {
      return null
    }
    const audio = await fs.readFile(
      ttsChunkAudioPath(config, articleId, cacheKey, index)
    )
    if (!audio.length) return null
    return {
      audio,
      durationSeconds: alignment.durationSeconds,
      words: alignment.words,
    }
  } catch {
    return null
  }
}

export async function readTtsChunkAlignment(
  config: TtsConfig,
  articleId: string,
  cacheKey: string,
  index: number
): Promise<TtsChunkAlignmentFile | null> {
  try {
    const raw = await fs.readFile(
      ttsChunkAlignmentPath(config, articleId, cacheKey, index),
      'utf8'
    )
    return JSON.parse(raw) as TtsChunkAlignmentFile
  } catch {
    return null
  }
}

// Force re-render: drop chunk files for this key so nothing is reused.
export async function deleteTtsChunkCache(
  config: TtsConfig,
  articleId: string,
  cacheKey: string,
  totalChunks: number
): Promise<void> {
  const files: string[] = []
  for (let i = 0; i < totalChunks; i++) {
    files.push(ttsChunkAudioPath(config, articleId, cacheKey, i))
    files.push(ttsChunkAlignmentPath(config, articleId, cacheKey, i))
  }
  await Promise.all(files.map((f) => fs.rm(f, { force: true }).catch(() => {})))
}

// ------------------------------------------------------ auto-prepare
// Buffer rule (John, Dec 15 2026): always have 1-2 top unread
// articles prepared, totalling ~30 min of audio. Manual Listen /
// Prepare still works for anything; this only tops the buffer up.
// Pure selection so it is unit-testable without Mongo.

export const AUTO_PREPARE_TARGET_SECONDS = 30 * 60
export const AUTO_PREPARE_MAX_ARTICLES = 2

export interface AutoPrepareCandidate {
  id: string
  status: string // none | queued | rendering | ready | failed
  fetchStatus?: string | null
  wordCount?: number | null
  readingMinutes?: number | null
  // From the tts subdoc when a render exists/existed.
  chars?: number | null
  durationSeconds?: number | null
  estDurationSeconds?: number | null
}

// Listening runs ~150 wpm vs the 200 wpm reading estimate; spoken
// text is ~15 chars/sec at that pace (30k chars ≈ 33 min measured).
export function estimatedAudioSeconds(c: AutoPrepareCandidate): number {
  if (c.durationSeconds && c.durationSeconds > 0) return c.durationSeconds
  if (c.estDurationSeconds && c.estDurationSeconds > 0) {
    return c.estDurationSeconds
  }
  if (c.chars && c.chars > 0) return c.chars / 15
  if (c.wordCount && c.wordCount > 0) return (c.wordCount / 150) * 60
  if (c.readingMinutes && c.readingMinutes > 0) return c.readingMinutes * 80
  return 0
}

// Which candidates (unread queue order, newest first — same as the
// list) to start rendering now. Ready/rendering count toward the
// buffer whoever started them. Failed renders are skipped, never
// auto-retried (no spend loop), and do not count toward the buffer,
// so the next speakable article fills in. Articles without speakable
// text (fetch not ok / no words) are skipped the same way. Stops at
// the target duration or the article cap, whichever comes first:
// a >=30 min top article prepares alone; two short ones stop at two
// even under target.
export function selectAutoPrepare(
  candidates: AutoPrepareCandidate[],
  targetSeconds: number = AUTO_PREPARE_TARGET_SECONDS,
  maxArticles: number = AUTO_PREPARE_MAX_ARTICLES
): string[] {
  const toStart: string[] = []
  let bufferCount = 0
  let bufferSeconds = 0
  for (const candidate of candidates) {
    if (bufferCount >= maxArticles || bufferSeconds >= targetSeconds) break
    if (candidate.fetchStatus !== 'ok' || !(candidate.wordCount ?? 0)) {
      continue
    }
    if (candidate.status === 'failed') continue
    const seconds = estimatedAudioSeconds(candidate)
    if (
      candidate.status === 'ready' ||
      candidate.status === 'rendering' ||
      candidate.status === 'queued'
    ) {
      bufferCount++
      bufferSeconds += seconds
      continue
    }
    // status none (or anything unexpected): start it.
    toStart.push(candidate.id)
    bufferCount++
    bufferSeconds += seconds
  }
  return toStart
}

export function autoPrepareEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const value = env.TTS_AUTO_PREPARE?.trim().toLowerCase()
  return value !== '0' && value !== 'false' && value !== 'no'
}
