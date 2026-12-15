// Pure tests for the bookmarklet save token + extraction upgrade
// decision: no setup.js, no Mongo, no network.
import { describe, expect, it } from 'vitest'
import {
  generateSaveToken,
  hashSaveToken,
  isSaveTokenFormat,
  verifySaveToken,
  SAVE_TOKEN_PREFIX,
} from '../src/utils/saveToken.js'
import { isBetterExtraction } from '../src/utils/articleFetch.js'

describe('save token', () => {
  it('generates cpsave_ tokens with 32 random bytes, unique per call', () => {
    const a = generateSaveToken()
    const b = generateSaveToken()
    expect(a.startsWith(SAVE_TOKEN_PREFIX)).toBe(true)
    // base64url of 32 bytes is 43 chars, no padding.
    expect(a.length).toBe(SAVE_TOKEN_PREFIX.length + 43)
    expect(a).toMatch(/^cpsave_[A-Za-z0-9_-]+$/)
    expect(a).not.toBe(b)
    expect(isSaveTokenFormat(a)).toBe(true)
  })

  it('hashes to sha256 hex and verifies only the right token', () => {
    const token = generateSaveToken()
    const hash = hashSaveToken(token)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(verifySaveToken(token, hash)).toBe(true)
    expect(verifySaveToken(generateSaveToken(), hash)).toBe(false)
    expect(verifySaveToken(token + 'x', hash)).toBe(false)
  })

  it('rejects missing, malformed, full-account, and unconfigured tokens', () => {
    const token = generateSaveToken()
    const hash = hashSaveToken(token)
    expect(verifySaveToken(undefined, hash)).toBe(false)
    expect(verifySaveToken('', hash)).toBe(false)
    expect(verifySaveToken('cpsave_short', hash)).toBe(false)
    // A full-account cpat_ token must never pass as a save token.
    expect(verifySaveToken('cpat_' + 'a'.repeat(43), hash)).toBe(false)
    expect(verifySaveToken(token, null)).toBe(false)
    expect(verifySaveToken(token, undefined)).toBe(false)
    expect(verifySaveToken(token, 'not-hex')).toBe(false)
    expect(verifySaveToken(token, hash.slice(0, 32))).toBe(false)
  })
})

describe('isBetterExtraction', () => {
  const ex = (fetchStatus, wordCount) => ({ fetchStatus, wordCount })
  const got = (status, wordCount) => ({ status, wordCount })

  it('upgrades a failed shell with anything real (the WSJ retry)', () => {
    expect(isBetterExtraction(ex('failed', 0), got('ok', 900))).toBe(true)
    expect(isBetterExtraction(ex('failed', 0), got('partial', 40))).toBe(true)
    expect(isBetterExtraction(ex('failed', 0), got('failed', 0))).toBe(false)
  })

  it('never clobbers a good body with a worse extraction', () => {
    expect(isBetterExtraction(ex('ok', 900), got('failed', 0))).toBe(false)
    expect(isBetterExtraction(ex('ok', 900), got('partial', 2000))).toBe(false)
    expect(isBetterExtraction(ex('partial', 200), got('failed', 0))).toBe(false)
  })

  it('within a rank, more words wins and equal is a no-op', () => {
    expect(isBetterExtraction(ex('ok', 900), got('ok', 1200))).toBe(true)
    expect(isBetterExtraction(ex('ok', 900), got('ok', 900))).toBe(false)
    expect(isBetterExtraction(ex('ok', 900), got('ok', 300))).toBe(false)
    expect(isBetterExtraction(ex('partial', 200), got('partial', 350))).toBe(true)
    expect(isBetterExtraction(ex('partial', 200), got('ok', 150))).toBe(true)
  })
})
