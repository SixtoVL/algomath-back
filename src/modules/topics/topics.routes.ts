import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { optionalAuth, requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { assertTopicReadable, courseGate } from '../../shared/access.js'
import { renderMarkdown } from '../../shared/markdown.js'
import { markTopicPdfOverlaysOutdated } from '../overlays/pdfOverlays.js'
import { getTopicSections } from '../sections/sections.routes.js'
import { refreshAutoTopicPdf } from './topicPdf.js'

const RESERVED_SLUGS = ['topics', 'related', 'neighbors', 'reorder', 'nuevo']

const slugSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[a-z0-9-]+$/)
  .refine((slug) => !RESERVED_SLUGS.includes(slug), {
    message: 'Slug reservado',
  })

const topicSchema = z.object({
  title: z.string().trim().min(1).max(255),
  slug: slugSchema,
  excerpt: z.string().max(2000).optional(),
  content_md: z.string().min(1),
})

const topicPatchSchema = topicSchema.partial().extend({
  pdf_url: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .refine(
      (url) =>
        url === null ||
        url === undefined ||
        url.startsWith('/api/files/') ||
        url.startsWith('https://') ||
        url.startsWith('http://'),
      { message: 'URL de PDF inválida' },
    ),
  pdf_source: z.enum(['auto', 'manual']).optional(),
})

const reorderSchema = z.object({
  order: z.array(z.number().int().positive()).min(1),
})

async function findPublicCourse(courseSlug: string | string[]) {
  const slug = Array.isArray(courseSlug) ? courseSlug[0] : courseSlug
  return db('note')
    .select('note.id', 'note.slug', 'note.title', 'note.status', 'note.visibility')
    .where('note.slug', slug)
    .whereNull('note.deleted_at')
    .first()
}

function assertPublished(note: { status: string } | undefined) {
  if (!note || note.status !== 'PUBLISHED') {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }
}

export const topicsRouter = Router()

topicsRouter.get('/courses/:slug/topics', optionalAuth, async (req: Request, res: Response) => {
  const course = await findPublicCourse(req.params.slug)
  assertPublished(course)
  // El temario (títulos) es público para PUBLIC y CUSTOM; PRIVATE se oculta.
  const gate = await courseGate(
    course as { id: number; visibility: string },
    req,
  )
  if (gate === 'none') {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }
  const topics = await db('topic')
    .select(
      'topic.id',
      'topic.title',
      'topic.slug',
      'topic.excerpt',
      'topic.pdf_url',
      'topic.sort_order',
    )
    .where({ 'topic.note_id': course.id })
    .orderBy('topic.sort_order', 'asc')
  return res.json({ topics })
})

topicsRouter.get('/courses/:slug/:topicSlug', optionalAuth, async (req: Request, res: Response) => {
  const course = await findPublicCourse(req.params.slug)
  await assertTopicReadable(
    course as { id: number; status: string; visibility: string } | undefined,
    req,
  )
  const topic = await db('topic')
    .select(
      'topic.id',
      'topic.title',
      'topic.slug',
      'topic.excerpt',
      'topic.content_html',
      'topic.pdf_url',
      'topic.pdf_source',
      'topic.sort_order',
    )
    .where({ 'topic.note_id': course.id, 'topic.slug': req.params.topicSlug })
    .first()
  if (!topic) {
    throw createError('Tema inexistente', 404, 'NOT_FOUND')
  }
  const siblings = await db('topic')
    .select('topic.slug', 'topic.title', 'topic.sort_order')
    .where({ 'topic.note_id': course.id })
    .orderBy('topic.sort_order', 'asc')
  const position = siblings.findIndex((sibling: { slug: string }) => sibling.slug === topic.slug)
  const prev = position > 0 ? siblings[position - 1] : null
  const next = position < siblings.length - 1 ? siblings[position + 1] : null
  // Secciones (SEC): si existen mandan sobre el contenido legacy.
  // TEXT expone solo html; el markdown es fuente de edición del admin.
  // El título (payload.title) viaja como campo superior de cada sección.
  const sections = (await getTopicSections(topic.id as number)).map((section) => {
    const payload = section.payload as Record<string, unknown>
    const title = typeof payload.title === 'string' ? payload.title.trim() : ''
    if (section.kind === 'TEXT') {
      return {
        id: section.id,
        kind: section.kind,
        title: title || null,
        payload: { html: payload.html ?? '' },
      }
    }
    return { ...section, title: title || null }
  })
  return res.json({
    course: { slug: course.slug, title: course.title },
    topic: {
      slug: topic.slug,
      title: topic.title,
      excerpt: topic.excerpt,
      content_html: topic.content_html,
      pdf_url: topic.pdf_url,
      sections,
    },
    prev: prev ? { slug: prev.slug, title: prev.title } : null,
    next: next ? { slug: next.slug, title: next.title } : null,
  })
})

topicsRouter.post('/courses/:slug/topics',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const parsed = topicSchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const course = await db('note').select('note.id').where('note.slug', req.params.slug).first()
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    const maxRow = await db('topic')
      .where({ 'topic.note_id': course.id })
      .max('topic.sort_order as maxOrder')
      .first()
    const maxOrder = Number(maxRow?.maxOrder ?? -1)
    try {
      const [id] = await db('topic').insert({
        note_id: course.id,
        title: parsed.data.title,
        slug: parsed.data.slug,
        excerpt: parsed.data.excerpt ?? null,
        content_md: parsed.data.content_md,
        // El servidor siempre deriva el HTML: nunca se confía en el del cliente.
        ...(await renderMarkdown(parsed.data.content_md)),
        sort_order: maxOrder + 1,
      })
      // Sin PDF automático (2.12/SEC): el pdf_url solo nace de subida
      // (sección PDF o legacy manual) o del endpoint explícito regenerate.
      return res.status(201).json({
        topic: { id, slug: parsed.data.slug },
        pdf: { generated: false },
      })
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && error.code === 'ER_DUP_ENTRY') {
        throw createError('Ese slug ya existe en este curso', 409, 'CONFLICT')
      }
      throw error
    }
  },
)

topicsRouter.patch('/courses/:slug/:topicSlug',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const parsed = topicPatchSchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const course = await db('note').select('note.id').where('note.slug', req.params.slug).first()
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    const patch: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(parsed.data)) {
      if (value !== undefined) patch[key] = value
    }
    if (patch.content_md !== undefined) {
      Object.assign(patch, await renderMarkdown(patch.content_md as string))
    }
    if (Object.keys(patch).length === 0) {
      throw createError('Nada que actualizar', 400, 'VALIDATION_ERROR')
    }
    const existing = await db('topic')
      .select('topic.id')
      .where({ 'topic.note_id': course.id, 'topic.slug': req.params.topicSlug })
      .first()
    if (!existing) {
      throw createError('Tema inexistente', 404, 'NOT_FOUND')
    }
    try {
      await db('topic')
        .where({ id: existing.id })
        .update(patch)
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && error.code === 'ER_DUP_ENTRY') {
        throw createError('Ese slug ya existe en este curso', 409, 'CONFLICT')
      }
      throw error
    }
    if (patch.pdf_url !== undefined) {
      await markTopicPdfOverlaysOutdated(existing.id as number)
    }
    return res.json({ ok: true, pdf: { generated: false } })
  },
)

topicsRouter.post(
  '/courses/:slug/:topicSlug/pdf/regenerate',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const course = await db('note').select('note.id').where('note.slug', req.params.slug).first()
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    const topic = await db('topic')
      .select('topic.id')
      .where({ 'topic.note_id': course.id, 'topic.slug': req.params.topicSlug })
      .first()
    if (!topic) {
      throw createError('Tema inexistente', 404, 'NOT_FOUND')
    }
    await db('topic').where({ id: topic.id }).update({ pdf_source: 'auto' })
    const result = await refreshAutoTopicPdf(topic.id, req.user?.id ?? null)
    if (!result.generated) {
      throw createError(
        'No se pudo generar el PDF (contenido vacío o curso no publicado)',
        422,
        'PDF_FAILED',
      )
    }
    return res.json({ ok: true, pdf_url: result.url })
  },
)

topicsRouter.delete('/courses/:slug/:topicSlug',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const course = await db('note').select('note.id').where('note.slug', req.params.slug).first()
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    const deleted = await db('topic')
      .where({ 'topic.note_id': course.id, 'topic.slug': req.params.topicSlug })
      .del()
    if (deleted === 0) {
      throw createError('Tema inexistente', 404, 'NOT_FOUND')
    }
    return res.status(204).end()
  },
)

topicsRouter.put('/courses/:slug/topics/reorder',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const parsed = reorderSchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const course = await db('note').select('note.id').where('note.slug', req.params.slug).first()
    if (!course) {
      throw createError('Curso inexistente', 404, 'NOT_FOUND')
    }
    const existing = await db('topic').select('topic.id').where({ 'topic.note_id': course.id })
    const existingIds = new Set(existing.map((row: { id: number }) => row.id))
    if (
      parsed.data.order.length !== existingIds.size ||
      !parsed.data.order.every((id) => existingIds.has(id))
    ) {
      throw createError('El orden debe incluir todos los temas del curso', 400, 'VALIDATION_ERROR')
    }
    await db.transaction(async (trx) => {
      for (const [position, id] of parsed.data.order.entries()) {
        await trx('topic').where({ id }).update({ sort_order: position })
      }
    })
    return res.json({ ok: true })
  },
)
