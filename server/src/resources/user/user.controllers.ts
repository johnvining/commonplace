import User from '../user/user.model.js'
import Session from './session.model.js'
import ApiToken from './apiToken.model.js'
import Setting from './setting.model.js'
import { pickAllowed } from '../../utils/pickAllowed.js'
import crypto from 'crypto'
import mongoose from 'mongoose'
import bcrypt from 'bcryptjs'
import jwt, { type JwtPayload } from 'jsonwebtoken'
import config from '../../config'
import type { Request, Response, NextFunction } from 'express'


// Cookie lasts 7 days, then re-login. Idle users get logged out within a
// week; active users never do thanks to the sliding refresh below.
const TOKEN_LIFETIME_SECONDS = 7 * 24 * 60 * 60
// Refresh threshold: any authenticated request whose token is older than
// this re-issues a fresh cookie, sliding the 7-day window forward. Set
// well below TOKEN_LIFETIME_SECONDS so steady use never falls off.
const TOKEN_REFRESH_AFTER_SECONDS = 24 * 60 * 60

interface ConfigForCookies {
  isDev: boolean
}

const cookieOptions = (config: ConfigForCookies) => ({
  httpOnly: true,
  sameSite: 'strict' as const,
  secure: !config.isDev,
  maxAge: TOKEN_LIFETIME_SECONDS * 1000,
})

// res.clearCookie writes its own expiry — `maxAge` here is meaningless and
// triggers an Express deprecation warning. Drop it, keep the rest so the
// browser can match the cookie being cleared.
const clearCookieOptions = (config: ConfigForCookies) => ({
  httpOnly: true,
  sameSite: 'strict' as const,
  secure: !config.isDev,
})

function jwtSecret(): string {
  if (!config.secrets.jwt) throw new Error('JWT secret missing from config.secrets.jwt')
  return config.secrets.jwt
}

const expiry = () => new Date(Date.now() + TOKEN_LIFETIME_SECONDS * 1000)

// Personal access tokens (#422) live a year by default, far beyond
// a session's sliding week, so the CLI signs in once and stays in.
const API_TOKEN_PREFIX = 'cpat_'
const API_TOKEN_DEFAULT_DAYS = 365
const API_TOKEN_MAX_DAYS = 3650

const hashApiToken = (plain: string) =>
  crypto.createHash('sha256').update(plain).digest('hex')

const apiTokenView = (doc: {
  _id: unknown
  name: string
  prefix: string
  expiresAt: Date
  lastUsedAt?: Date
  revokedAt?: Date
  createdAt?: Date
}) => ({
  id: String(doc._id),
  name: doc.name,
  prefix: doc.prefix,
  expiresAt: doc.expiresAt,
  lastUsedAt: doc.lastUsedAt ?? null,
  revokedAt: doc.revokedAt ?? null,
  createdAt: doc.createdAt ?? null,
})

// Sign a token for a session and set it as the cookie (#375). A new
// sign-in makes a session; a sliding refresh keeps the same one and
// pushes its expiry forward.
async function signAuthCookie(res: Response, user: { _id: unknown; tokenVersion?: number }, username: string, sessionId?: string) {
  const jti = sessionId ?? crypto.randomUUID()
  if (sessionId) await Session.updateOne({ _id: jti }, { $set: { expiresAt: expiry() } })
  else await Session.create({ _id: jti, user: user._id, expiresAt: expiry() })
  const token = jwt.sign({ id: user._id, username, ver: user.tokenVersion ?? 0 }, jwtSecret(), {
    expiresIn: TOKEN_LIFETIME_SECONDS,
    jwtid: jti,
  })
  res.cookie('jwt', token, cookieOptions(config))
}

// Registration closes for good once any user has existed, recorded as a
// flag, so deleting the only user can't re-open it (#375)
const REGISTRATION_CLOSED = 'registrationClosed'
const closeRegistration = () =>
  Setting.updateOne({ _id: REGISTRATION_CLOSED }, { $set: { value: true } }, { upsert: true })

export const reqRegisterUser = async (req: Request, res: Response) => {
  const { username, password } = req.body
  if (username != 'commonplace' || !password) {
    return res.status(400).json({
      message: 'Username or Password not present',
    })
  }

  // Registration is single-shot: closed once any user has existed (the
  // flag), or while one exists (for databases from before the flag).
  // Independent of the username check above so a future regression that
  // drops it doesn't accidentally re-open the door.
  const closed = await Setting.exists({ _id: REGISTRATION_CLOSED, value: true })
  if (closed || (await User.countDocuments().exec()) > 0) {
    await closeRegistration()
    return res.status(401).json({
      message: 'User already exists',
    })
  }

  try {
    const hash = await bcrypt.hash(password, 12)
    const user = await User.create({ username, password: hash })
    await closeRegistration()
    await signAuthCookie(res, user, username)
    res.status(201).json({ message: 'User successfully created', user: user._id })
  } catch (error: any) {
    res.status(401).json({
      message: 'User not successfully created',
      error: error?.message,
    })
  }
}

export const reqAuthorizeUser = async (req: Request, res: Response) => {
  const { username, password } = req.body
  if (!username || !password) {
    return res.status(400).json({
      message: 'Username or Password not present',
    })
  }

  try {
    const user = await User.findOne({ username })
    if (!user) {
      res.status(400).json({
        message: 'Login not successful',
        error: 'User not found',
      })
    } else {
      const result = await bcrypt.compare(password, user.password)
      if (result) {
        await closeRegistration()
        await signAuthCookie(res, user, username)
        res.status(201).json({
          message: 'User successfully Logged in',
          user: user._id,
        })
      } else {
        res.status(400).json({ message: 'Incorrect password' })
      }
    }
  } catch (error) {
    console.error(error)
    res.status(400).json({ message: 'An error occurred' })
  }
}

async function authenticateApiToken(plain: string, res: Response, next: NextFunction) {
  const record = await ApiToken.findOne({ tokenHash: hashApiToken(plain) }).lean()
  if (!record || record.revokedAt || record.expiresAt < new Date()) {
    return res.status(401).json({ message: 'Signed out; please log in again' })
  }
  const user = await User.findById(record.user, { username: 1, tokenVersion: 1 }).lean()
  if (!user || user.username !== 'commonplace' || (user.tokenVersion ?? 0) !== record.tokenVersion) {
    return res.status(401).json({ message: 'Signed out; please log in again' })
  }
  res.locals.session = {
    id: String(record._id),
    user,
    authMethod: 'api-token',
    apiTokenId: String(record._id),
  }
  // Last-used is bookkeeping, not worth a write per request.
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000)
  if (!record.lastUsedAt || record.lastUsedAt < hourAgo) {
    await ApiToken.updateOne({ _id: record._id }, { $set: { lastUsedAt: new Date() } })
  }
  next()
}

// Express middleware. Errors go to next(): Express 4 doesn't catch a
// rejected promise from middleware, so one would leave the request hanging.
export const reqAuthenticate = (req: Request, res: Response, next: NextFunction) => {
  authenticate(req, res, next).catch(next)
}

async function authenticate(req: Request, res: Response, next: NextFunction) {
  // A personal access token may arrive as a Bearer credential or
  // in the jwt cookie slot (the CLI has always sent its credential
  // that way); its cpat_ prefix tells it from a session JWT.
  const bearer = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1]
  const token = bearer ?? req.cookies.jwt
  if (!token) {
    return res.status(401).json({ message: 'Not authorized, token not available' })
  }
  if (token.startsWith(API_TOKEN_PREFIX)) {
    return authenticateApiToken(token, res, next)
  }
  let decodedToken: JwtPayload | string
  try {
    decodedToken = jwt.verify(token, jwtSecret())
  } catch {
    return res.status(401).json({ message: 'Not authorized' })
  }
  if (typeof decodedToken === 'string') {
    return res.status(401).json({ message: 'Not authorized' })
  }
  if (decodedToken.username != 'commonplace') {
    return res.status(401).json({ message: 'Wrong username' })
  }
  // The token's session must be live and its version current (#375)
  if (!mongoose.isValidObjectId(decodedToken.id) || typeof decodedToken.jti !== 'string') {
    return res.status(401).json({ message: 'Signed out; please log in again' })
  }
  const [session, user] = await Promise.all([
    decodedToken.jti ? Session.findById(decodedToken.jti).lean() : null,
    User.findById(decodedToken.id, { tokenVersion: 1 }).lean(),
  ])
  if (!session || session.revokedAt || session.expiresAt < new Date() || !user || (user.tokenVersion ?? 0) !== decodedToken.ver) {
    return res.status(401).json({ message: 'Signed out; please log in again' })
  }
  res.locals.session = { id: session._id, user, authMethod: 'session' }

  // Sliding refresh: if the token has been around for more than the
  // refresh threshold, re-issue it for the same session. Steady use keeps
  // the user signed in indefinitely; a week idle and it expires for real.
  const issuedAt = typeof decodedToken.iat === 'number' ? decodedToken.iat : null
  const nowSeconds = Math.floor(Date.now() / 1000)
  if (issuedAt && nowSeconds - issuedAt > TOKEN_REFRESH_AFTER_SECONDS) {
    await signAuthCookie(res, user, decodedToken.username, session._id)
  }
  next()
}

export const reqCheckAuth = (req: Request, res: Response) => {
  // Identity, not just liveness: a client pointed at the wrong
  // service can tell from the body, not only from the status.
  res.status(200).json({ ok: true, service: 'commonplace' })
}

// Ends this session: its token stops working at once, wherever it is.
// For a personal access token, logging out revokes that token itself.
export const reqLogout = async (req: Request, res: Response) => {
  if (res.locals.session?.authMethod === 'api-token') {
    await ApiToken.updateOne(
      { _id: res.locals.session.apiTokenId },
      { $set: { revokedAt: new Date() } }
    )
  } else {
    await Session.updateOne({ _id: res.locals.session?.id }, { $set: { revokedAt: new Date() } })
  }
  res.clearCookie('jwt', clearCookieOptions(config))
  res.status(200).end()
}

// Ends every session, this one included, by bumping the token version
export const reqLogoutEverywhere = async (req: Request, res: Response) => {
  await User.updateOne({ _id: res.locals.session?.user?._id }, { $inc: { tokenVersion: 1 } })
  res.clearCookie('jwt', clearCookieOptions(config))
  res.status(200).end()
}

export const reqChangePassword = async (req: Request, res: Response) => {
  const { username, oldPassword, newPassword } = req.body
  let existingUser = await User.findOne({ username: username }).exec()
  if (
    !username ||
    !oldPassword ||
    !newPassword ||
    existingUser == null ||
    username != 'commonplace'
  ) {
    return res.status(400).json({
      message: 'Incorrect parameters',
    })
  }

  let oldPasswordIsRight = await bcrypt.compare(
    oldPassword,
    existingUser.password
  )
  if (!oldPasswordIsRight) {
    return res.status(400).json({ message: 'Error' })
  }

  // A new password cuts off every outstanding token; the caller gets a
  // fresh one so they stay signed in (#375)
  let newPasswordHash = await bcrypt.hash(newPassword, 10)
  const updated = await User.findOneAndUpdate(
    { _id: existingUser._id },
    { password: newPasswordHash, $inc: { tokenVersion: 1 } },
    { new: true }
  )
  if (updated) await signAuthCookie(res, updated, username)

  return res.status(201).json({
    message: 'User successfully updated',
  })
}

// --- Personal access tokens (#422) ---------------------------------
// Minting and listing require a real session: a stolen token must
// not be able to create more tokens or enumerate the others.

const httpError = (status: number, message: string) =>
  Object.assign(new Error(message), { status })

const requireSessionAuth = (res: Response) => {
  if (res.locals.session?.authMethod === 'api-token') {
    throw httpError(403, 'API tokens cannot manage API tokens; sign in with a password')
  }
}

export const reqCreateApiToken = async (req: Request, res: Response) => {
  requireSessionAuth(res)
  const body = pickAllowed<{ name?: string; expiresInDays?: number }>(req.body, [
    'name',
    'expiresInDays',
  ])
  const name = typeof body.name === 'string' && body.name.trim()
    ? body.name.trim()
    : 'API token'
  const days = body.expiresInDays ?? API_TOKEN_DEFAULT_DAYS
  if (!Number.isInteger(days) || days < 1 || days > API_TOKEN_MAX_DAYS) {
    throw httpError(400, `expiresInDays must be a whole number between 1 and ${API_TOKEN_MAX_DAYS}`)
  }
  const userId = res.locals.session?.user?._id
  const user = await User.findById(userId, { tokenVersion: 1 }).lean()
  if (!user) throw httpError(401, 'Signed out; please log in again')

  const plain = API_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url')
  const record = await ApiToken.create({
    user: user._id,
    name: name.slice(0, 80),
    prefix: plain.slice(0, API_TOKEN_PREFIX.length + 8),
    tokenHash: hashApiToken(plain),
    tokenVersion: user.tokenVersion ?? 0,
    expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000),
  })
  // The plaintext is shown exactly once, here.
  return { ...apiTokenView(record.toObject()), token: plain }
}

export const reqListApiTokens = async (req: Request, res: Response) => {
  requireSessionAuth(res)
  const rows = await ApiToken.find({ user: res.locals.session?.user?._id })
    .sort({ createdAt: -1 })
    .lean()
  return rows.map(apiTokenView)
}

export const reqRevokeApiToken = async (req: Request, res: Response) => {
  const id = req.params.id
  // A token may revoke itself; revoking any other needs a session.
  if (
    res.locals.session?.authMethod === 'api-token' &&
    res.locals.session.apiTokenId !== id
  ) {
    throw httpError(403, 'API tokens cannot manage API tokens; sign in with a password')
  }
  const updated = await ApiToken.findOneAndUpdate(
    { _id: id, user: res.locals.session?.user?._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
    { new: true }
  ).lean()
  if (!updated) throw httpError(404, 'API token not found')
  return apiTokenView(updated)
}
