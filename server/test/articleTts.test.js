// Pure tests for the TTS pipeline: no setup.js, no Mongo, no network.
// Mock renders only — the live ElevenLabs path needs a key and is
// verified manually on first use (see README-TTS.md).
import { describe, expect, it } from 'vitest'
import {
  chunkText,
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
