// Pure tests for TTS image descriptions: no setup.js, no Mongo,
// no network, no live LLM. The describe function is always a mock.
import { describe, expect, it } from 'vitest'
import {
  cleanImageDescription,
  imageUrlHash,
  isPrivateIp,
  resolveImageDescriptions,
} from '../src/utils/ttsImages.js'

const MD = [
  'Opening.',
  '',
  '![one](https://example.com/one.png)',
  '',
  '![two](https://example.com/two.png)',
].join('\n')

describe('resolveImageDescriptions', () => {
  it('describes missing images and returns entries to persist', async () => {
    const calls = []
    const { descriptions, newEntries } = await resolveImageDescriptions(
      MD,
      [],
      {
        enabled: true,
        hasKey: true,
        describe: async (image) => {
          calls.push(image.url)
          return `Description of ${image.alt}.`
        },
        log: () => {},
      }
    )
    expect(calls.sort()).toEqual([
      'https://example.com/one.png',
      'https://example.com/two.png',
    ])
    expect(descriptions.get('https://example.com/one.png')).toBe(
      'Description of one.'
    )
    expect(newEntries).toHaveLength(2)
    expect(newEntries.map((e) => e.urlHash).sort()).toEqual(
      [
        imageUrlHash('https://example.com/one.png'),
        imageUrlHash('https://example.com/two.png'),
      ].sort()
    )
  })

  it('cache hits never call the LLM', async () => {
    const cached = [
      {
        urlHash: imageUrlHash('https://example.com/one.png'),
        description: 'Cached one.',
        model: 'gpt-4o-mini',
        createdAt: new Date(),
      },
      {
        urlHash: imageUrlHash('https://example.com/two.png'),
        description: 'Cached two.',
        model: 'gpt-4o-mini',
        createdAt: new Date(),
      },
    ]
    let calls = 0
    const { descriptions, newEntries } = await resolveImageDescriptions(
      MD,
      cached,
      {
        enabled: true,
        hasKey: true,
        describe: async () => {
          calls++
          return 'Should not happen.'
        },
        log: () => {},
      }
    )
    expect(calls).toBe(0)
    expect(newEntries).toHaveLength(0)
    expect(descriptions.get('https://example.com/two.png')).toBe('Cached two.')
  })

  it('a failed image is skipped, the rest still resolve', async () => {
    const logs = []
    const { descriptions, newEntries } = await resolveImageDescriptions(
      MD,
      [],
      {
        enabled: true,
        hasKey: true,
        describe: async (image) => {
          if (image.url.endsWith('one.png')) throw new Error('fetch failed')
          return 'Two is fine.'
        },
        log: (m) => logs.push(m),
      }
    )
    expect(descriptions.has('https://example.com/one.png')).toBe(false)
    expect(descriptions.get('https://example.com/two.png')).toBe('Two is fine.')
    expect(newEntries).toHaveLength(1)
    expect(logs).toHaveLength(1)
  })

  it('kill switch and missing key resolve nothing', async () => {
    let calls = 0
    const describe = async () => {
      calls++
      return 'Nope.'
    }
    for (const deps of [
      { enabled: false, hasKey: true },
      { enabled: true, hasKey: false },
    ]) {
      const { descriptions, newEntries } = await resolveImageDescriptions(
        MD,
        [],
        { ...deps, describe, log: () => {} }
      )
      expect(descriptions.size).toBe(0)
      expect(newEntries).toHaveLength(0)
    }
    expect(calls).toBe(0)
  })
})

describe('cleanImageDescription', () => {
  it('strips markdown and the Image prefix, ends with punctuation', () => {
    expect(cleanImageDescription('Image: **A** chart\nrising')).toBe(
      'A chart rising.'
    )
    expect(cleanImageDescription('')).toBe('')
    expect(cleanImageDescription(null)).toBe('')
  })

  it('caps length at a sentence boundary', () => {
    const long = 'Word '.repeat(300).trim() + '.'
    expect(cleanImageDescription(long).length).toBeLessThanOrEqual(701)
  })
})

describe('isPrivateIp', () => {
  it('blocks private, loopback, link-local, and tailnet ranges', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.1.8',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.1.1',
      '100.75.108.53',
      '0.0.0.0',
      '::1',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      'not-an-ip',
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true)
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
      expect(isPrivateIp(ip), ip).toBe(false)
    }
  })
})
