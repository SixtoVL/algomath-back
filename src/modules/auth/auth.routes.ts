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

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
})

const changePasswordSchema = z.object({
  newPassword: z.string().min(8).max(128),
  currentPassword: z.string().min(1).optional(),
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

export const authRouter = Router()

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
  const activos = await db('refresh_token')
    .where({ user_id: user.id })
    .whereNull('revoked_at')
    .where('expires_at', '>', new Date())
    .orderBy('id', 'desc')
    .pluck('id')
  if (activos.length > user.max_devices) {
    await db('refresh_token')
      .whereIn('id', activos.slice(user.max_devices))
      .update({ revoked_at: new Date() })
  }
  res.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      avatar: user.avatar ?? null,
      role: user.role,
      must_change_password: Boolean(user.must_change_password),
      plan: user.plan ?? null,
      notebooks_enabled: Boolean(user.notebooks_enabled),
      status: user.status,
      created_at: user.created_at,
    },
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

authRouter.post('/change-password', requireAuth, async (req: Request, res: Response) => {
  const parsed = changePasswordSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }
  const user = await db('user')
    .select('id', 'password_hash', 'must_change_password')
    .where({ id: req.user?.id })
    .first()
  if (!user) {
    throw createError('No autenticado', 401, 'UNAUTHENTICATED')
  }
  if (!user.must_change_password) {
    if (!parsed.data.currentPassword) {
      throw createError('Ingresa tu contraseña actual', 400, 'VALIDATION_ERROR')
    }
    const valid = await verifyPassword(parsed.data.currentPassword, user.password_hash)
    if (!valid) {
      throw createError('La contraseña actual no es correcta', 400, 'VALIDATION_ERROR')
    }
  }
  const passwordHash = await hashPassword(parsed.data.newPassword)
  await db('user')
    .where({ id: user.id })
    .update({ password_hash: passwordHash, must_change_password: false })
  res.json({ ok: true })
})

authRouter.get('/me', requireAuth, async (req: Request, res: Response) => {
  const user = await db('user')
    .join('role', 'role.id', 'user.role_id')
    .select(
      'user.id',
      'user.email',
      'user.name',
      'user.avatar',
      'user.must_change_password',
      'user.plan',
      'user.notebooks_enabled',
      'user.status',
      'user.created_at',
      'role.name as role',
    )
    .where({ 'user.id': req.user?.id })
    .first()
  if (!user) {
    throw createError('No autenticado', 401, 'UNAUTHENTICATED')
  }
  res.json({ user: { ...user, notebooks_enabled: Boolean(user.notebooks_enabled) } })
})
