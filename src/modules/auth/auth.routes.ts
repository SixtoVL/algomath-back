import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { authLimiter } from '../../middleware/rateLimit.js'
import { clearAuthCookies, REFRESH_COOKIE, setAuthCookies } from '../../shared/cookies.js'
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../../shared/jwt.js'
import { hashPassword, verifyPassword } from '../../shared/passwords.js'
import { hashToken } from '../../shared/tokens.js'

const registerSchema = z.object({
  token: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  password: z.string().min(8).max(128),
})

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
})

function refreshExpiry(): Date {
  return new Date(Date.now() + 30 * 86400 * 1000)
}

async function issueSession(
  res: Response,
  user: { id: number; role: string; email: string },
  ctx: { userAgent?: string; ip?: string },
): Promise<void> {
  const access = await signAccessToken({ sub: user.id, role: user.role })
  const refresh = await signRefreshToken(user.id)
  await db('refresh_token').insert({
    user_id: user.id,
    token_hash: hashToken(refresh),
    expires_at: refreshExpiry(),
    user_agent: ctx.userAgent ?? null,
    ip: ctx.ip ?? null,
  })
  setAuthCookies(res, { access, refresh })
}

async function findValidInvitation(token: string) {
  const invitation = await db('invitation')
    .where({ token_hash: hashToken(token) })
    .whereNull('accepted_at')
    .first()
  if (!invitation || new Date(invitation.expires_at).getTime() < Date.now()) {
    return null
  }
  return invitation
}

export const authRouter = Router()

authRouter.get('/invitation', async (req: Request, res: Response) => {
  const token = String(req.query.token ?? '')
  const invitation = token ? await findValidInvitation(token) : null
  if (!invitation) {
    throw createError('Invitación inválida o expirada', 410, 'INVITATION_INVALID')
  }
  const role = await db('role').where({ id: invitation.role_id }).first()
  res.json({ invitation: { email: invitation.email, role: role?.name } })
})

authRouter.post('/register', authLimiter, async (req: Request, res: Response) => {
  const parsed = registerSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }

  const invitation = await findValidInvitation(parsed.data.token)
  if (!invitation) {
    throw createError('Invitación inválida o expirada', 403, 'FORBIDDEN')
  }

  const taken = await db('user').where({ email: invitation.email }).first()
  if (taken) {
    throw createError('Ese email ya tiene cuenta', 409, 'CONFLICT')
  }

  const role = await db('role').where({ id: invitation.role_id }).first()
  const passwordHash = await hashPassword(parsed.data.password)
  const [userId] = await db('user').insert({
    email: invitation.email,
    password_hash: passwordHash,
    name: parsed.data.name,
    role_id: invitation.role_id,
    status: 'ACTIVE',
  })
  await db('invitation').where({ id: invitation.id }).update({ accepted_at: new Date() })

  await issueSession(
    res,
    { id: userId, role: role?.name ?? 'USER', email: invitation.email },
    { userAgent: req.get('user-agent') ?? undefined, ip: req.ip },
  )
  res
    .status(201)
    .json({ user: { id: userId, email: invitation.email, name: parsed.data.name } })
})

authRouter.post('/login', authLimiter, async (req: Request, res: Response) => {
  const parsed = loginSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }

  const email = parsed.data.email.toLowerCase()
  const user = await db('user')
    .join('role', 'role.id', 'user.role_id')
    .select('user.*', 'role.name as role')
    .where({ 'user.email': email })
    .first()

  if (!user || user.status !== 'ACTIVE') {
    throw createError('Credenciales inválidas', 401, 'UNAUTHENTICATED')
  }
  const ok = await verifyPassword(parsed.data.password, user.password_hash)
  if (!ok) {
    throw createError('Credenciales inválidas', 401, 'UNAUTHENTICATED')
  }

  await issueSession(
    res,
    { id: user.id, role: user.role, email: user.email },
    { userAgent: req.get('user-agent') ?? undefined, ip: req.ip },
  )
  res.json({
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
  })
})

authRouter.post('/refresh', authLimiter, async (req: Request, res: Response) => {
  const raw = req.cookies?.[REFRESH_COOKIE] as string | undefined
  if (!raw) {
    throw createError('No autenticado', 401, 'UNAUTHENTICATED')
  }

  let userId: number
  try {
    userId = await verifyRefreshToken(raw)
  } catch {
    throw createError('Sesión inválida o expirada', 401, 'UNAUTHENTICATED')
  }

  const stored = await db('refresh_token')
    .where({ token_hash: hashToken(raw) })
    .whereNull('revoked_at')
    .first()
  if (!stored || new Date(stored.expires_at).getTime() < Date.now()) {
    throw createError('Sesión inválida o expirada', 401, 'UNAUTHENTICATED')
  }

  const user = await db('user')
    .join('role', 'role.id', 'user.role_id')
    .select('user.*', 'role.name as role')
    .where({ 'user.id': userId })
    .first()
  if (!user || user.status !== 'ACTIVE') {
    throw createError('Sesión inválida o expirada', 401, 'UNAUTHENTICATED')
  }

  await db('refresh_token').where({ id: stored.id }).update({ revoked_at: new Date() })
  await issueSession(
    res,
    { id: user.id, role: user.role, email: user.email },
    { userAgent: req.get('user-agent') ?? undefined, ip: req.ip },
  )
  res.json({ ok: true })
})

authRouter.post('/logout', async (req: Request, res: Response) => {
  const raw = req.cookies?.[REFRESH_COOKIE] as string | undefined
  if (raw) {
    await db('refresh_token')
      .where({ token_hash: hashToken(raw) })
      .update({ revoked_at: new Date() })
  }
  clearAuthCookies(res)
  res.json({ ok: true })
})

authRouter.get('/me', requireAuth, async (req: Request, res: Response) => {
  const user = await db('user')
    .join('role', 'role.id', 'user.role_id')
    .select('user.id', 'user.email', 'user.name', 'user.avatar', 'role.name as role')
    .where({ 'user.id': req.user?.id })
    .first()
  if (!user) {
    throw createError('No autenticado', 401, 'UNAUTHENTICATED')
  }
  res.json({ user })
})
