import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { renderMarkdown } from '../../shared/markdown.js'
import { refreshAutoTopicPdf } from '../topics/topicPdf.js'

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
})

function publicFilter(query: ReturnType<typeof db>) {
  return query
    .where({ 'note.status': 'PUBLISHED', 'note.visibility': 'PUBLIC' })
    .whereNull('note.deleted_at')
}

const updateSchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  excerpt: z.string().max(2000).nullable().optional(),
  level: z.enum(['Principiante', 'Intermedio', 'Avanzado']).nullable().optional(),
  duration: z.string().trim().max(50).nullable().optional(),
  cover_image: z.string().trim().max(500).nullable().optional(),
  visibility: z.enum(['PUBLIC', 'PRIVATE', 'PROTECTED']).optional(),
  content_md: z.string().min(1).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).optional(),
})

function slugifyTag(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

async function syncTags(noteId: number, names: string[]): Promise<void> {
  const seen = new Set<string>()
  const tagIds: number[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (!name) continue
    const slug = slugifyTag(name)
    if (!slug || seen.has(slug)) continue
    seen.add(slug)
    let tag = await db('tag').select('id').where({ slug }).first()
    if (!tag) {
      const [id] = await db('tag').insert({ name, slug })
      tag = { id }
    }
    tagIds.push(tag.id as number)
  }
  await db('note_tag').where({ note_id: noteId }).del()
  for (const tag_id of tagIds) {
    await db('note_tag').insert({ note_id: noteId, tag_id })
  }
}

async function findEditableCourse(slug: string | string[]) {
  const value = Array.isArray(slug) ? slug[0] : slug
  return db('note')
    .select('note.id', 'note.slug', 'note.title', 'note.status')
    .where('note.slug', value)
    .whereNull('note.deleted_at')
    .first()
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
    let query = db('note')
      .select(
        'note.slug',
        'note.title',
        'note.excerpt',
        'note.level',
        'note.duration',
        'note.cover_image',
        'note.published_at',
        db.raw(
          '(SELECT COUNT(*) FROM topic WHERE topic.note_id = note.id) AS topics_count',
        ),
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
      // El servidor siempre deriva el HTML: nunca se confía en el del cliente.
      ...(await renderMarkdown(parsed.data.content_md)),
      status: 'DRAFT',
      visibility: 'PRIVATE',
      created_by: req.user?.id ?? null,
    })
    return res.status(201).json({ course: { id, slug: parsed.data.slug } })
  },
)

coursesRouter.patch(
  '/:slug',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const parsed = updateSchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const course = await findEditableCourse(req.params.slug)
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    const { tags, content_md, ...fields } = parsed.data
    const patch: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) patch[key] = value
    }
    if (content_md !== undefined) {
      patch.content_md = content_md
      Object.assign(patch, await renderMarkdown(content_md))
    }
    try {
      if (Object.keys(patch).length > 0) {
        await db('note').where({ id: course.id }).update(patch)
      }
      if (tags !== undefined) {
        await syncTags(course.id as number, tags)
      }
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && error.code === 'ER_DUP_ENTRY') {
        throw createError('Ese slug ya existe', 409, 'CONFLICT')
      }
      throw error
    }
    return res.json({ ok: true })
  },
)

coursesRouter.post(
  '/:slug/publish',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const course = await findEditableCourse(req.params.slug)
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    const full = await db('note')
      .select('note.id', 'note.title', 'note.content_md', 'note.status', 'note.published_at')
      .where({ 'note.id': course.id })
      .first()
    await db('note_revision').insert({
      note_id: course.id,
      title: full.title,
      content_md: full.content_md,
      created_by: req.user?.id ?? null,
    })
    await db('note').where({ id: course.id }).update({
      status: 'PUBLISHED',
      published_at: full.published_at ?? new Date(),
    })

    const topics = await db('topic').select('topic.id').where({ 'topic.note_id': course.id })
    let pdfRegenerated = 0
    for (const topic of topics as { id: number }[]) {
      try {
        const result = await refreshAutoTopicPdf(topic.id, req.user?.id ?? null)
        if (result.generated) pdfRegenerated += 1
      } catch {
        continue
      }
    }
    return res.json({ ok: true, pdfRegenerated })
  },
)

coursesRouter.post(
  '/:slug/archive',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const course = await findEditableCourse(req.params.slug)
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    if (course.status !== 'PUBLISHED') {
      throw createError('Solo se puede archivar un curso publicado', 400, 'INVALID_TRANSITION')
    }
    await db('note').where({ id: course.id }).update({ status: 'ARCHIVED' })
    return res.json({ ok: true })
  },
)

coursesRouter.post(
  '/:slug/restore',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const course = await findEditableCourse(req.params.slug)
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    if (course.status !== 'ARCHIVED') {
      throw createError('Solo se puede restaurar un curso archivado', 400, 'INVALID_TRANSITION')
    }
    await db('note').where({ id: course.id }).update({ status: 'DRAFT' })
    return res.json({ ok: true })
  },
)

coursesRouter.delete(
  '/:slug',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const course = await findEditableCourse(req.params.slug)
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    await db('note').where({ id: course.id }).update({ deleted_at: new Date() })
    return res.status(204).end()
  },
)
