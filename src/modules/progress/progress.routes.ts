import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'

const completionSchema = z.object({ completed: z.boolean() })

const examAnswersSchema = z.object({
  answers: z.array(z.number().int().min(0).nullable()).min(1).max(30),
  order: z.array(z.number().int().min(0)).min(1).max(30).optional(),
})

interface StoredAttempt {
  answers: (number | null)[]
  order: number[] | null
}

function parseAttempt(raw: unknown): StoredAttempt | null {
  let payload: unknown = raw
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!payload || typeof payload !== 'object') return null
  const data = payload as { answers?: unknown; order?: unknown }
  if (!Array.isArray(data.answers)) return null
  return {
    answers: data.answers as (number | null)[],
    order: Array.isArray(data.order) ? (data.order as number[]) : null,
  }
}

function matchesQuestions(
  answers: (number | null)[],
  order: number[] | undefined,
  questions: unknown,
): boolean {
  if (!Array.isArray(questions) || questions.length !== answers.length) return false
  for (const [index, answer] of answers.entries()) {
    if (answer === null) continue
    const question = questions[index] as { options?: unknown }
    if (!Array.isArray(question?.options) || answer >= question.options.length) return false
  }
  if (order) {
    if (order.length !== answers.length) return false
    if (new Set(order).size !== order.length) return false
    if (!order.every((value) => value < answers.length)) return false
  }
  return true
}

interface TopicProgressEntry {
  topicId: number
  slug: string
  title: string
  totalSections: number
  completedSections: number
  completedSectionIds: number[]
  completed: boolean
  percent: number
}

async function requireUserId(req: Request): Promise<number> {
  const userId = req.user?.id
  if (!userId) {
    throw createError('No autenticado', 401, 'UNAUTHENTICATED')
  }
  return userId
}

async function computeCourseProgress(userId: number, courseId: number) {
  const topics = (await db('topic')
    .select('topic.id', 'topic.title', 'topic.slug')
    .where({ 'topic.note_id': courseId })
    .orderBy('topic.sort_order', 'asc')) as { id: number; title: string; slug: string }[]
  const topicIds = topics.map((topic) => topic.id)

  const sectionRows = topicIds.length
    ? ((await db('topic_section')
        .select('topic_section.id', 'topic_section.topic_id')
        .whereIn('topic_section.topic_id', topicIds)) as { id: number; topic_id: number }[])
    : []
  const completedRows = topicIds.length
    ? ((await db('user_section_progress')
        .select('user_section_progress.section_id', 'topic_section.topic_id')
        .join('topic_section', 'topic_section.id', 'user_section_progress.section_id')
        .where({ 'user_section_progress.user_id': userId })
        .whereIn('topic_section.topic_id', topicIds)) as { section_id: number; topic_id: number }[])
    : []
  const completedTopicRows = topicIds.length
    ? ((await db('user_topic_progress')
        .select('user_topic_progress.topic_id')
        .where({ 'user_topic_progress.user_id': userId })
        .whereIn('user_topic_progress.topic_id', topicIds)) as { topic_id: number }[])
    : []

  const doneByTopic = new Map<number, Set<number>>()
  for (const row of completedRows) {
    const set = doneByTopic.get(row.topic_id) ?? new Set<number>()
    set.add(row.section_id)
    doneByTopic.set(row.topic_id, set)
  }
  const completedTopicSet = new Set(completedTopicRows.map((row) => row.topic_id))

  let totalUnits = 0
  let completedUnits = 0
  const entries: TopicProgressEntry[] = topics.map((topic) => {
    const totalSections = sectionRows.filter((row) => row.topic_id === topic.id).length
    const completedSectionIds = [...(doneByTopic.get(topic.id) ?? [])]
    const isLegacy = totalSections === 0
    const topicDone = isLegacy
      ? completedTopicSet.has(topic.id)
      : completedSectionIds.length >= totalSections
    const units = isLegacy ? 1 : totalSections
    const done = isLegacy ? (topicDone ? 1 : 0) : completedSectionIds.length
    totalUnits += units
    completedUnits += done
    return {
      topicId: topic.id,
      slug: topic.slug,
      title: topic.title,
      totalSections,
      completedSections: completedSectionIds.length,
      completedSectionIds,
      completed: topicDone,
      percent: Math.round((done / units) * 100),
    }
  })

  return {
    topics: entries,
    totalUnits,
    completedUnits,
    percent: totalUnits > 0 ? Math.round((completedUnits / totalUnits) * 100) : 0,
  }
}

export const progressRouter = Router()

progressRouter.put('/sections/:sectionId', requireAuth, async (req: Request, res: Response) => {
  const parsed = completionSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }
  const userId = await requireUserId(req)
  const sectionId = Number(req.params.sectionId)
  if (!Number.isInteger(sectionId) || sectionId <= 0) {
    throw createError('Sección inexistente', 404, 'NOT_FOUND')
  }
  const section = await db('topic_section').select('topic_section.id').where({ id: sectionId }).first()
  if (!section) {
    throw createError('Sección inexistente', 404, 'NOT_FOUND')
  }
  if (parsed.data.completed) {
    const existing = await db('user_section_progress')
      .where({ user_id: userId, section_id: sectionId })
      .first()
    if (!existing) {
      await db('user_section_progress').insert({ user_id: userId, section_id: sectionId })
    }
  } else {
    await db('user_section_progress').where({ user_id: userId, section_id: sectionId }).del()
  }
  return res.status(204).end()
})

progressRouter.put(
  '/sections/:sectionId/answers',
  requireAuth,
  async (req: Request, res: Response) => {
    const parsed = examAnswersSchema.safeParse(req.body)
    if (!parsed.success) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const userId = await requireUserId(req)
    const sectionId = Number(req.params.sectionId)
    if (!Number.isInteger(sectionId) || sectionId <= 0) {
      throw createError('Sección inexistente', 404, 'NOT_FOUND')
    }
    const section = await db('topic_section')
      .select('topic_section.id', 'topic_section.kind', 'topic_section.payload')
      .where({ id: sectionId })
      .first()
    if (!section) {
      throw createError('Sección inexistente', 404, 'NOT_FOUND')
    }
    if (section.kind !== 'EXAM') {
      throw createError('La sección no es un examen', 400, 'VALIDATION_ERROR')
    }
    const storedPayload =
      typeof section.payload === 'string' ? JSON.parse(section.payload) : section.payload
    const questions = (storedPayload as { questions?: unknown } | null)?.questions
    if (!matchesQuestions(parsed.data.answers, parsed.data.order, questions)) {
      throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
    }
    const payload = JSON.stringify({
      answers: parsed.data.answers,
      order: parsed.data.order ?? null,
    })
    const existing = await db('user_section_answer')
      .where({ user_id: userId, section_id: sectionId })
      .first()
    if (existing) {
      await db('user_section_answer')
        .where({ id: existing.id })
        .update({ payload, updated_at: db.fn.now() })
    } else {
      await db('user_section_answer').insert({
        user_id: userId,
        section_id: sectionId,
        payload,
      })
    }
    return res.status(204).end()
  },
)

progressRouter.get(
  '/sections/:sectionId/answers',
  requireAuth,
  async (req: Request, res: Response) => {
    const userId = await requireUserId(req)
    const sectionId = Number(req.params.sectionId)
    if (!Number.isInteger(sectionId) || sectionId <= 0) {
      throw createError('Sección inexistente', 404, 'NOT_FOUND')
    }
    const section = await db('topic_section')
      .select('topic_section.id', 'topic_section.kind')
      .where({ id: sectionId })
      .first()
    if (!section) {
      throw createError('Sección inexistente', 404, 'NOT_FOUND')
    }
    if (section.kind !== 'EXAM') {
      return res.json({ attempt: null })
    }
    const row = await db('user_section_answer')
      .select('user_section_answer.payload', 'user_section_answer.updated_at')
      .where({ user_id: userId, section_id: sectionId })
      .first()
    const attempt = row ? parseAttempt(row.payload) : null
    if (!attempt) {
      return res.json({ attempt: null })
    }
    return res.json({
      attempt: {
        answers: attempt.answers,
        order: attempt.order,
        updatedAt: row.updated_at,
      },
    })
  },
)

progressRouter.put('/topics/:topicId', requireAuth, async (req: Request, res: Response) => {
  const parsed = completionSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }
  const userId = await requireUserId(req)
  const topicId = Number(req.params.topicId)
  if (!Number.isInteger(topicId) || topicId <= 0) {
    throw createError('Tema inexistente', 404, 'NOT_FOUND')
  }
  const topic = await db('topic').select('topic.id').where({ id: topicId }).first()
  if (!topic) {
    throw createError('Tema inexistente', 404, 'NOT_FOUND')
  }
  if (parsed.data.completed) {
    const existing = await db('user_topic_progress')
      .where({ user_id: userId, topic_id: topicId })
      .first()
    if (!existing) {
      await db('user_topic_progress').insert({ user_id: userId, topic_id: topicId })
    }
  } else {
    await db('user_topic_progress').where({ user_id: userId, topic_id: topicId }).del()
  }
  return res.status(204).end()
})

progressRouter.get('/courses/:slug', requireAuth, async (req: Request, res: Response) => {
  const userId = await requireUserId(req)
  const note = await db('note')
    .select('note.id')
    .where({ 'note.slug': req.params.slug })
    .whereNull('note.deleted_at')
    .first()
  if (!note) {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }
  const progress = await computeCourseProgress(userId, note.id as number)
  return res.json(progress)
})

progressRouter.get('/summary', requireAuth, async (req: Request, res: Response) => {
  const userId = await requireUserId(req)
  const fromSections = (await db('user_section_progress')
    .select('note.id as id', 'note.slug as slug')
    .join('topic_section', 'topic_section.id', 'user_section_progress.section_id')
    .join('topic', 'topic.id', 'topic_section.topic_id')
    .join('note', 'note.id', 'topic.note_id')
    .where({ 'user_section_progress.user_id': userId })
    .whereNull('note.deleted_at')
    .where('note.status', 'PUBLISHED')
    .distinct('note.id as id', 'note.slug as slug')) as { id: number; slug: string }[]
  const fromTopics = (await db('user_topic_progress')
    .select('note.id as id', 'note.slug as slug')
    .join('topic', 'topic.id', 'user_topic_progress.topic_id')
    .join('note', 'note.id', 'topic.note_id')
    .where({ 'user_topic_progress.user_id': userId })
    .whereNull('note.deleted_at')
    .where('note.status', 'PUBLISHED')
    .distinct('note.id as id', 'note.slug as slug')) as { id: number; slug: string }[]

  const courses = new Map<number, string>()
  for (const row of fromSections) courses.set(row.id, row.slug)
  for (const row of fromTopics) courses.set(row.id, row.slug)

  const entries = []
  for (const [id, slug] of courses) {
    const progress = await computeCourseProgress(userId, id)
    entries.push({ slug, percent: progress.percent })
  }
  entries.sort((a, b) => a.slug.localeCompare(b.slug))
  return res.json({ courses: entries })
})
