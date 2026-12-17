import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { markTopicPdfOverlaysOutdated } from '../overlays/pdfOverlays.js'
import { renderMarkdown } from '../../shared/markdown.js'

// Secciones ordenadas por tema (SEC). Cada sección es un bloque con su tipo:
// TEXT (markdown → html derivado), IMAGE / PDF (archivos internos subidos
// con el flujo existente), VIDEO (URL embebida con allowlist), QUIZ
// (preguntas con corrección local, sin tabla de resultados), CAROUSEL
// (galería deslizable de 1–20 imágenes internas con caption opcional),
// FLASHCARD (tarjetas frente/reverso para repaso local) y EXAM (preguntas
// con nota final local: umbral de aprobado y mezcla opcional; las
// respuestas del alumno se guardan por usuario en `user_section_answer`
// vía el módulo progress, no en el payload de la sección).
// topic.content_html/search_text se mantienen como derivados del conjunto
// para no tocar el buscador FULLTEXT ni el PDF automático legacy.

const VIDEO_HOSTS = [
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
  'youtube-nocookie.com',
]

const internalFileUrl = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((url) => url.startsWith('/api/files/'), {
    message: 'Sube el archivo primero con el flujo del admin',
  })

const youtubeUrl = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (url) => {
      try {
        const host = new URL(url).hostname.toLowerCase()
        return VIDEO_HOSTS.includes(host)
      } catch {
        return false
      }
    },
    { message: 'Solo se admiten URLs de YouTube' },
  )

const quizQuestionSchema = z
  .object({
    q: z.string().trim().min(1).max(500),
    options: z.array(z.string().trim().min(1).max(300)).min(2).max(5),
    answer: z.number().int().min(0),
    explanation: z.string().trim().max(500).optional(),
  })
  .refine((question) => question.answer < question.options.length, {
    message: 'La respuesta debe apuntar a una opción existente',
  })

// Título opcional de sección: aparece en el índice del tema y, para PDF,
// además nombra el visor. Vive en payload como el resto de campos.
const sectionTitle = z.string().trim().min(1).max(120).optional()

const carouselSlideSchema = z.object({
  url: internalFileUrl,
  caption: z.string().trim().max(500).optional(),
})

const carouselImagesSchema = z.array(carouselSlideSchema).min(1).max(20)

const flashcardSchema = z.object({
  front: z.string().trim().min(1).max(2000),
  back: z.string().trim().min(1).max(2000),
})

const flashcardsSchema = z.array(flashcardSchema).min(1).max(50)

const sectionPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('TEXT'), markdown: z.string().min(1), title: sectionTitle }),
  z.object({
    kind: z.literal('IMAGE'),
    url: internalFileUrl,
    caption: z.string().trim().max(500).optional(),
    title: sectionTitle,
  }),
  z.object({ kind: z.literal('VIDEO'), url: youtubeUrl, title: sectionTitle }),
  z.object({
    kind: z.literal('PDF'),
    url: internalFileUrl,
    title: sectionTitle,
  }),
  z.object({
    kind: z.literal('QUIZ'),
    questions: z.array(quizQuestionSchema).min(1).max(10),
    title: sectionTitle,
  }),
  z.object({
    kind: z.literal('CAROUSEL'),
    images: carouselImagesSchema,
    title: sectionTitle,
  }),
  z.object({
    kind: z.literal('FLASHCARD'),
    cards: flashcardsSchema,
    title: sectionTitle,
  }),
  z.object({
    kind: z.literal('EXAM'),
    questions: z.array(quizQuestionSchema).min(1).max(30),
    passScore: z.number().int().min(0).max(100).default(60),
    shuffle: z.boolean().default(false),
    title: sectionTitle,
  }),
])

const sectionPatchSchema = z
  .object({
    markdown: z.string().min(1).optional(),
    url: z.string().trim().min(1).max(500).optional(),
    caption: z.string().trim().max(500).nullable().optional(),
    title: z.string().trim().min(1).max(120).nullable().optional(),
    questions: z.array(quizQuestionSchema).min(1).max(30).optional(),
    images: carouselImagesSchema.optional(),
    cards: flashcardsSchema.optional(),
    passScore: z.number().int().min(0).max(100).optional(),
    shuffle: z.boolean().optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: 'Nada que actualizar',
  })

const reorderSchema = z.object({
  order: z.array(z.number().int().positive()).min(1),
})

type SectionKind = z.infer<typeof sectionPayloadSchema>['kind']

interface SectionRow {
  id: number
  kind: SectionKind
  payload: unknown
  sort_order: number
}

function parsePayload(payload: unknown): Record<string, unknown> {
  if (typeof payload === 'string') {
    return JSON.parse(payload) as Record<string, unknown>
  }
  return (payload ?? {}) as Record<string, unknown>
}

async function findTopic(courseSlug: string | string[], topicSlug: string | string[]) {
  const courseValue = Array.isArray(courseSlug) ? courseSlug[0] : courseSlug
  const topicValue = Array.isArray(topicSlug) ? topicSlug[0] : topicSlug
  const course = await db('note').select('note.id').where('note.slug', courseValue).first()
  if (!course) return null
  const topic = await db('topic')
    .select('topic.id')
    .where({ 'topic.note_id': course.id, 'topic.slug': topicValue })
    .first()
  return topic ?? null
}

async function checkInternalFile(url: string, expected: 'image' | 'pdf'): Promise<void> {
  const key = decodeURIComponent(url.slice('/api/files/'.length))
  const file = await db('file').select('file.mime').where({ storage_key: key }).first()
  if (!file) {
    throw createError('Archivo inexistente', 404, 'NOT_FOUND')
  }
  const mime = String(file.mime)
  if (expected === 'image' && !mime.startsWith('image/')) {
    throw createError('Se esperaba una imagen', 415, 'UNSUPPORTED_MEDIA')
  }
  if (expected === 'pdf' && mime !== 'application/pdf') {
    throw createError('Se esperaba un PDF', 415, 'UNSUPPORTED_MEDIA')
  }
}

// Re-deriva topic.content_html/search_text desde las secciones TEXT.
// Los temas sin secciones conservan sus columnas legacy intactas.
export async function refreshTopicDerived(topicId: number): Promise<void> {
  const rows = (await db('topic_section')
    .select('topic_section.id', 'topic_section.kind', 'topic_section.payload')
    .where({ 'topic_section.topic_id': topicId })
    .orderBy('topic_section.sort_order', 'asc')) as {
    id: number
    kind: SectionKind
    payload: unknown
  }[]
  const htmlParts: string[] = []
  const searchParts: string[] = []
  for (const row of rows) {
    const payload = parsePayload(row.payload)
    if (typeof payload.title === 'string' && payload.title.trim()) {
      searchParts.push(payload.title.trim())
    }
    if (row.kind === 'TEXT') {
      const markdown = String(payload.markdown ?? '')
      if (!markdown.trim()) continue
      const derived = await renderMarkdown(markdown)
      payload.html = derived.content_html
      await db('topic_section').where({ id: row.id }).update({ payload: JSON.stringify(payload) })
      htmlParts.push(derived.content_html)
      searchParts.push(derived.search_text)
    } else if (row.kind === 'QUIZ' || row.kind === 'EXAM') {
      const questions = Array.isArray(payload.questions)
        ? (payload.questions as { q?: unknown; options?: unknown }[])
        : []
      for (const question of questions) {
        if (typeof question.q === 'string') searchParts.push(question.q)
        if (Array.isArray(question.options)) {
          for (const option of question.options) {
            if (typeof option === 'string') searchParts.push(option)
          }
        }
      }
    } else if (row.kind === 'FLASHCARD' && Array.isArray(payload.cards)) {
      const cards = payload.cards as { front?: unknown; back?: unknown }[]
      for (const card of cards) {
        if (typeof card.front === 'string') searchParts.push(card.front)
        if (typeof card.back === 'string') searchParts.push(card.back)
      }
    } else if (row.kind === 'IMAGE' && typeof payload.caption === 'string') {
      searchParts.push(payload.caption)
    } else if (row.kind === 'CAROUSEL' && Array.isArray(payload.images)) {
      const slides = payload.images as { caption?: unknown }[]
      for (const slide of slides) {
        if (typeof slide.caption === 'string') searchParts.push(slide.caption)
      }
    }
  }
  await db('topic')
    .where({ id: topicId })
    .update({
      content_html: htmlParts.join('\n'),
      search_text: searchParts.join('\n').slice(0, 20000),
    })
}

export async function getTopicSections(topicId: number): Promise<SectionRow[]> {
  const rows = await db('topic_section')
    .select('topic_section.id', 'topic_section.kind', 'topic_section.payload', 'topic_section.sort_order')
    .where({ 'topic_section.topic_id': topicId })
    .orderBy('topic_section.sort_order', 'asc')
  return rows.map((row: { id: number; kind: SectionKind; payload: unknown; sort_order: number }) => ({
    id: row.id,
    kind: row.kind,
    payload: parsePayload(row.payload),
    sort_order: row.sort_order,
  }))
}

export const sectionsRouter = Router()

sectionsRouter.post(
  '/courses/:slug/:topicSlug/sections',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const parsed = sectionPayloadSchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const topic = await findTopic(req.params.slug, req.params.topicSlug)
    if (!topic) {
      throw createError('Tema inexistente', 404, 'NOT_FOUND')
    }
    const { kind, ...payload } = parsed.data
    if (kind === 'IMAGE' && 'url' in payload) {
      await checkInternalFile(payload.url as string, 'image')
    }
    if (kind === 'PDF' && 'url' in payload) {
      await checkInternalFile(payload.url as string, 'pdf')
    }
    if (kind === 'CAROUSEL' && 'images' in payload) {
      const slides = payload.images as { url: string }[]
      for (const slide of slides) {
        await checkInternalFile(slide.url, 'image')
      }
    }
    const maxRow = await db('topic_section')
      .where({ topic_id: topic.id })
      .max('sort_order as maxOrder')
      .first()
    const maxOrder = Number(maxRow?.maxOrder ?? -1)
    const [id] = await db('topic_section').insert({
      topic_id: topic.id,
      kind,
      payload: JSON.stringify(payload),
      sort_order: maxOrder + 1,
    })
    await refreshTopicDerived(topic.id as number)
    return res.status(201).json({ section: { id, kind } })
  },
)

sectionsRouter.patch(
  '/courses/:slug/:topicSlug/sections/:id',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const parsed = sectionPatchSchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const topic = await findTopic(req.params.slug, req.params.topicSlug)
    if (!topic) {
      throw createError('Tema inexistente', 404, 'NOT_FOUND')
    }
    const row = await db('topic_section')
      .select('topic_section.id', 'topic_section.kind', 'topic_section.payload')
      .where({ id: Number(req.params.id), topic_id: topic.id })
      .first()
    if (!row) {
      throw createError('Sección inexistente', 404, 'NOT_FOUND')
    }
    const kind = row.kind as SectionKind
    const allowed: Record<SectionKind, string[]> = {
      TEXT: ['markdown', 'title'],
      IMAGE: ['url', 'caption', 'title'],
      VIDEO: ['url', 'title'],
      PDF: ['url', 'title'],
      QUIZ: ['questions', 'title'],
      CAROUSEL: ['images', 'title'],
      FLASHCARD: ['cards', 'title'],
      EXAM: ['questions', 'passScore', 'shuffle', 'title'],
    }
    const payload = parsePayload(row.payload)
    for (const [key, value] of Object.entries(parsed.data)) {
      if (value === undefined || !allowed[kind].includes(key)) continue
      payload[key] = value
    }
    // Revalida la URL según el tipo (dominio YouTube / archivo interno).
    if (kind === 'VIDEO' && typeof payload.url === 'string') {
      const check = youtubeUrl.safeParse(payload.url)
      if (!check.success) {
        throw createError('Solo se admiten URLs de YouTube', 400, 'VALIDATION_ERROR')
      }
    }
    if (kind === 'IMAGE' && typeof payload.url === 'string') {
      if (!payload.url.startsWith('/api/files/')) {
        throw createError('Sube el archivo primero con el flujo del admin', 400, 'VALIDATION_ERROR')
      }
      await checkInternalFile(payload.url, 'image')
    }
    if (kind === 'PDF' && typeof payload.url === 'string') {
      if (!payload.url.startsWith('/api/files/')) {
        throw createError('Sube el archivo primero con el flujo del admin', 400, 'VALIDATION_ERROR')
      }
      await checkInternalFile(payload.url, 'pdf')
    }
    if (kind === 'CAROUSEL' && payload.images !== undefined) {
      const check = carouselImagesSchema.safeParse(payload.images)
      if (!check.success) {
        throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
      }
      for (const slide of check.data) {
        await checkInternalFile(slide.url, 'image')
      }
    }
    if (kind === 'TEXT' && typeof payload.markdown !== 'string') {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    if (kind === 'QUIZ') {
      const check = z.array(quizQuestionSchema).min(1).max(10).safeParse(payload.questions)
      if (!check.success) {
        throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
      }
    }
    if (kind === 'EXAM') {
      const questionsCheck = z
        .array(quizQuestionSchema)
        .min(1)
        .max(30)
        .safeParse(payload.questions)
      const passCheck = z.number().int().min(0).max(100).default(60).safeParse(payload.passScore)
      const shuffleCheck = z.boolean().default(false).safeParse(payload.shuffle)
      if (!questionsCheck.success || !passCheck.success || !shuffleCheck.success) {
        throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
      }
    }
    if (kind === 'FLASHCARD' && payload.cards !== undefined) {
      const check = flashcardsSchema.safeParse(payload.cards)
      if (!check.success) {
        throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
      }
    }
    await db('topic_section')
      .where({ id: row.id })
      .update({ payload: JSON.stringify(payload) })
    if (kind === 'PDF') {
      await markTopicPdfOverlaysOutdated(topic.id as number)
    }
    await refreshTopicDerived(topic.id as number)
    return res.json({ ok: true })
  },
)

sectionsRouter.delete(
  '/courses/:slug/:topicSlug/sections/:id',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const topic = await findTopic(req.params.slug, req.params.topicSlug)
    if (!topic) {
      throw createError('Tema inexistente', 404, 'NOT_FOUND')
    }
    const existing = await db('topic_section')
      .select('topic_section.kind')
      .where({ id: Number(req.params.id), topic_id: topic.id })
      .first()
    if (!existing) {
      throw createError('Sección inexistente', 404, 'NOT_FOUND')
    }
    const deleted = await db('topic_section')
      .where({ id: Number(req.params.id), topic_id: topic.id })
      .del()
    if (deleted === 0) {
      throw createError('Sección inexistente', 404, 'NOT_FOUND')
    }
    if (existing.kind === 'PDF') {
      await markTopicPdfOverlaysOutdated(topic.id as number)
    }
    await refreshTopicDerived(topic.id as number)
    return res.status(204).end()
  },
)

sectionsRouter.put(
  '/courses/:slug/:topicSlug/sections/reorder',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const parsed = reorderSchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const topic = await findTopic(req.params.slug, req.params.topicSlug)
    if (!topic) {
      throw createError('Tema inexistente', 404, 'NOT_FOUND')
    }
    const existing = await db('topic_section')
      .select('topic_section.id')
      .where({ topic_id: topic.id })
    const existingIds = new Set(existing.map((row: { id: number }) => row.id))
    if (
      parsed.data.order.length !== existingIds.size ||
      !parsed.data.order.every((id) => existingIds.has(id))
    ) {
      throw createError(
        'El orden debe incluir todas las secciones del tema',
        400,
        'VALIDATION_ERROR',
      )
    }
    await db.transaction(async (trx) => {
      for (const [position, id] of parsed.data.order.entries()) {
        await trx('topic_section').where({ id }).update({ sort_order: position })
      }
    })
    return res.json({ ok: true })
  },
)
