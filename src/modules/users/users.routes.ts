import { randomBytes } from 'node:crypto'
import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { hashPassword } from '../../shared/passwords.js'

const profileSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  avatar: z.string().max(255).optional(),
})

const createUserSchema = z.object({
  email: z.string().email('Email inválido'),
  name: z.string().trim().min(1).max(120),
  role: z.enum(['ADMIN', 'USER']),
  plan: z.enum(['MONTHLY', 'SEMESTRAL', 'ANNUAL']).nullable().optional(),
})

const adminUpdateSchema = z.object({
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  role: z.enum(['ADMIN', 'USER']).optional(),
  plan: z.enum(['MONTHLY', 'SEMESTRAL', 'ANNUAL']).nullable().optional(),
})

function generateTempPassword(): string {
  return randomBytes(7).toString('base64url').slice(0, 10)
}

export const usersRouter = Router()

usersRouter.patch('/me', requireAuth, async (req: Request, res: Response) => {
  const parsed = profileSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }
  await db('user').where({ id: req.user?.id }).update(parsed.data)
  const user = await db('user')
    .join('role', 'role.id', 'user.role_id')
    .select('user.id', 'user.email', 'user.name', 'user.avatar', 'role.name as role')
    .where({ 'user.id': req.user?.id })
    .first()
  res.json({ user })
})

usersRouter.use(requireAuth, requireAdmin)

usersRouter.get('/', async (_req: Request, res: Response) => {
  const rows = await db('user')
    .join('role', 'role.id', 'user.role_id')
    .select(
      'user.id',
      'user.email',
      'user.name',
      'role.name as role',
      'user.status',
      'user.plan',
      'user.must_change_password',
      'user.created_at',
    )
    .orderBy('user.created_at', 'desc')
  res.json({ users: rows })
})

usersRouter.post('/', async (req: Request, res: Response) => {
  const parsed = createUserSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }
  const email = parsed.data.email.toLowerCase()
  const taken = await db('user').where({ email }).first()
  if (taken) {
    throw createError('Ese email ya tiene cuenta', 409, 'CONFLICT')
  }
  const role = await db('role').where({ name: parsed.data.role }).first()
  if (!role) {
    throw createError('Rol inexistente', 400, 'VALIDATION_ERROR')
  }
  const tempPassword = generateTempPassword()
  const passwordHash = await hashPassword(tempPassword)
  const [userId] = await db('user').insert({
    email,
    password_hash: passwordHash,
    name: parsed.data.name,
    role_id: role.id,
    plan: parsed.data.plan ?? null,
    status: 'ACTIVE',
    must_change_password: true,
  })
  const user = await db('user')
    .join('role', 'role.id', 'user.role_id')
    .select(
      'user.id',
      'user.email',
      'user.name',
      'role.name as role',
      'user.status',
      'user.plan',
      'user.must_change_password',
    )
    .where({ 'user.id': userId })
    .first()
  res.status(201).json({ user, tempPassword })
})

usersRouter.post('/:id/reset-password', async (req: Request, res: Response) => {
  const targetId = Number(req.params.id)
  const user = await db('user').where({ id: targetId }).first()
  if (!user) {
    throw createError('Usuario inexistente', 404, 'NOT_FOUND')
  }
  const tempPassword = generateTempPassword()
  const passwordHash = await hashPassword(tempPassword)
  await db('user')
    .where({ id: targetId })
    .update({ password_hash: passwordHash, must_change_password: true })
  await db('refresh_token')
    .where({ user_id: targetId })
    .update({ revoked_at: new Date() })
  res.json({ tempPassword })
})

usersRouter.patch('/:id', async (req: Request, res: Response) => {
  const parsed = adminUpdateSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }
  const targetId = Number(req.params.id)
  if (targetId === req.user?.id && parsed.data.status === 'DISABLED') {
    throw createError('No puedes desactivarte a ti mismo', 400, 'VALIDATION_ERROR')
  }

  const patch: { status?: string; role_id?: number; plan?: string | null } = {}
  if (parsed.data.status) {
    patch.status = parsed.data.status
  }
  if (parsed.data.plan !== undefined) {
    patch.plan = parsed.data.plan
  }
  if (parsed.data.role) {
    const role = await db('role').where({ name: parsed.data.role }).first()
    if (!role) {
      throw createError('Rol inexistente', 400, 'VALIDATION_ERROR')
    }
    patch.role_id = role.id
  }

  const updated = await db('user').where({ id: targetId }).update(patch)
  if (updated === 0) {
    throw createError('Usuario inexistente', 404, 'NOT_FOUND')
  }
  if (parsed.data.status === 'DISABLED') {
    await db('refresh_token')
      .where({ user_id: targetId })
      .update({ revoked_at: new Date() })
  }
  res.json({ ok: true })
})
