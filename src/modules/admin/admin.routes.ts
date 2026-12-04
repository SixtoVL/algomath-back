import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { generateToken, hashToken } from '../../shared/tokens.js'
import { getTopicSections } from '../sections/sections.routes.js'

const listQuerySchema = z.object({
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
  q: z.string().trim().max(200).optional(),
})

export const adminRouter = Router()

adminRouter.use(requireAuth, requireAdmin)

adminRouter.get('/courses', async (req: Request, res: Response) => {
  const parsed = listQuerySchema.safeParse(req.query)
  if (!parsed.success) {
    throw createError('Parámetros inválidos', 400, 'VALIDATION_ERROR')
  }
  let query = db('note')
    .select(
      'note.id',
      'note.title',
      'note.slug',
      'note.excerpt',
      'note.status',
      'note.visibility',
      'note.updated_at',
    )
    .whereNull('note.deleted_at')
  if (parsed.data.status) {
    query = query.where('note.status', parsed.data.status)
  }
  const term = parsed.data.q?.trim()
  if (term) {
    const like = `%${term}%`
    query = query.where((builder) => {
      builder.whereRaw('note.title LIKE ?', [like]).orWhereRaw('note.slug LIKE ?', [like])
    })
  }
  const courses = await query.orderBy('note.updated_at', 'desc')
  return res.json({ courses })
})

adminRouter.get('/courses/:slug', async (req: Request, res: Response) => {
  const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug
  const note = await db('note')
    .select(
      'note.id',
      'note.title',
      'note.slug',
      'note.excerpt',
      'note.level',
      'note.duration',
      'note.cover_image',
      'note.content_md',
      'note.status',
      'note.visibility',
    )
    .where('note.slug', slug)
    .whereNull('note.deleted_at')
    .first()
  if (!note) {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }
  const tags = await db('tag')
    .select('tag.name', 'tag.slug')
    .join('note_tag', 'note_tag.tag_id', 'tag.id')
    .where('note_tag.note_id', note.id)
  const topics = await db('topic')
    .select(
      'topic.id',
      'topic.title',
      'topic.slug',
      'topic.excerpt',
      'topic.content_md',
      'topic.sort_order',
      'topic.pdf_url',
      'topic.pdf_source',
    )
    .where({ 'topic.note_id': note.id })
    .orderBy('topic.sort_order', 'asc')
  const topicsWithSections = await Promise.all(
    topics.map(async (topic: { id: number }) => ({
      ...topic,
      sections: await getTopicSections(topic.id),
    })),
  )
  const grants = await db('note_access')
    .select('user.id as user_id', 'user.email', 'user.name')
    .join('user', 'user.id', 'note_access.user_id')
    .where({ 'note_access.note_id': note.id })
    .orderBy('user.email', 'asc')
  return res.json({
    course: {
      ...note,
      tags: tags.map((t: { name: string }) => t.name),
      topics: topicsWithSections,
      grants,
    },
  })
})

adminRouter.get('/tags', async (_req: Request, res: Response) => {
  const tags = await db('tag').select('tag.name', 'tag.slug').orderBy('tag.name', 'asc')
  return res.json({ tags })
})

adminRouter.post('/service-token', async (req: Request, res: Response) => {
  const token = generateToken(32)
  const createdAt = new Date()
  await db('user')
    .where({ id: req.user?.id })
    .update({ service_token_hash: hashToken(token), service_token_created_at: createdAt })
  return res.status(201).json({ token, created_at: createdAt })
})

adminRouter.get('/service-token', async (req: Request, res: Response) => {
  const row = await db('user')
    .select('service_token_hash', 'service_token_created_at')
    .where({ id: req.user?.id })
    .first()
  return res.json({
    active: Boolean(row?.service_token_hash),
    created_at: row?.service_token_created_at ?? null,
  })
})

adminRouter.delete('/service-token', async (req: Request, res: Response) => {
  const deleted = await db('user')
    .where({ id: req.user?.id })
    .whereNotNull('service_token_hash')
    .update({ service_token_hash: null, service_token_created_at: null })
  if (deleted === 0) {
    throw createError('Sin token de servicio que revocar', 404, 'NOT_FOUND')
  }
  return res.status(204).end()
})

const PLAN_PRICES: Record<string, number> = {
  MONTHLY: 150,
  SEMESTRAL: 750,
  ANNUAL: 1250,
}

adminRouter.get('/counts', async (_req: Request, res: Response) => {
  const [rows, usersRow, planRows] = await Promise.all([
    db('note')
      .select('note.status')
      .count('* as total')
      .whereNull('note.deleted_at')
      .groupBy('note.status'),
    db('user').count('* as total').first(),
    db('user')
      .select('plan')
      .count('* as total')
      .where({ status: 'ACTIVE' })
      .whereNotNull('plan')
      .groupBy('plan'),
  ])

  const counts: Record<string, number> = { draft: 0, published: 0, archived: 0 }
  for (const row of rows as { status: string; total: number | string }[]) {
    if (row.status === 'DRAFT') counts.draft = Number(row.total)
    if (row.status === 'PUBLISHED') counts.published = Number(row.total)
    if (row.status === 'ARCHIVED') counts.archived = Number(row.total)
  }

  const byPlan: Record<string, { count: number; amount: number }> = {
    monthly: { count: 0, amount: 0 },
    semestral: { count: 0, amount: 0 },
    annual: { count: 0, amount: 0 },
  }
  for (const row of planRows as { plan: string; total: number | string }[]) {
    const key = row.plan.toLowerCase()
    const count = Number(row.total)
    byPlan[key] = { count, amount: count * (PLAN_PRICES[row.plan] ?? 0) }
  }
  const revenueTotal =
    byPlan.monthly.amount + byPlan.semestral.amount + byPlan.annual.amount

  const twelveMonthsAgo = new Date()
  twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 11)
  twelveMonthsAgo.setDate(1)
  twelveMonthsAgo.setHours(0, 0, 0, 0)

  const monthlyUsers = (await db('user')
    .select('plan', 'created_at')
    .where({ status: 'ACTIVE' })
    .whereNotNull('plan')
    .where('created_at', '>=', twelveMonthsAgo)) as {
    plan: string
    created_at: Date | string
  }[]

  const monthlySeries: { month: string; revenue: number }[] = []
  for (let i = 11; i >= 0; i--) {
    const d = new Date()
    d.setMonth(d.getMonth() - i)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const revenue = monthlyUsers
      .filter((u) => {
        const ud = new Date(u.created_at)
        return (
          `${ud.getFullYear()}-${String(ud.getMonth() + 1).padStart(2, '0')}` === key
        )
      })
      .reduce((sum, u) => sum + (PLAN_PRICES[u.plan] ?? 0), 0)
    monthlySeries.push({ month: key, revenue })
  }

  return res.json({
    ...counts,
    users: Number(usersRow?.total ?? 0),
    revenue: { total: revenueTotal, byPlan, monthlySeries },
  })
})
