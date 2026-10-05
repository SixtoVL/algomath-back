import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'

const listQuerySchema = z.object({
  q: z.string().max(200).optional(),
  tag: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
})

const createSchema = z.object({
  title: z.string().trim().min(1).max(255),
  slug: z.string().trim().min(1).max(255).regex(/^[a-z0-9-]+$/),
  excerpt: z.string().max(2000).optional(),
  level: z.enum(['Principiante', 'Intermedio', 'Avanzado']).optional(),
  duration: z.string().trim().max(50).optional(),
  cover_image: z.string().trim().max(500).optional(),
  content_md: z.string().min(1),
  content_html: z.string().default(''),
  search_text: z.string().default(''),
})

function publicFilter(query: ReturnType<typeof db>) {
  return query
    .where({ 'note.status': 'PUBLISHED', 'note.visibility': 'PUBLIC' })
    .whereNull('note.deleted_at')
}

async function searchIds(term: string): Promise<number[] | null> {
  try {
    const noteRows = await db('note')
      .select('note.id')
      .whereRaw(
        'MATCH(note.title, note.search_text) AGAINST (? IN NATURAL LANGUAGE MODE)',
        [term],
      )
    const topicRows = await db('topic')
      .select('topic.note_id as id')
      .whereRaw(
        'MATCH(topic.title, topic.search_text) AGAINST (? IN NATURAL LANGUAGE MODE)',
        [term],
      )
    const ids = new Set<number>()
    for (const row of [...noteRows, ...topicRows] as { id: number }[]) {
      ids.add(row.id)
    }
    return [...ids]
  } catch {
    return null
  }
}

export const coursesRouter = Router()

coursesRouter.get('/', async (req: Request, res: Response) => {
  const parsed = listQuerySchema.safeParse(req.query)
  if (!parsed.success) {
    throw createError('Parámetros inválidos', 400, 'VALIDATION_ERROR')
  }
  const { q, tag, page, limit } = parsed.data

  let ids: number[] = []
  if (q && q.trim() !== '') {
    const term = q.trim()
    ids = (await searchIds(term)) ?? []
    if (ids.length === 0) {
      const like = `%${term}%`
      const rows = await db('note')
        .select('note.id')
        .whereRaw('note.title LIKE ?', [like])
        .orWhereRaw('note.search_text LIKE ?', [like])
      ids = rows.map((row: { id: number }) => row.id)
    }
    if (ids.length === 0) {
      return res.json({ courses: [], total: 0, page, limit })
    }
  }

  const base = () => {
    let query = db('note').select(
      'note.slug',
      'note.title',
      'note.excerpt',
      'note.level',
      'note.published_at',
    )
    query = publicFilter(query)
    if (ids.length > 0) {
      query = query.whereIn('note.id', ids)
    }
    if (tag) {
      query = query
        .join('note_tag', 'note_tag.note_id', 'note.id')
        .join('tag', 'tag.id', 'note_tag.tag_id')
        .where('tag.slug', tag)
    }
    return query
  }

  const countRow = await base().clearSelect().countDistinct('note.id as total').first()
  const total = Number(countRow?.total ?? 0)

  const courses = await base()
    .orderBy('note.published_at', 'desc')
    .limit(limit)
    .offset((page - 1) * limit)

  return res.json({ courses, total, page, limit })
})

coursesRouter.get('/:slug/related', async (req: Request, res: Response) => {
  const current = await publicFilter(db('note').select('note.id'))
    .where('note.slug', req.params.slug)
    .first()
  if (!current) {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }

  const tagIds = await db('note_tag').select('tag_id').where({ note_id: current.id })
  const ids = tagIds.map((row: { tag_id: number }) => row.tag_id)
  if (ids.length === 0) {
    return res.json({ courses: [] })
  }

  const courses = await publicFilter(
    db('note').select('note.slug', 'note.title', 'note.excerpt'),
  )
    .whereNot('note.id', current.id)
    .join('note_tag', 'note_tag.note_id', 'note.id')
    .whereIn('note_tag.tag_id', ids)
    .orderBy('note.published_at', 'desc')
    .limit(3)
  return res.json({ courses })
})

coursesRouter.get('/:slug/neighbors', async (req: Request, res: Response) => {
  const current = await publicFilter(db('note').select('note.id', 'note.published_at'))
    .where('note.slug', req.params.slug)
    .first()
  if (!current) {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }

  const scope = (query: ReturnType<typeof db>) =>
    publicFilter(query).whereNot('note.id', current.id)

  const prev = await scope(db('note').select('note.slug', 'note.title'))
    .andWhere('note.published_at', '<', current.published_at ?? new Date())
    .orderBy('note.published_at', 'desc')
    .first()
  const next = await scope(db('note').select('note.slug', 'note.title'))
    .andWhere('note.published_at', '>', current.published_at ?? new Date())
    .orderBy('note.published_at', 'asc')
    .first()

  return res.json({ prev: prev ?? null, next: next ?? null })
})

coursesRouter.get('/:slug', async (req: Request, res: Response) => {
  const note = await db('note')
    .select(
      'note.id',
      'note.slug',
      'note.title',
      'note.excerpt',
      'note.content_html',
      'note.status',
      'note.visibility',
      'note.level',
      'note.duration',
      'note.cover_image',
      'note.published_at',
    )
    .where('note.slug', req.params.slug)
    .whereNull('note.deleted_at')
    .first()

  if (!note || note.status !== 'PUBLISHED') {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }
  if (note.visibility === 'PRIVATE') {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }
  if (note.visibility === 'PROTECTED') {
    return res.json({
      course: {
        slug: note.slug,
        title: note.title,
        excerpt: note.excerpt,
        teaser: true,
      },
    })
  }
  const topics = await db('topic')
    .select('topic.id', 'topic.title', 'topic.slug', 'topic.excerpt', 'topic.sort_order')
    .where({ 'topic.note_id': note.id })
    .orderBy('topic.sort_order', 'asc')
  const tags = await db('tag')
    .select('tag.name', 'tag.slug')
    .join('note_tag', 'note_tag.tag_id', 'tag.id')
    .where('note_tag.note_id', note.id)
  return res.json({
    course: {
      slug: note.slug,
      title: note.title,
      excerpt: note.excerpt,
      content_html: note.content_html,
      level: note.level,
      duration: note.duration,
      cover_image: note.cover_image,
      published_at: note.published_at,
      topics,
      tags,
    },
  })
})

coursesRouter.post(
  '/',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const parsed = createSchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const [id] = await db('note').insert({
      title: parsed.data.title,
      slug: parsed.data.slug,
      excerpt: parsed.data.excerpt ?? null,
      level: parsed.data.level ?? null,
      duration: parsed.data.duration ?? null,
      cover_image: parsed.data.cover_image ?? null,
      content_md: parsed.data.content_md,
      content_html: parsed.data.content_html,
      search_text: parsed.data.search_text,
      status: 'DRAFT',
      visibility: 'PRIVATE',
      created_by: req.user?.id ?? null,
    })
    return res.status(201).json({ course: { id, slug: parsed.data.slug } })
  },
)
