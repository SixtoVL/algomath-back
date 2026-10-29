import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { assertTopicReadable } from '../../shared/access.js'
import { currentTopicPdfUrls, storageKeyFromUrl } from './pdfOverlays.js'

const rectSchema = z.object({
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
  w: z.number().min(0).max(100),
  h: z.number().min(0).max(100),
  points: z.array(z.number().min(0).max(100)).min(4).max(1500).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  strokeWidth: z.number().min(1).max(32).optional(),
  opacity: z.number().min(0.1).max(1).optional(),
})

const createOverlaySchema = z.object({
  url: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((url) => url.startsWith('/api/files/'), { message: 'URL de PDF inválida' }),
  kind: z.enum(['HIGHLIGHT', 'UNDERLINE', 'STRIKE', 'COMMENT', 'DRAW']),
  page: z.number().int().min(1).max(10000),
  rects: z.array(rectSchema).min(1).max(50),
  text: z.string().trim().max(2000).optional(),
})

interface OverlayRow {
  id: number
  kind: string
  page: number
  rects: unknown
  text: string | null
  created_at: Date
}

async function resolveTopic(slug: string | string[], topicSlug: string | string[], req: Request) {
  const courseSlug = Array.isArray(slug) ? slug[0] : slug
  const topicValue = Array.isArray(topicSlug) ? topicSlug[0] : topicSlug
  const course = await db('note')
    .select('note.id', 'note.status', 'note.visibility')
    .where('note.slug', courseSlug)
    .whereNull('note.deleted_at')
    .first()
  await assertTopicReadable(course, req)
  const topic = await db('topic')
    .select('topic.id')
    .where({ 'topic.note_id': course.id, 'topic.slug': topicValue })
    .first()
  if (!topic) {
    throw createError('Tema inexistente', 404, 'NOT_FOUND')
  }
  return topic as { id: number }
}

async function assertCurrentPdfUrl(topicId: number, url: string): Promise<void> {
  const keys = await currentTopicPdfUrls(topicId)
  if (!keys.includes(storageKeyFromUrl(url))) {
    throw createError('Esa URL no corresponde a un PDF vigente del tema', 400, 'VALIDATION_ERROR')
  }
}

export const overlaysRouter = Router()

overlaysRouter.get(
  '/courses/:slug/:topicSlug/pdf/overlays',
  requireAuth,
  async (req: Request, res: Response) => {
    const topic = await resolveTopic(req.params.slug, req.params.topicSlug, req)
    const url = typeof req.query.url === 'string' ? req.query.url.trim() : ''
    if (!url.startsWith('/api/files/')) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    await assertCurrentPdfUrl(topic.id, url)
    const key = storageKeyFromUrl(url)
    const rows = (await db('pdf_overlay')
      .select(
        'pdf_overlay.id',
        'pdf_overlay.kind',
        'pdf_overlay.page',
        'pdf_overlay.rects',
        'pdf_overlay.text',
        'pdf_overlay.created_at',
      )
      .where({
        'pdf_overlay.topic_id': topic.id,
        'pdf_overlay.user_id': req.user!.id,
        'pdf_overlay.pdf_storage_key': key,
        'pdf_overlay.outdated': false,
      })
      .orderBy('pdf_overlay.page', 'asc')
      .orderBy('pdf_overlay.id', 'asc')) as OverlayRow[]
    const outdatedRow = await db('pdf_overlay')
      .count('* as n')
      .where({ topic_id: topic.id, user_id: req.user!.id, outdated: true })
      .first()
    return res.json({
      overlays: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        page: row.page,
        rects: typeof row.rects === 'string' ? JSON.parse(row.rects) : row.rects,
        text: row.text ?? null,
        created_at: row.created_at,
      })),
      outdatedCount: Number(outdatedRow?.n ?? 0),
    })
  },
)

overlaysRouter.post(
  '/courses/:slug/:topicSlug/pdf/overlays',
  requireAuth,
  async (req: Request, res: Response) => {
    const parsed = createOverlaySchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const topic = await resolveTopic(req.params.slug, req.params.topicSlug, req)
    await assertCurrentPdfUrl(topic.id, parsed.data.url)
    const [id] = await db('pdf_overlay').insert({
      user_id: req.user!.id,
      topic_id: topic.id,
      kind: parsed.data.kind,
      page: parsed.data.page,
      rects: JSON.stringify(parsed.data.rects),
      text: parsed.data.text ?? null,
      pdf_storage_key: storageKeyFromUrl(parsed.data.url),
    })
    return res.status(201).json({ overlay: { id } })
  },
)

overlaysRouter.delete(
  '/courses/:slug/:topicSlug/pdf/overlays/:id',
  requireAuth,
  async (req: Request, res: Response) => {
    const topic = await resolveTopic(req.params.slug, req.params.topicSlug, req)
    const deleted = await db('pdf_overlay')
      .where({ id: Number(req.params.id), topic_id: topic.id, user_id: req.user!.id })
      .del()
    if (deleted === 0) {
      throw createError('Anotación inexistente', 404, 'NOT_FOUND')
    }
    return res.status(204).end()
  },
)
