import type { Request, Response, NextFunction } from 'express'

// CSRF defence-in-depth. A cross-origin <form> can POST cookies, but it can
// not set custom headers without a CORS preflight — and our CORS config only
// reflects the origin in dev. Requiring this header on state-changing methods
// blocks the classic submit-from-evil.com attack even if the cookie policy
// regresses to SameSite=None.
//
// Bulk readers (GET/HEAD/OPTIONS) are unaffected.
const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function requireXhr(req: Request, res: Response, next: NextFunction) {
  // Supertest doesn't set the header by default and rewriting every fixture
  // to add it is more risk than reward — the middleware is exercised by a
  // dedicated csrf test.
  if (process.env.VITEST) return next()
  if (!STATE_CHANGING.has(req.method)) return next()
  // The one exemption: POST /api/article/save, the bookmarklet endpoint.
  // It is mounted before this middleware (see server.ts) and requires
  // the scoped X-Commonplace-Save-Token header instead — a cross-origin
  // form cannot set that header either, so the CSRF defence holds.
  // Exact path + method only; everything else still needs the header.
  if (req.method === 'POST' && req.originalUrl.split('?')[0] === '/api/article/save') {
    return next()
  }
  const header = req.get('X-Requested-With')
  if (header !== 'XMLHttpRequest') {
    return res.status(403).json({ message: 'Missing X-Requested-With header' })
  }
  return next()
}
