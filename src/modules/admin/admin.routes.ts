import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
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

adminRouter.get('/counts', async (_req: Request, res: Response) => {
  const rows = await db('note')
    .select('note.status')
    .count('* as total')
    .whereNull('note.deleted_at')
    .groupBy('note.status')
  const usersRow = await db('user').count('* as total').first()
  const counts: Record<string, number> = { draft: 0, published: 0, archived: 0 }
  for (const row of rows as { status: string; total: number | string }[]) {
    if (row.status === 'DRAFT') counts.draft = Number(row.total)
    if (row.status === 'PUBLISHED') counts.published = Number(row.total)
    if (row.status === 'ARCHIVED') counts.archived = Number(row.total)
  }
  return res.json({ ...counts, users: Number(usersRow?.total ?? 0) })
})
