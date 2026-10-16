import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { optionalAuth, requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { courseGate, VISIBILITIES } from '../../shared/access.js'
import { renderMarkdown } from '../../shared/markdown.js'

const listQuerySchema = z.object({
  q: z.string().max(200).optional(),
  tag: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
})

const createSchema = z.object({
  title: z.string().trim().min(1).max(255),
  excerpt: z.string().max(2000).optional(),
  level: z.enum(['Principiante', 'Intermedio', 'Avanzado']).optional(),
  duration: z.string().trim().max(50).optional(),
  cover_image: z.string().trim().max(500).optional(),
  content_md: z.string().min(1),
})

// Embudo (2.13): en listados públicos salen los PUBLISHED + PUBLIC y los
// PUBLISHED + CUSTOM (estos con marca requiresAccess). PRIVATE nunca lista.
function funnelFilter(query: ReturnType<typeof db>) {
  return query
    .where({ 'note.status': 'PUBLISHED' })
    .whereIn('note.visibility', ['PUBLIC', 'CUSTOM'])
    .whereNull('note.deleted_at')
}

// Slug automático e inmutable: {titulo}-{timestamp base36}. Lo genera el
// back al crear; el cliente no lo envía y el PATCH lo ignora.
function slugifyTitle(title: string): string {
  const base = title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return base || 'curso'
}

function makeCourseSlug(title: string): string {
  return `${slugifyTitle(title)}-${Date.now().toString(36)}`
}

const updateSchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  excerpt: z.string().max(2000).nullable().optional(),
  level: z.enum(['Principiante', 'Intermedio', 'Avanzado']).nullable().optional(),
  duration: z.string().trim().max(50).nullable().optional(),
  cover_image: z.string().trim().max(500).nullable().optional(),
  visibility: z.enum(VISIBILITIES).optional(),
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
        'note.visibility',
        'note.published_at',
        db.raw(
          '(SELECT COUNT(*) FROM topic WHERE topic.note_id = note.id) AS topics_count',
        ),
      )
    query = funnelFilter(query)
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

  return res.json({
    courses: (courses as { visibility: string }[]).map(({ visibility, ...rest }) => ({
      ...rest,
      requiresAccess: visibility !== 'PUBLIC',
    })),
    total,
    page,
    limit,
  })
})

coursesRouter.get('/:slug/related', async (req: Request, res: Response) => {
  const current = await funnelFilter(db('note').select('note.id'))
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

  const related = await funnelFilter(
    db('note').select('note.slug', 'note.title', 'note.excerpt', 'note.visibility'),
  )
    .whereNot('note.id', current.id)
    .join('note_tag', 'note_tag.note_id', 'note.id')
    .whereIn('note_tag.tag_id', ids)
    .orderBy('note.published_at', 'desc')
    .limit(3)
  return res.json({
    courses: (related as { visibility: string }[]).map(({ visibility, ...rest }) => ({
      ...rest,
      requiresAccess: visibility !== 'PUBLIC',
    })),
  })
})

coursesRouter.get('/:slug/neighbors', async (req: Request, res: Response) => {
  const current = await funnelFilter(db('note').select('note.id', 'note.published_at'))
    .where('note.slug', req.params.slug)
    .first()
  if (!current) {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }

  const scope = (query: ReturnType<typeof db>) =>
    funnelFilter(query).whereNot('note.id', current.id)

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

coursesRouter.get('/:slug', optionalAuth, async (req: Request, res: Response) => {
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
  const gate = await courseGate(note, req)
  if (gate === 'none') {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }
  const topics = await db('topic')
    .select('topic.id', 'topic.title', 'topic.slug', 'topic.excerpt', 'topic.sort_order')
    .where({ 'topic.note_id': note.id })
    .orderBy('topic.sort_order', 'asc')
  const tags = await db('tag')
    .select('tag.name', 'tag.slug')
    .join('note_tag', 'note_tag.tag_id', 'tag.id')
    .where('note_tag.note_id', note.id)
  const full = gate === 'full'
  return res.json({
    course: {
      slug: note.slug,
      title: note.title,
      excerpt: note.excerpt,
      ...(full ? { content_html: note.content_html } : {}),
      level: note.level,
      duration: note.duration,
      cover_image: note.cover_image,
      published_at: note.published_at,
      topics,
      tags,
      requiresAccess: note.visibility !== 'PUBLIC',
      access: full,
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
    // El slug lo genera el servidor (inmutable): reintenta con nuevo
    // timestamp si dos creaciones colisionan en el mismo milisegundo.
    let slug = makeCourseSlug(parsed.data.title)
    let id: number | null = null
    for (let attempt = 0; attempt < 3 && id === null; attempt += 1) {
      try {
        const [inserted] = await db('note').insert({
          title: parsed.data.title,
          slug,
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
        id = inserted as number
      } catch (error: unknown) {
        if (error instanceof Error && 'code' in error && error.code === 'ER_DUP_ENTRY') {
          slug = makeCourseSlug(parsed.data.title)
          continue
        }
        throw error
      }
    }
    if (id === null) {
      throw createError('Ese slug ya existe', 409, 'CONFLICT')
    }
    return res.status(201).json({ course: { id, slug } })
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
    // El slug es inmutable y no viaja en el schema: sin colisiones posibles.
    if (Object.keys(patch).length > 0) {
      await db('note').where({ id: course.id }).update(patch)
    }
    if (tags !== undefined) {
      await syncTags(course.id as number, tags)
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

    // Sin PDF automático (2.12/SEC): el pdf_url de cada tema solo nace de
    // subida o del endpoint explícito regenerate. Se conserva el campo
    // por compatibilidad de respuesta.
    return res.json({ ok: true, pdfRegenerated: 0 })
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
    if (course.status !== 'PUBLISHED' && course.status !== 'DRAFT') {
      throw createError('Solo se puede inactivar un curso en borrador o activo', 400, 'INVALID_TRANSITION')
    }
    await db('note').where({ id: course.id }).update({ status: 'ARCHIVED' })
    return res.json({ ok: true })
  },
)

coursesRouter.post(
  '/:slug/unpublish',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const course = await findEditableCourse(req.params.slug)
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    if (course.status !== 'PUBLISHED') {
      throw createError('Solo se puede pasar a borrador un curso activo', 400, 'INVALID_TRANSITION')
    }
    await db('note').where({ id: course.id }).update({ status: 'DRAFT' })
    return res.json({ ok: true })
  },
)

const grantSchema = z.object({
  user_id: z.number().int().positive(),
})

coursesRouter.get(
  '/:slug/grants',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const course = await findEditableCourse(req.params.slug)
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    const grants = await db('note_access')
      .select('user.id as user_id', 'user.email', 'user.name')
      .join('user', 'user.id', 'note_access.user_id')
      .where({ 'note_access.note_id': course.id })
      .orderBy('user.email', 'asc')
    return res.json({ grants })
  },
)

coursesRouter.post(
  '/:slug/grants',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const parsed = grantSchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const course = await findEditableCourse(req.params.slug)
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    const user = await db('user')
      .select('user.id')
      .where({ 'user.id': parsed.data.user_id, 'user.status': 'ACTIVE' })
      .first()
    if (!user) {
      throw createError('Usuario inexistente o inactivo', 404, 'NOT_FOUND')
    }
    try {
      await db('note_access').insert({
        note_id: course.id,
        user_id: parsed.data.user_id,
        source: 'grant',
      })
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && error.code === 'ER_DUP_ENTRY') {
        throw createError('Ese usuario ya tiene acceso', 409, 'CONFLICT')
      }
      throw error
    }
    return res.status(201).json({ ok: true })
  },
)

coursesRouter.delete(
  '/:slug/grants/:userId',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const course = await findEditableCourse(req.params.slug)
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    const deleted = await db('note_access')
      .where({ note_id: course.id, user_id: Number(req.params.userId) })
      .del()
    if (deleted === 0) {
      throw createError('Sin acceso que revocar', 404, 'NOT_FOUND')
    }
    return res.status(204).end()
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
