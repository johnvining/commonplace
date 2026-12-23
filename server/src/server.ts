import compression from 'compression'
import express from 'express'
import { json, urlencoded } from 'body-parser'
import morgan from 'morgan'
import helmet from 'helmet'
import config from './config'
import cors from 'cors'
import { connect } from './utils/db'
import { TOTAL_COUNT_HEADER } from './utils/pagination'
import Note from './resources/note/note.model'
import noteRouter from './resources/note/note.router'
import authRouter from './resources/auth/auth.router'
import ideaRouter from './resources/idea/idea.router'
import workRouter from './resources/work/work.router'
import pileRouter from './resources/pile/pile.router'
import nickRouter from './resources/nick/nick.router'
import pinRouter from './resources/pin/pin.router'
import linkRouter from './resources/link/link.router'
import maintenanceRouter from './resources/maintenance/maintenance.router'
import userRouter from './resources/user/user.router'
import statsRouter from './resources/stats/stats.router'
import timeRouter from './resources/time/time.router'
import scanRouter from './resources/scan/scan.router'
import articleRouter from './resources/article/article.router'
import editionRouter from './resources/edition/edition.router'
import looseEndsRouter from './resources/looseEnds/looseEnds.router'
import { scheduleEdition } from './resources/edition/edition.service.js'
import pdfRouter from './resources/pdf/pdf.router'
import writingRouter from './resources/writing/writing.router'
import { reqPublicSaveArticle } from './resources/article/article.controllers.js'
import { articleSaveRateLimiter } from './utils/rateLimits.js'
import { reqAuthenticate } from './resources/user/user.controllers.js'
import cookieParser from 'cookie-parser'
import fileUpload from 'express-fileupload'
import { requireXhr } from './utils/requireXhr.js'
import { scheduleEmbeddingRefresh } from './utils/embeddingRefresh.js'
import { ensureTtsBuffer } from './resources/article/articleTts.controllers.js'

export const app = express()

app.disable('x-powered-by')
// helmet sets a sensible default of security headers (X-Content-Type-Options,
// Referrer-Policy, etc.). The API only serves JSON + images, never inline HTML,
// so we can be aggressive with the CSP. The frontend is served separately by
// nginx (or Parcel in dev) — that bundle's index.html has its own scripts.
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        // Image responses come from this API; everything else is denied.
        imgSrc: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'same-site' },
  })
)
app.use(compression())

// Image uploads: 20 MB cap. PDF uploads skip this — books run far
// past 20 MB, so the pdf router carries its own 200 MB middleware.
const imageUpload = fileUpload({
  createParentPath: true,
  limits: { fileSize: 20 * 1024 * 1024 },
  abortOnLimit: true,
  useTempFiles: true,
  // No safeFileNames/preserveExtension: together they stripped the dot
  // and re-split the last 3 letters ("kids.jpeg" -> "kidsj.peg"). The
  // upload handler makes the stored name safe itself.
})
app.use((req, res, next) => {
  if (req.path === '/api/pdf' || req.path.startsWith('/api/pdf/')) {
    return next()
  }
  return imageUpload(req, res, next)
})

// The one cross-origin endpoint: POST /api/article/save, used by the
// read-later bookmarklet running on a logged-in third-party page. It
// reflects any Origin (no credentials — the scoped save-token header
// is the credential, and a cross-origin form cannot set it, which is
// also why this route is exempt from requireXhr). Every other route
// keeps the same-origin CORS/CSRF/auth behaviour below. The OPTIONS
// handler must register before the global cors middleware, which
// would otherwise answer the preflight without these headers.
const articleSaveCors = cors({
  origin: true,
  credentials: false,
  methods: ['POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'X-Commonplace-Save-Token'],
})
app.options('/api/article/save', articleSaveCors)

app.use(cors({
  origin: config.isDev ? true : false, // reflect request origin in dev; same-origin in prod via nginx
  credentials: true,
  exposedHeaders: [TOTAL_COUNT_HEADER],
}))
app.use(json({ limit: '5mb' }))
app.use(urlencoded({ extended: true, limit: '5mb' }))
if (!process.env.VITEST) app.use(morgan('dev'))

app.use(cookieParser())
// Public bookmarklet save: before requireXhr and reqAuthenticate, by
// design. Token check + rate limit live in the handler/limiter.
app.post(
  '/api/article/save',
  articleSaveCors,
  articleSaveRateLimiter,
  reqPublicSaveArticle
)
app.use('/api', requireXhr)

app.use('/api/user', userRouter)
// Everything else under /api needs a signed-in user. (Was app.all('*'),
// which registers a catch-all route rather than middleware.)
app.use('/api', reqAuthenticate)

app.use('/api/note', noteRouter)
app.use('/api/auth', authRouter)
app.use('/api/idea', ideaRouter)
app.use('/api/work', workRouter)
app.use('/api/pile', pileRouter)
app.use('/api/nick', nickRouter)
app.use('/api/pin', pinRouter)
app.use('/api/link', linkRouter)
app.use('/api/stats', statsRouter)
app.use('/api/time', timeRouter)
app.use('/api/maintenance', maintenanceRouter)
app.use('/api/scan', scanRouter)
app.use('/api/article', articleRouter)
app.use('/api/edition', editionRouter)
app.use('/api/loose-ends', looseEndsRouter)
app.use('/api/pdf', pdfRouter)
app.use('/api/writing', writingRouter)

export const start = async () => {
  try {
    console.log('Connecting to Mongo...')
    await connect()

    await Note.syncIndexes()
  } catch (e) {
    // No Mongo means every route would 500. Crash hard so the supervisor
    // (systemd / docker / pm2) restarts us instead of serving broken
    // requests indefinitely.
    console.error('Failed to start: could not connect to Mongo', e)
    process.exit(1)
  }

  console.log('Listening...')
  const server = app.listen(config.port, () => {
    console.log(`REST API on http://localhost:${config.port}/api`)
  })

  // Pick up notes left stale when the server last stopped (#373)
  scheduleEmbeddingRefresh()
  // Edition: once-a-day RSS fetch + frozen newspaper.
  scheduleEdition()

  // Auto-prepare listening buffer: top 1-2 unread articles, ~30 min
  // (see ensureTtsBuffer; TTS_AUTO_PREPARE=0 disables).
  void ensureTtsBuffer('startup')

  // server.close() refuses to terminate while a request is in flight —
  // long OpenAI calls (OCR / bulk embed) can hold the socket for tens of
  // seconds. Force-exit after the timeout so a stuck request never blocks
  // a deploy or reboot indefinitely.
  const SHUTDOWN_TIMEOUT_MS = 15_000
  let shuttingDown = false
  const shutdown = (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`Received ${signal}, shutting down...`)
    const killer = setTimeout(() => {
      console.error('Shutdown timeout reached, forcing exit')
      process.exit(1)
    }, SHUTDOWN_TIMEOUT_MS)
    killer.unref()
    server.close(() => {
      clearTimeout(killer)
      process.exit(0)
    })
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

