import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { generateToken, hashToken } from '../../shared/tokens.js'

const createSchema = z.object({
  email: z.string().email('Email inválido'),
  role: z.enum(['ADMIN', 'USER']),
})

const INVITATION_DAYS = 7

export const invitationsRouter = Router()

invitationsRouter.use(requireAuth, requireAdmin)

invitationsRouter.get('/', async (_req: Request, res: Response) => {
  const rows = await db('invitation')
    .join('role', 'role.id', 'invitation.role_id')
    .select(
      'invitation.id',
      'invitation.email',
      'role.name as role',
      'invitation.expires_at',
      'invitation.accepted_at',
      'invitation.created_at',
    )
    .whereNull('invitation.accepted_at')
    .orderBy('invitation.created_at', 'desc')
  res.json({ invitations: rows })
})

invitationsRouter.post('/', async (req: Request, res: Response) => {
  const parsed = createSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }

  const role = await db('role').where({ name: parsed.data.role }).first()
  if (!role) {
    throw createError('Rol inexistente', 400, 'VALIDATION_ERROR')
  }

  const token = generateToken()
  const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86400 * 1000)

  const [id] = await db('invitation').insert({
    email: parsed.data.email.toLowerCase(),
    token_hash: hashToken(token),
    role_id: role.id,
    expires_at: expiresAt,
    invited_by: req.user?.id ?? null,
  })

  res.status(201).json({
    invitation: { id, email: parsed.data.email.toLowerCase() },
    registerToken: token,
  })
})

invitationsRouter.delete('/:id', async (req: Request, res: Response) => {
  const deleted = await db('invitation')
    .where({ id: Number(req.params.id) })
    .del()
  if (deleted === 0) {
    throw createError('Invitación inexistente', 404, 'NOT_FOUND')
  }
  res.status(204).end()
})
