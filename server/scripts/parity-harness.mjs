// Shared boot for the parity CLI scripts (U0) — test harness only.
//
// Mirrors server/test/setup.js outside vitest: an in-memory Mongo, the
// compiled app from server/dist (run `npm run build` in server/ first),
// the OpenAI key blanked, and a supertest agent logged in as the fixture
// user through the real login endpoint (bcrypt cost 4, as in setup.js).
//
// The vitest suite does not use this file: server/test/paritySeed.test.js
// boots through setup.js (src via vitest) and only shares
// parity-seed-core.mjs with these CLIs (dist via node).

process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY ?? ''

import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

export const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const repoRoot = path.resolve(serverDir, '..')

export async function bootParityHarness() {
  const distServer = path.join(serverDir, 'dist', 'server.js')
  if (!fs.existsSync(distServer)) {
    throw new Error('server/dist/server.js not found — run `npm run build` in server/ first')
  }
  const { MongoMemoryServer } = await import('mongodb-memory-server')
  const mongoose = (await import('mongoose')).default
  const request = (await import('supertest')).default
  const bcrypt = (await import('bcryptjs')).default

  const mongoServer = await MongoMemoryServer.create()
  await mongoose.connect(mongoServer.getUri())

  // swc compiles to CommonJS; dynamic import double-wraps default exports.
  const unwrapDefault = (m) => m.default?.default ?? m.default ?? m
  const serverMod = await import(distServer)
  const app = serverMod.app ?? serverMod.default?.app
  if (!app) throw new Error('dist/server.js did not export `app` — run `npm run build` in server/')
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()))

  const config = unwrapDefault(await import(path.join(serverDir, 'dist', 'config', 'index.js')))
  config.secrets.openaikey = ''
  // Isolate seeded image uploads from the dev image store.
  const imageStoreRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cp-parity-images-'))
  config.imageStorePath = imageStoreRoot

  const User = unwrapDefault(await import(path.join(serverDir, 'dist', 'resources', 'user', 'user.model.js')))
  const hash = await bcrypt.hash('testpass', 4)
  await User.updateOne(
    { username: 'commonplace' },
    { $setOnInsert: { username: 'commonplace', password: hash } },
    { upsert: true }
  )
  const agent = request.agent(app)
  // Outside vitest the app's requireXhr CSRF check applies (setup.js relies
  // on its VITEST bypass). Send the header like every real client does.
  for (const method of ['post', 'put', 'patch', 'delete']) {
    const original = agent[method].bind(agent)
    agent[method] = (...args) => original(...args).set('X-Requested-With', 'XMLHttpRequest')
  }
  await agent.post('/api/user/auth').send({ username: 'commonplace', password: 'testpass' }).expect(201)

  return {
    app,
    agent,
    mongoose,
    imageStoreRoot,
    async close() {
      await mongoose.disconnect()
      await mongoServer.stop()
      await fs.promises.rm(imageStoreRoot, { recursive: true, force: true })
    },
  }
}

export async function writeParityArtifacts(outDir, manifest, golden) {
  const goldenDir = path.join(outDir, 'golden')
  await fs.promises.mkdir(goldenDir, { recursive: true })
  await fs.promises.writeFile(path.join(outDir, 'fixtures.json'), JSON.stringify(manifest, null, 2) + '\n')
  for (const [name, body] of Object.entries(golden)) {
    await fs.promises.writeFile(path.join(goldenDir, name), JSON.stringify(body, null, 2) + '\n')
  }
}

export function parseOutArg(argv, fallback) {
  const i = argv.indexOf('--out')
  return i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : fallback
}
