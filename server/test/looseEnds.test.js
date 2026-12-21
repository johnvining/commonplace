// Pure tests for send-to-Loose-Ends payload/body. No network.
// Run alone: npx vitest run test/looseEnds.test.js
import { describe, expect, it } from 'vitest'
import {
  looseEndsBody,
  validateLooseEndsSend,
} from '../src/resources/looseEnds/looseEnds.pure.js'

describe('validateLooseEndsSend', () => {
  it('accepts an article send', () => {
    const r = validateLooseEndsSend({
      kind: 'article',
      title: 'Headline',
      url: 'https://example.com/a',
      outlet: 'Outlet',
      source: 'edition',
      clientId: 'abc-123',
    })
    expect(r.ok).toBe(true)
    expect(r.value.source).toBe('edition')
  })
  it('rejects missing clientId, bad url, empty highlight', () => {
    expect(validateLooseEndsSend({ url: 'https://x.co' }).ok).toBe(false)
    expect(
      validateLooseEndsSend({ url: 'ftp://x.co', clientId: 'a' }).ok
    ).toBe(false)
    expect(
      validateLooseEndsSend({ kind: 'highlight', clientId: 'a' }).ok
    ).toBe(false)
    expect(validateLooseEndsSend({ clientId: 'a' }).ok).toBe(false)
  })
})

describe('looseEndsBody', () => {
  it('article: headline, outlet, url', () => {
    expect(
      looseEndsBody({
        kind: 'article',
        title: 'Headline',
        outlet: 'Outlet',
        url: 'https://example.com/a',
        source: 'edition',
        clientId: 'a',
      })
    ).toBe('Headline — Outlet\nhttps://example.com/a')
  })
  it('highlight: quoted text, attribution, url', () => {
    expect(
      looseEndsBody({
        kind: 'highlight',
        text: 'the passage',
        title: 'Headline',
        url: 'https://example.com/a',
        source: 'read-later',
        clientId: 'a',
      })
    ).toBe('"the passage"\n— Headline\nhttps://example.com/a')
  })
})
