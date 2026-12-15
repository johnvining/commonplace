import crypto from 'crypto'

// Scoped save token for the read-later bookmarklet: it can save an
// article and nothing else, so it is safe to embed in a bookmarklet
// that runs on third-party pages. Deliberately separate from the
// full-account cpat_ API tokens, which must never go in a bookmarklet.
// Only the SHA-256 hash is stored; plaintext is shown once at creation.
export const SAVE_TOKEN_PREFIX = 'cpsave_'
export const SAVE_TOKEN_HEADER = 'x-commonplace-save-token'

export function generateSaveToken(): string {
  return SAVE_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url')
}

export function hashSaveToken(plain: string): string {
  return crypto.createHash('sha256').update(plain).digest('hex')
}

export function isSaveTokenFormat(plain: unknown): plain is string {
  return (
    typeof plain === 'string' &&
    plain.startsWith(SAVE_TOKEN_PREFIX) &&
    plain.length > SAVE_TOKEN_PREFIX.length + 20
  )
}

// Constant-time compare of the presented token's hash against the
// stored hash. Anything malformed, missing, or unconfigured is false.
export function verifySaveToken(
  presented: unknown,
  storedHash: string | null | undefined
): boolean {
  if (!isSaveTokenFormat(presented) || !storedHash) return false
  const presentedHash = Buffer.from(hashSaveToken(presented), 'hex')
  let stored: Buffer
  try {
    stored = Buffer.from(storedHash, 'hex')
  } catch {
    return false
  }
  if (stored.length !== presentedHash.length) return false
  return crypto.timingSafeEqual(presentedHash, stored)
}
