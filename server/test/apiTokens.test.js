import { describe, expect, it } from 'vitest'
import crypto from 'crypto'
import { api, authedAgent } from './setup.js'

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex')

async function createToken(agent, body = { name: 'Test CLI' }) {
  const res = await agent.post('/api/user/api-tokens').send(body).expect(201)
  return res.body.data
}

describe('personal API tokens (#422)', () => {
  it('mints a token shown once and stores only its hash', async () => {
    const agent = await authedAgent()
    const created = await createToken(agent)
    expect(created.token).toMatch(/^cpat_/)
    expect(created.prefix).toBe(created.token.slice(0, 13))
    expect(created.name).toBe('Test CLI')
    expect(created.revokedAt).toBeNull()

    const ApiToken = (await import('../src/resources/user/apiToken.model.js')).default
    const stored = await ApiToken.findById(created.id).lean()
    expect(stored.tokenHash).toBe(sha256(created.token))
    expect(JSON.stringify(stored)).not.toContain(created.token)

    const list = await agent.get('/api/user/api-tokens').expect(200)
    expect(list.body.data).toHaveLength(1)
    expect(list.body.data[0]).not.toHaveProperty('token')
    expect(list.body.data[0]).not.toHaveProperty('tokenHash')
  })

  it('authenticates as Bearer and as the jwt cookie (the CLI slot)', async () => {
    const agent = await authedAgent()
    const { token } = await createToken(agent)
    const raw = await api()
    await raw.get('/api/user/me').set('Authorization', `Bearer ${token}`).expect(200)
    await raw
      .post('/api/auth/')
      .set('Cookie', `jwt=${token}`)
      .send({ name: 'Via Token' })
      .expect(201)
    await raw.get('/api/user/me').set('Authorization', 'Bearer cpat_wrong').expect(401)
    await raw.get('/api/user/me').expect(401)
  })

  it('does not let a token mint or list other tokens', async () => {
    const agent = await authedAgent()
    const { token } = await createToken(agent)
    const raw = await api()
    await raw
      .post('/api/user/api-tokens')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Second' })
      .expect(403)
    await raw.get('/api/user/api-tokens').set('Authorization', `Bearer ${token}`).expect(403)
  })

  it('revokes by id, and a token can revoke itself through logout', async () => {
    const agent = await authedAgent()
    const first = await createToken(agent, { name: 'First' })
    const second = await createToken(agent, { name: 'Second' })
    const raw = await api()

    await agent.delete(`/api/user/api-tokens/${first.id}`).expect(200)
    await raw.get('/api/user/me').set('Authorization', `Bearer ${first.token}`).expect(401)
    await agent.delete(`/api/user/api-tokens/${first.id}`).expect(404)

    // A token cannot revoke a different token, but logout revokes itself.
    const third = await createToken(agent, { name: 'Third' })
    await raw
      .delete(`/api/user/api-tokens/${third.id}`)
      .set('Authorization', `Bearer ${second.token}`)
      .expect(403)
    await raw.post('/api/user/logout').set('Authorization', `Bearer ${second.token}`).expect(200)
    await raw.get('/api/user/me').set('Authorization', `Bearer ${second.token}`).expect(401)
    await raw.get('/api/user/me').set('Authorization', `Bearer ${third.token}`).expect(200)
  })

  it('rejects expired tokens and tokens from before a token-version bump', async () => {
    const agent = await authedAgent()
    const created = await createToken(agent)
    const raw = await api()
    const ApiToken = (await import('../src/resources/user/apiToken.model.js')).default
    await ApiToken.updateOne({ _id: created.id }, { expiresAt: new Date(Date.now() - 1000) })
    await raw.get('/api/user/me').set('Authorization', `Bearer ${created.token}`).expect(401)

    const fresh = await createToken(agent, { name: 'Fresh' })
    await raw.get('/api/user/me').set('Authorization', `Bearer ${fresh.token}`).expect(200)
    const User = (await import('../src/resources/user/user.model.js')).default
    await User.updateMany({}, { $inc: { tokenVersion: 1 } })
    await raw.get('/api/user/me').set('Authorization', `Bearer ${fresh.token}`).expect(401)
  })

  it('validates the create body', async () => {
    const agent = await authedAgent()
    await agent.post('/api/user/api-tokens').send({ expiresInDays: 0 }).expect(400)
    await agent.post('/api/user/api-tokens').send({ expiresInDays: 'soon' }).expect(400)
    await agent.post('/api/user/api-tokens').send({ admin: true }).expect(400)
    const soon = await createToken(agent, { name: 'Short', expiresInDays: 7 })
    const days = (new Date(soon.expiresAt).getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(6.9)
    expect(days).toBeLessThan(7.1)
  })
})
