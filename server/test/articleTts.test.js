// Pure tests for the TTS pipeline: no setup.js, no Mongo, no network.
// Mock renders only — the live ElevenLabs path needs a key and is
// verified manually on first use (see README-TTS.md).
import { describe, expect, it } from 'vitest'
import { createHash } from 'crypto'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'
import {
  autoPrepareEnabled,
  chunkText,
  extractArticleImages,
  imageDescriptionsEnabled,
  MAX_TTS_IMAGES,
  chunkTextForSpeech,
  FIRST_CHUNK_CHARS,
  estimatedAudioSeconds,
  readTtsChunkCache,
  selectAutoPrepare,
  writeTtsChunkCache,
  mockChunk,
  normalizeForSpeech,
  numberToWords,
  renderTts,
  spokenTextForArticle,
  stitchAudio,
  ttsCacheKey,
  ttsConfig,
  wavPcm,
  wordsFromAlignment,
} from '../src/utils/tts.js'

describe('normalizeForSpeech', () => {
  it('expands currency, percent, and comma numbers', () => {
    expect(normalizeForSpeech('It cost $1,200.50, up 12.5% on 3,000 units.')).toBe(
      'It cost one thousand two hundred dollars and fifty cents, up twelve point five percent on three thousand units.'
    )
  })

  it('reads years as years and dates as dates', () => {
    expect(normalizeForSpeech('On December 15, 2026, recalling 1997.')).toBe(
      'On December fifteenth, twenty twenty-six, recalling nineteen ninety-seven.'
    )
    expect(normalizeForSpeech('Filed 12/3/2026.')).toBe(
      'Filed December third, twenty twenty-six.'
    )
  })

  it('expands abbreviations and drops URLs and emails', () => {
    expect(
      normalizeForSpeech('Dr. Smith, e.g. at https://example.com/x or a@b.com, agreed.')
    ).toBe('Doctor Smith, for example at or, agreed.')
  })

  it('handles scale currency', () => {
    expect(normalizeForSpeech('$2.5 million')).toBe('two point five million dollars')
    expect(normalizeForSpeech('$1')).toBe('one dollar')
  })
})

describe('numberToWords', () => {
  it('covers the scales', () => {
    expect(numberToWords(0)).toBe('zero')
    expect(numberToWords(42)).toBe('forty-two')
    expect(numberToWords(115)).toBe('one hundred fifteen')
    expect(numberToWords(1_000_000)).toBe('one million')
    expect(numberToWords(2_300_000_000)).toBe('two billion three hundred million')
  })
})

describe('spokenTextForArticle', () => {
  it('puts the title first and strips markdown', () => {
    const text = spokenTextForArticle({
      title: 'A Title',
      markdown: '# Heading\n\nSome **bold** text with [a link](https://x.com) and ![img](y.png).\n\nSecond para.',
    })
    expect(text.startsWith('A Title')).toBe(true)
    expect(text).toContain('bold')
    expect(text).toContain('a link')
    expect(text).not.toContain('https://')
    expect(text).not.toContain('img')
    expect(text).toContain('Second para.')
  })
})

describe('chunkText', () => {
  it('splits on sentence boundaries within the limit', () => {
    const text = Array.from({ length: 50 }, (_, i) => `Sentence number ${i} is here.`).join(' ')
    const chunks = chunkText(text, 200)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(200)
    expect(chunks.join(' ')).toBe(text)
  })

  it('hard-splits a pathological sentence on words', () => {
    const text = 'word '.repeat(500).trim()
    const chunks = chunkText(text, 100)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(100)
  })

  it('returns nothing for empty text', () => {
    expect(chunkText('   ')).toEqual([])
  })
})

describe('wordsFromAlignment', () => {
  it('collapses characters to words with time and char offsets', () => {
    const words = wordsFromAlignment(
      {
        characters: ['h', 'i', ' ', 'y', 'o', 'u'],
        character_start_times_seconds: [0, 0.1, 0.2, 0.3, 0.4, 0.5],
        character_end_times_seconds: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6],
      },
      10,
      100
    )
    expect(words).toEqual([
      { w: 'hi', start: 10, end: 10.2, charStart: 100, charEnd: 102 },
      { w: 'you', start: 10.3, end: 10.6, charStart: 103, charEnd: 106 },
    ])
  })
})

describe('mock render', () => {
  it('renders WAV + monotonic word alignment, labelled mock, free', async () => {
    const config = ttsConfig({})
    expect(config.mock).toBe(true)
    const result = await renderTts('Hello world. This is a test of listening.', config)
    expect(result.mock).toBe(true)
    expect(result.estCostUsd).toBe(0)
    expect(result.contentType).toBe('audio/wav')
    expect(result.audio.subarray(0, 4).toString()).toBe('RIFF')
    const words = result.alignment.words
    expect(words.map((w) => w.w)).toEqual([
      'Hello', 'world.', 'This', 'is', 'a', 'test', 'of', 'listening.',
    ])
    for (let i = 1; i < words.length; i++) {
      expect(words[i].start).toBeGreaterThanOrEqual(words[i - 1].end - 0.001)
      expect(words[i].charStart).toBeGreaterThan(words[i - 1].charStart)
    }
    expect(result.durationSeconds).toBeGreaterThan(words[words.length - 1].end)
    // WAV payload length matches the duration at 22050 Hz mono 16-bit.
    const { pcm, sampleRate } = wavPcm(result.audio)
    expect(sampleRate).toBe(22050)
    expect(Math.abs(pcm.length / 2 / sampleRate - result.durationSeconds)).toBeLessThan(0.05)
  })

  it('stitches multiple chunks with continuous timing', async () => {
    const config = ttsConfig({})
    const sentence = 'This sentence is long enough to matter for chunking purposes here. '
    const result = await renderTts(sentence.repeat(300).trim(), config)
    expect(result.chunks).toBeGreaterThan(1)
    const words = result.alignment.words
    for (let i = 1; i < words.length; i++) {
      expect(words[i].start).toBeGreaterThanOrEqual(words[i - 1].start)
    }
  })

  it('mockChunk is deterministic', () => {
    const a = mockChunk('Same words here.')
    const b = mockChunk('Same words here.')
    expect(a.audio.equals(b.audio)).toBe(true)
    expect(a.duration).toBe(b.duration)
  })

  it('stitchAudio concatenates mp3 parts', () => {
    const { audio, audioFile, contentType } = stitchAudio(
      [Buffer.from('aaa'), Buffer.from('bb')],
      'mp3_44100_128',
      false
    )
    expect(audio.toString()).toBe('aaabb')
    expect(audioFile).toBe('audio.mp3')
    expect(contentType).toBe('audio/mpeg')
  })
})

describe('ttsConfig / cache key', () => {
  it('no key means mock; TTS_MOCK forces mock with a key', () => {
    expect(ttsConfig({}).mock).toBe(true)
    expect(ttsConfig({ ELEVENLABS_API_KEY: 'x' }).mock).toBe(false)
    expect(ttsConfig({ ELEVENLABS_API_KEY: 'x', TTS_MOCK: '1' }).mock).toBe(true)
  })

  it('defaults match the demo (v4 Turbo, Rachel, pcm_22050)', () => {
    const config = ttsConfig({ ELEVENLABS_API_KEY: 'x' })
    expect(config.modelId).toBe('eleven_v4_turbo')
    expect(config.voiceId).toBe('21m00Tcm4TlvDq8ikWAM')
    expect(config.outputFormat).toBe('pcm_22050')
  })

  it('cache key changes with text, model, voice, and mock/live', () => {
    const mock = ttsConfig({})
    const live = ttsConfig({ ELEVENLABS_API_KEY: 'x' })
    const otherVoice = ttsConfig({ ELEVENLABS_API_KEY: 'x', ELEVENLABS_VOICE_ID: 'other' })
    const key = ttsCacheKey('hello', live)
    expect(ttsCacheKey('hello', live)).toBe(key)
    expect(ttsCacheKey('hello!', live)).not.toBe(key)
    expect(ttsCacheKey('hello', mock)).not.toBe(key)
    expect(ttsCacheKey('hello', otherVoice)).not.toBe(key)
  })
})


describe('progressive chunking', () => {
  const sentence =
    'This sentence is long enough to matter for chunking purposes here. '
  const longText = sentence.repeat(400).trim() // ~27k chars

  it('first chunk is small, later chunks full-size', () => {
    const chunks = chunkTextForSpeech(longText)
    expect(chunks.length).toBeGreaterThan(2)
    expect(chunks[0].length).toBeLessThanOrEqual(FIRST_CHUNK_CHARS)
    expect(FIRST_CHUNK_CHARS).toBe(1500)
    for (const chunk of chunks.slice(1)) {
      expect(chunk.length).toBeLessThanOrEqual(9000)
    }
    expect(chunks.join(' ')).toBe(longText)
  })

  it('short text stays one chunk', () => {
    expect(chunkTextForSpeech('Hello world. Short.')).toEqual([
      'Hello world. Short.',
    ])
  })

  it('onChunk fires per chunk in order with global offsets', async () => {
    const config = ttsConfig({})
    const seen = []
    const result = await renderTts(longText, config, {
      onChunk: async (chunk, total) => {
        seen.push({ ...chunk.info, total, reused: chunk.reused })
      },
    })
    expect(seen.length).toBe(result.chunks)
    expect(seen[0].index).toBe(0)
    expect(seen[0].startSeconds).toBe(0)
    expect(seen[0].chars).toBeLessThanOrEqual(FIRST_CHUNK_CHARS)
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i].index).toBe(i)
      // Chunk starts where the previous ended: offset math clients
      // use to map global position to chunk + offset.
      expect(seen[i].startSeconds).toBeCloseTo(
        seen[i - 1].startSeconds + seen[i - 1].durationSeconds,
        2
      )
      expect(seen[i].charStart).toBeGreaterThan(seen[i - 1].charStart)
    }
    const last = seen[seen.length - 1]
    expect(last.startSeconds + last.durationSeconds).toBeCloseTo(
      result.durationSeconds,
      1
    )
    // Alignment accumulated across chunks stays monotonic.
    const words = result.alignment.words
    for (let i = 1; i < words.length; i++) {
      expect(words[i].start).toBeGreaterThanOrEqual(words[i - 1].start)
    }
  })

  it('reused chunks are not re-synthesized and keep global timing', async () => {
    const config = ttsConfig({})
    const first = await renderTts(longText, config)
    const chunks = chunkTextForSpeech(longText)
    // Simulate a retry after chunk 0 finished: reuse returns its
    // audio; onChunk must flag it reused, timing unchanged.
    const seen = []
    const second = await renderTts(longText, config, {
      reuseChunk: async (index, text) =>
        index === 0
          ? {
              audio: mockChunk(text).audio,
              durationSeconds: mockChunk(text).duration,
              words: [],
            }
          : null,
      onChunk: async (chunk) => seen.push(chunk),
    })
    expect(seen[0].reused).toBe(true)
    expect(seen[1].reused).toBe(false)
    expect(second.durationSeconds).toBeCloseTo(first.durationSeconds, 1)
    expect(chunks.length).toBe(second.chunks)
  })

  it('chunk cache round-trips and rejects mismatched text/mock', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tts-chunk-'))
    try {
      const config = { ...ttsConfig({}), cacheDir: dir }
      const text = 'Hello chunk cache. This is chunk zero.'
      const chunk = mockChunk(text)
      await writeTtsChunkCache(
        config,
        'article1',
        'key123',
        {
          info: {
            index: 0,
            chars: text.length,
            charStart: 0,
            startSeconds: 0,
            durationSeconds: chunk.duration,
          },
          audio: chunk.audio,
          words: [],
          reused: false,
        },
        text
      )
      const hit = await readTtsChunkCache(config, 'article1', 'key123', 0, text)
      expect(hit).not.toBeNull()
      expect(hit.audio.equals(chunk.audio)).toBe(true)
      // Different text under the same key: no reuse.
      expect(
        await readTtsChunkCache(config, 'article1', 'key123', 0, 'Other text.')
      ).toBeNull()
      // Live config must not reuse mock chunks.
      const live = {
        ...ttsConfig({ ELEVENLABS_API_KEY: 'test-key' }),
        cacheDir: dir,
      }
      expect(
        await readTtsChunkCache(live, 'article1', 'key123', 0, text)
      ).toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('legacy cache key is unchanged, so ready renders never re-bill', () => {
    // Pre-progressive formula: hash of model/voice/format/text (or
    // mock/text). If this changes, every ready render re-renders.
    const live = ttsConfig({ ELEVENLABS_API_KEY: 'test-key' })
    const expected = createHash('sha256')
      .update(`${live.modelId}\n${live.voiceId}\n${live.outputFormat}\nhello`)
      .digest('hex')
      .slice(0, 16)
    expect(ttsCacheKey('hello', live)).toBe(expected)
    const mock = ttsConfig({})
    const expectedMock = createHash('sha256')
      .update('mock\nhello')
      .digest('hex')
      .slice(0, 16)
    expect(ttsCacheKey('hello', mock)).toBe(expectedMock)
  })
})


describe('auto-prepare buffer selection', () => {
  const cand = (id, status, minutes, extra = {}) => ({
    id,
    status,
    fetchStatus: 'ok',
    wordCount: minutes * 150,
    readingMinutes: minutes,
    ...extra,
  })

  it('prepares top article alone when it is >= 30 min', () => {
    expect(
      selectAutoPrepare([cand('a', 'none', 35), cand('b', 'none', 10)])
    ).toEqual(['a'])
  })

  it('prepares two short articles, stops at two even under target', () => {
    expect(
      selectAutoPrepare([
        cand('a', 'none', 10),
        cand('b', 'none', 10),
        cand('c', 'none', 10),
      ])
    ).toEqual(['a', 'b'])
  })

  it('ready/rendering count toward the buffer whoever started them', () => {
    expect(
      selectAutoPrepare([cand('a', 'ready', 35), cand('b', 'none', 10)])
    ).toEqual([])
    expect(
      selectAutoPrepare([
        cand('a', 'ready', 10),
        cand('b', 'rendering', 10),
        cand('c', 'none', 10),
      ])
    ).toEqual([])
    expect(
      selectAutoPrepare([cand('a', 'ready', 10), cand('b', 'none', 25)])
    ).toEqual(['b'])
  })

  it('skips failed renders without retrying, next candidate fills in', () => {
    expect(
      selectAutoPrepare([
        cand('a', 'failed', 20),
        cand('b', 'none', 20),
        cand('c', 'none', 20),
      ])
    ).toEqual(['b', 'c'])
  })

  it('skips articles without speakable text', () => {
    expect(
      selectAutoPrepare([
        cand('a', 'none', 20, { fetchStatus: 'failed' }),
        cand('b', 'none', 20, { wordCount: 0 }),
        cand('c', 'none', 20),
      ])
    ).toEqual(['c'])
  })

  it('empty queue and all-ready buffer start nothing', () => {
    expect(selectAutoPrepare([])).toEqual([])
    expect(selectAutoPrepare([cand('a', 'ready', 20)])).toEqual([])
  })

  it('duration estimate prefers actual, then chars, then words', () => {
    expect(estimatedAudioSeconds(cand('a', 'ready', 10, { durationSeconds: 123 }))).toBe(123)
    expect(estimatedAudioSeconds({ id: 'a', status: 'none', chars: 30000 })).toBe(2000)
    expect(estimatedAudioSeconds(cand('a', 'none', 10))).toBe(600)
  })

  it('kill switch', () => {
    expect(autoPrepareEnabled({})).toBe(true)
    expect(autoPrepareEnabled({ TTS_AUTO_PREPARE: '0' })).toBe(false)
    expect(autoPrepareEnabled({ TTS_AUTO_PREPARE: 'false' })).toBe(false)
    expect(autoPrepareEnabled({ TTS_AUTO_PREPARE: '1' })).toBe(true)
  })
})

describe('extractArticleImages', () => {
  const md = [
    'Opening paragraph.',
    '',
    '![A chart](https://example.com/chart.png)',
    '',
    'Caption for the chart.',
    '',
    'Middle text with [![linked](https://example.com/photo.jpg)](https://example.com/post) inline.',
    '',
    '<img src="https://example.com/raw.webp" alt="raw one">',
    '',
    '![dupe](https://example.com/chart.png)',
    '',
    '![pixel](https://example.com/tracking-pixel.gif)',
    '',
    '![icon](https://example.com/icon.svg)',
    '',
    '![relative](/local.png)',
  ].join('\n')

  it('finds content images in order, deduped, decorative skipped', () => {
    const images = extractArticleImages(md)
    expect(images.map((i) => i.url)).toEqual([
      'https://example.com/chart.png',
      'https://example.com/photo.jpg',
      'https://example.com/raw.webp',
    ])
    expect(images[0].alt).toBe('A chart')
    expect(images[0].context).toContain('Caption for the chart')
    expect(images[2].alt).toBe('raw one')
  })

  it('caps the number of images per article', () => {
    const many = Array.from(
      { length: MAX_TTS_IMAGES + 5 },
      (_, i) => `![i${i}](https://example.com/${i}.png)`
    ).join('\n\n')
    expect(extractArticleImages(many)).toHaveLength(MAX_TTS_IMAGES)
    expect(extractArticleImages(many, 3)).toHaveLength(3)
  })

  it('kill switch', () => {
    expect(imageDescriptionsEnabled({})).toBe(true)
    expect(imageDescriptionsEnabled({ TTS_IMAGE_DESCRIPTIONS: '0' })).toBe(false)
    expect(imageDescriptionsEnabled({ TTS_IMAGE_DESCRIPTIONS: 'false' })).toBe(false)
    expect(imageDescriptionsEnabled({ TTS_IMAGE_DESCRIPTIONS: '1' })).toBe(true)
  })
})

describe('spokenTextForArticle with image descriptions', () => {
  const article = {
    title: 'My Title',
    markdown: [
      'First paragraph here.',
      '',
      '![A chart](https://example.com/chart.png)',
      '',
      'Second paragraph follows.',
    ].join('\n'),
  }

  it('inserts the description at the image position', () => {
    const text = spokenTextForArticle(
      article,
      new Map([
        ['https://example.com/chart.png', 'Sales rise through the year.'],
      ])
    )
    const first = text.indexOf('First paragraph')
    const image = text.indexOf('Image: Sales rise')
    const second = text.indexOf('Second paragraph')
    expect(first).toBeGreaterThanOrEqual(0)
    expect(image).toBeGreaterThan(first)
    expect(second).toBeGreaterThan(image)
  })

  it('without descriptions the text is exactly as before', () => {
    const plain = spokenTextForArticle(article)
    expect(plain).not.toContain('Image:')
    expect(spokenTextForArticle(article, new Map())).toBe(plain)
    expect(
      spokenTextForArticle(article, new Map([['https://other.example/x.png', 'Nope.']]))
    ).toBe(plain)
  })
})
