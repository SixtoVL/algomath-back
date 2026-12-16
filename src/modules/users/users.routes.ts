import { randomBytes } from 'node:crypto'
import { Router } from 'express'
import type { Request, Response } from 'express'
import multer from 'multer'
import { z } from 'zod'
import { env } from '../../config/env.js'
import { db } from '../../db/knex.js'
import { requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { fileLocations } from '../../shared/access.js'
import { hashPassword } from '../../shared/passwords.js'
import { LocalStorageProvider } from '../../shared/storage.js'

const profileSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  avatar: z.string().max(255).nullable().optional(),
})

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
})

const AVATAR_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])
const storage = new LocalStorageProvider(env.UPLOAD_DIR)

const createUserSchema = z.object({
  email: z.string().email('Email inválido'),
  name: z.string().trim().min(1).max(120),
  role: z.enum(['ADMIN', 'USER']),
  plan: z.enum(['MONTHLY', 'SEMESTRAL', 'ANNUAL']).nullable().optional(),
  notebooks_enabled: z.boolean().optional(),
})

const adminUpdateSchema = z.object({
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  role: z.enum(['ADMIN', 'USER']).optional(),
  plan: z.enum(['MONTHLY', 'SEMESTRAL', 'ANNUAL']).nullable().optional(),
  notebooks_enabled: z.boolean().optional(),
  max_devices: z.number().int().min(1).max(5).optional(),
})

function generateTempPassword(): string {
  return randomBytes(7).toString('base64url').slice(0, 10)
}

function avatarStorageKey(avatar: string | null | undefined): string | null {
  if (!avatar || !avatar.startsWith('/api/files/')) return null
  return decodeURIComponent(avatar.slice('/api/files/'.length))
}

async function removeAvatarFile(avatar: string | null | undefined): Promise<void> {
  const key = avatarStorageKey(avatar)
  if (!key) return
  const locations = await fileLocations(key).catch(() => null)
  if (locations && locations.length === 0) {
    await storage.remove(key).catch(() => undefined)
    await db('file').where({ storage_key: key }).del().catch(() => undefined)
  }
}

async function selectSelf(id: number | undefined) {
  return db('user')
    .join('role', 'role.id', 'user.role_id')
    .select('user.id', 'user.email', 'user.name', 'user.avatar', 'role.name as role')
    .where({ 'user.id': id })
    .first()
}

export const usersRouter = Router()

usersRouter.patch('/me', requireAuth, async (req: Request, res: Response) => {
  const parsed = profileSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }
  const current = await db('user')
    .select('avatar')
    .where({ id: req.user?.id })
    .first()
  await db('user').where({ id: req.user?.id }).update(parsed.data)
  if (parsed.data.avatar !== undefined && parsed.data.avatar !== (current?.avatar ?? null)) {
    await removeAvatarFile(current?.avatar)
  }
  res.json({ user: await selectSelf(req.user?.id) })
})

usersRouter.post(
  '/me/avatar',
  requireAuth,
  avatarUpload.single('file'),
  async (req: Request, res: Response) => {
    if (!req.file) {
      throw createError('Falta el archivo (campo "file")', 400, 'VALIDATION_ERROR')
    }
    if (!AVATAR_MIME.has(req.file.mimetype)) {
      throw createError(
        'Tipo de imagen no permitido. Usa PNG, JPEG o WebP.',
        415,
        'UNSUPPORTED_MEDIA',
      )
    }
    const current = await db('user')
      .select('avatar')
      .where({ id: req.user?.id })
      .first()
    const stored = await storage.save(req.file.buffer, req.file.originalname)
    await db('file').insert({
      uploaded_by: req.user?.id ?? null,
      original_name: req.file.originalname,
      storage_key: stored.storageKey,
      mime: req.file.mimetype,
      size: req.file.size,
    })
    const url = `/api/files/${encodeURIComponent(stored.storageKey)}`
    await db('user').where({ id: req.user?.id }).update({ avatar: url })
    await removeAvatarFile(current?.avatar)
    res.status(201).json({ user: await selectSelf(req.user?.id), url })
  },
)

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
      'user.notebooks_enabled',
      'user.max_devices',
      'user.must_change_password',
      'user.created_at',
    )
    .orderBy('user.created_at', 'desc')
  res.json({
    users: rows.map((row) => ({
      ...row,
      notebooks_enabled: Boolean(row.notebooks_enabled),
    })),
  })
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
    notebooks_enabled: parsed.data.notebooks_enabled ?? true,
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
      'user.notebooks_enabled',
      'user.max_devices',
      'user.must_change_password',
    )
    .where({ 'user.id': userId })
    .first()
  res.status(201).json({
    user: user ? { ...user, notebooks_enabled: Boolean(user.notebooks_enabled) } : user,
    tempPassword,
  })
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
  if (targetId === req.user?.id && parsed.data.role !== undefined) {
    throw createError('No puedes cambiar tu propio rol', 400, 'VALIDATION_ERROR')
  }

  const patch: {
    status?: string
    role_id?: number
    plan?: string | null
    notebooks_enabled?: boolean
    max_devices?: number
  } = {}
  if (parsed.data.status) {
    patch.status = parsed.data.status
  }
  if (parsed.data.plan !== undefined) {
    patch.plan = parsed.data.plan
  }
  if (parsed.data.notebooks_enabled !== undefined) {
    patch.notebooks_enabled = parsed.data.notebooks_enabled
  }
  if (parsed.data.max_devices !== undefined) {
    patch.max_devices = parsed.data.max_devices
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
