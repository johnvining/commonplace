import { createHash } from 'crypto'
import { lookup } from 'dns/promises'
import net from 'net'
import OpenAI from 'openai'
import sharp from 'sharp'
import config from '../config'
import { sniffImageType } from './imageSniff.js'
import {
  extractArticleImages,
  imageDescriptionsEnabled,
  type ArticleImage,
} from './tts.js'

// Image descriptions for article listening (Dec 15 2026): on manual
// Listen/Prepare only, each content image in the article markdown is
// sent to a vision LLM and the description is spoken at the image's
// position (see spokenTextForArticle). Never runs on save, archive,
// startup, or auto-prepare — no background spend. Descriptions are
// cached on the article keyed by image-URL hash, so replays and
// re-renders never re-call the LLM for the same image. Any image
// failure skips that image; the audio render continues.

export const IMAGE_DESCRIPTION_MODEL = 'gpt-4o-mini'
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MIN_IMAGE_DIMENSION = 50 // px; below this it is an icon/pixel
const MAX_DESCRIPTION_CHARS = 700
const CONCURRENCY = 4

export interface CachedImageDescription {
  urlHash: string
  description: string
  model: string
  createdAt: Date
}

export function imageUrlHash(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 32)
}

export const IMAGE_DESCRIPTION_PROMPT = [
  'Describe this image for someone listening to the article it appears in, who cannot see it.',
  'Write 1-3 sentences of plain prose, suitable to be read aloud.',
  'If it is a chart, table, or diagram: name what it plots, the axes or categories, the overall trend, and the key numbers.',
  'Transcribe any important text in the image.',
  'Use the alt text and caption context only to identify the subject; describe what is actually visible.',
  'Do not speculate, do not add facts not in the image, and do not start with "This image shows".',
  'Return only the description, no markdown.',
].join(' ')

// Model output -> speakable paragraph text: one line, no markdown,
// capped, ends with sentence punctuation.
export function cleanImageDescription(
  raw: string | null | undefined
): string {
  if (!raw) return ''
  let text = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  text = text.replace(/^image:\s*/i, '')
  if (text.length > MAX_DESCRIPTION_CHARS) {
    const cut = text.lastIndexOf('. ', MAX_DESCRIPTION_CHARS)
    text = cut > 100 ? text.slice(0, cut + 1) : text.slice(0, MAX_DESCRIPTION_CHARS).trim()
  }
  if (text && !/[.!?]$/.test(text)) text += '.'
  return text
}

// ------------------------------------------------------------ SSRF guard
// Image URLs come from saved article markdown, i.e. arbitrary web
// content. Fetching them server-side must never reach the LAN or
// loopback services. Every hop (including redirects) is checked:
// http/https only, hostname resolves only to public addresses.
// Residual risk: DNS rebinding between lookup and connect (TOCTOU);
// accepted for a single-user tailnet server, noted in README-TTS.md.

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT / tailnet range
      a >= 224
    )
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase()
    if (lower === '::1' || lower === '::') return true
    if (/^fe[89ab]/.test(lower)) return true // link-local
    if (/^f[cd]/.test(lower)) return true // unique local
    const v4 = /::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
    if (v4) return isPrivateIp(v4[1])
    return false
  }
  return true // unparseable: refuse
}

async function assertPublicUrl(url: URL): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`refusing non-http image URL scheme ${url.protocol}`)
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('refusing private image host')
    return
  }
  const addresses = await lookup(host, { all: true })
  if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) {
    throw new Error('refusing image host that resolves to a private address')
  }
}

export interface FetchedImage {
  dataUri: string
  width: number
  height: number
}

// Fetch one image with size/type/dimension limits, returned as a
// data URI for the vision model. Large images are downscaled to
// 1280px JPEG first (chart text stays legible, token cost drops).
export async function fetchImageSafely(rawUrl: string): Promise<FetchedImage> {
  let url = new URL(rawUrl)
  for (let hop = 0; hop <= 3; hop++) {
    await assertPublicUrl(url)
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
      headers: { 'User-Agent': 'Commonplace/1.0 (article listening)' },
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location || hop === 3) throw new Error('image redirect failed')
      url = new URL(location, url)
      continue
    }
    if (!response.ok) throw new Error(`image fetch HTTP ${response.status}`)
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > MAX_IMAGE_BYTES) throw new Error('image too large')
    const reader = response.body?.getReader()
    if (!reader) throw new Error('image fetch had no body')
    const chunks: Buffer[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel().catch(() => {})
        throw new Error('image too large')
      }
      chunks.push(Buffer.from(value))
    }
    const bytes = Buffer.concat(chunks)
    const type = sniffImageType(bytes)
    if (!type) throw new Error('image bytes are not png/jpeg/gif/webp')
    const meta = await sharp(bytes).metadata()
    const width = meta.width ?? 0
    const height = meta.height ?? 0
    if (width < MIN_IMAGE_DIMENSION || height < MIN_IMAGE_DIMENSION) {
      throw new Error(`image too small (${width}x${height})`)
    }
    if (bytes.length <= 2 * 1024 * 1024 && Math.max(width, height) <= 1568) {
      return { dataUri: `data:image/${type};base64,${bytes.toString('base64')}`, width, height }
    }
    const resized = await sharp(bytes)
      .rotate()
      .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer()
    return {
      dataUri: `data:image/jpeg;base64,${resized.toString('base64')}`,
      width,
      height,
    }
  }
  throw new Error('image redirect failed')
}

// ------------------------------------------------------------ LLM call

let _openai: OpenAI | null = null
function openai(): OpenAI {
  if (!_openai) {
    _openai = new OpenAI({
      apiKey: config.secrets.openaikey,
      timeout: 60_000,
      maxRetries: 2,
    })
  }
  return _openai
}

export type DescribeImageFn = (image: ArticleImage) => Promise<string>

export const describeImageWithLlm: DescribeImageFn = async (image) => {
  const fetched = await fetchImageSafely(image.url)
  const context = image.context
    ? `\n\nAlt text / caption context: ${image.context}`
    : ''
  const completion = await openai().chat.completions.create({
    model: IMAGE_DESCRIPTION_MODEL,
    max_tokens: 220,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: IMAGE_DESCRIPTION_PROMPT + context },
          { type: 'image_url', image_url: { url: fetched.dataUri } },
        ],
      },
    ],
  })
  return cleanImageDescription(completion.choices[0]?.message?.content)
}

// ------------------------------------------------------------ resolve

export interface ResolvedImageDescriptions {
  // url -> description, for spokenTextForArticle.
  descriptions: Map<string, string>
  // Newly described images the caller must persist on the article.
  newEntries: CachedImageDescription[]
}

// Descriptions for every content image in the markdown: cache hits
// first, LLM for the rest (bounded concurrency). Disabled by kill
// switch or missing OpenAI key -> empty, render proceeds as before.
// Individual failures skip that image and are logged, never thrown.
export async function resolveImageDescriptions(
  markdown: string,
  cached: CachedImageDescription[] | undefined,
  deps: {
    describe?: DescribeImageFn
    enabled?: boolean
    hasKey?: boolean
    log?: (message: string) => void
  } = {}
): Promise<ResolvedImageDescriptions> {
  const empty: ResolvedImageDescriptions = {
    descriptions: new Map(),
    newEntries: [],
  }
  const enabled = deps.enabled ?? imageDescriptionsEnabled()
  const hasKey = deps.hasKey ?? Boolean(config.secrets.openaikey)
  if (!enabled || !hasKey) return empty
  const images = extractArticleImages(markdown)
  if (!images.length) return empty
  const describe = deps.describe ?? describeImageWithLlm
  const log = deps.log ?? ((m: string) => console.error(m))
  const byHash = new Map((cached ?? []).map((c) => [c.urlHash, c]))
  const descriptions = new Map<string, string>()
  const newEntries: CachedImageDescription[] = []
  const missing: ArticleImage[] = []
  for (const image of images) {
    const hit = byHash.get(imageUrlHash(image.url))
    if (hit?.description) descriptions.set(image.url, hit.description)
    else missing.push(image)
  }
  let next = 0
  const worker = async () => {
    while (next < missing.length) {
      const image = missing[next++]
      try {
        const description = cleanImageDescription(await describe(image))
        if (!description) continue
        descriptions.set(image.url, description)
        newEntries.push({
          urlHash: imageUrlHash(image.url),
          description,
          model: IMAGE_DESCRIPTION_MODEL,
          createdAt: new Date(),
        })
      } catch (e) {
        log(
          `[tts image] skipped one image: ${
            e instanceof Error ? e.message : String(e)
          }`
        )
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, missing.length) }, worker)
  )
  return { descriptions, newEntries }
}
