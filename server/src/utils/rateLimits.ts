import rateLimit from 'express-rate-limit'
import type { RequestHandler } from 'express'

const noopLimiter: RequestHandler = (_req, _res, next) => next()
const isTest = !!process.env.VITEST

// Brute-force protection on auth endpoints. 10 attempts per 15 min per IP is
// enough headroom for an honest user fat-fingering passwords; bots get cut off
// well before they can sweep a dictionary.
export const authRateLimiter: RequestHandler = isTest
  ? noopLimiter
  : rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 10,
      standardHeaders: true,
      legacyHeaders: false,
      message: { message: 'Too many auth attempts. Try again later.' },
    })

// The bookmarklet save endpoint is reachable cross-origin with only a
// scoped token, so cap it per IP: 30 saves/hour is far above honest
// reading, far below abuse. Message shape matches the endpoint's
// {ok:false, message} errors so the bookmarklet can show it.
export const articleSaveRateLimiter: RequestHandler = isTest
  ? noopLimiter
  : rateLimit({
      windowMs: 60 * 60 * 1000,
      max: 30,
      standardHeaders: true,
      legacyHeaders: false,
      message: { ok: false, message: 'Too many saves. Try again later.' },
    })
