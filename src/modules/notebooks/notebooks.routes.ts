import { Router } from 'express'
import type { NextFunction, Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../db/knex.js'
import { requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import type { SceneElement, SceneState } from './sceneMerge.js'
import { mergeScene } from './sceneMerge.js'

const isoDate = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => !Number.isNaN(Date.parse(value)))

const notebookMetaSchema = z.object({
  title: z.string().trim().min(1).max(191),
  course_slug: z.string().max(191).nullable(),
  course_title: z.string().max(191).nullable(),
  pinned: z.boolean(),
  sort_order: z.number().int().min(0).max(1_000_000),
  created_at: isoDate,
  updated_at: isoDate,
})

const sceneElementSchema = z
  .record(z.string(), z.unknown())
  .refine((value) => typeof value.id === 'string')

const pageUpsertSchema = z.object({
  topic_slug: z.string().max(191).nullable(),
  topic_title: z.string().max(191).nullable(),
  created_at: isoDate,
  updated_at: isoDate,
  base_version: z.number().int().min(0),
  elements: z.array(sceneElementSchema).max(100_000),
  files: z.record(z.string(), z.unknown()),
  deleted_ink_ids: z.array(z.string()).max(200_000),
})

const reorderSchema = z.object({
  ids: z.array(z.string().max(64)).max(1000),
})

interface NotebookRow {
  id: string
  title: string
  course_slug: string | null
  course_title: string | null
  pinned: boolean | number
  sort_order: number
  deleted_at: Date | string | null
  created_at: Date | string
  updated_at: Date | string
}

interface PageRow {
  id: string
  notebook_id: string
  topic_slug: string | null
  topic_title: string | null
  body: unknown
  version: number
  deleted_ink_ids: unknown
  deleted_at: Date | string | null
  created_at: Date | string
  updated_at: Date | string
}

async function requireUserId(req: Request): Promise<number> {
  const userId = req.user?.id
  if (!userId) {
    throw createError('No autenticado', 401, 'UNAUTHENTICATED')
  }
  return userId
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T
    } catch {
      return fallback
    }
  }
  if (value === null || value === undefined) return fallback
  return value as T
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
    return value
  }
  return new Date().toISOString()
}

async function dbNow(): Promise<Date> {
  const result = (await db.raw('SELECT NOW() AS now')) as unknown
  const rows = Array.isArray(result) && Array.isArray(result[0]) ? (result[0] as unknown[]) : result
  const first = Array.isArray(rows) ? rows[0] : undefined
  const value = first && typeof first === 'object' ? (first as { now?: unknown }).now : undefined
  if (value instanceof Date) return value
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return new Date()
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { code?: unknown; errno?: unknown }
  return candidate.code === 'ER_DUP_ENTRY' || candidate.errno === 1062
}

function validId(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) {
    throw createError('Recurso inexistente', 404, 'NOT_FOUND')
  }
  return value
}

function parseSince(value: unknown): Date | null {
  if (typeof value !== 'string' || value.length === 0) return null
  const time = Date.parse(value)
  if (Number.isNaN(time)) {
    throw createError('Cursor inválido', 400, 'VALIDATION_ERROR')
  }
  return new Date(time)
}

function storedScene(row: PageRow): SceneState {
  const body = parseJson<{ elements?: unknown; files?: unknown }>(row.body, {})
  const elements = Array.isArray(body.elements) ? (body.elements as SceneElement[]) : []
  const files =
    body.files && typeof body.files === 'object' ? (body.files as Record<string, unknown>) : {}
  const deleted = parseJson<unknown>(row.deleted_ink_ids, [])
  const deletedInkIds = Array.isArray(deleted)
    ? deleted.filter((entry): entry is string => typeof entry === 'string')
    : []
  return { elements, files, deletedInkIds }
}

function serializeScene(scene: SceneState): { body: string; deleted_ink_ids: string } {
  return {
    body: JSON.stringify({ elements: scene.elements, files: scene.files }),
    deleted_ink_ids: JSON.stringify(scene.deletedInkIds),
  }
}

function pageDto(row: PageRow) {
  const scene = storedScene(row)
  return {
    id: row.id,
    topic_slug: row.topic_slug,
    topic_title: row.topic_title,
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
    version: row.version,
    elements: scene.elements,
    files: scene.files,
    deleted_ink_ids: scene.deletedInkIds,
  }
}

function notebookMetaDto(row: NotebookRow) {
  return {
    id: row.id,
    title: row.title,
    course_slug: row.course_slug,
    course_title: row.course_title,
    pinned: Boolean(row.pinned),
    sort_order: row.sort_order,
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  }
}

function notebookDto(row: NotebookRow, pageRows: PageRow[]) {
  const alive = pageRows.filter((page) => page.deleted_at === null)
  const deletedIds = pageRows.filter((page) => page.deleted_at !== null).map((page) => page.id)
  return {
    ...notebookMetaDto(row),
    pages: alive.map(pageDto),
    deleted_page_ids: deletedIds,
  }
}

async function touchNotebook(notebookId: string): Promise<void> {
  await db('notebook').where({ id: notebookId }).update({ updated_at: db.fn.now() })
}

async function purgeExpiredTombstones(): Promise<void> {
  await db.raw(
    'DELETE FROM notebook_page WHERE deleted_at IS NOT NULL AND deleted_at < DATE_SUB(NOW(), INTERVAL 30 DAY)',
  )
  await db.raw(
    'DELETE FROM notebook WHERE deleted_at IS NOT NULL AND deleted_at < DATE_SUB(NOW(), INTERVAL 30 DAY)',
  )
}

async function findOwnedNotebook(userId: number, notebookId: string) {
  return (await db('notebook')
    .where({ id: notebookId, user_id: userId })
    .whereNull('deleted_at')
    .first()) as NotebookRow | undefined
}

export const notebooksRouter = Router()

notebooksRouter.use(requireAuth)

notebooksRouter.use(async (req: Request, _res: Response, next: NextFunction) => {
  const row = await db('user').select('notebooks_enabled').where({ id: req.user?.id }).first()
  if (!row?.notebooks_enabled) {
    next(createError('Cuadernos desactivados', 403, 'NOTEBOOKS_DISABLED'))
    return
  }
  next()
})

notebooksRouter.get('/', async (req: Request, res: Response) => {
  const userId = await requireUserId(req)
  const since = parseSince(req.query.since)
  if (!since) await purgeExpiredTombstones()
  const now = await dbNow()
  const syncedAt = new Date(Math.floor(now.getTime() / 1000) * 1000)

  let query = db('notebook').where({ user_id: userId })
  if (since) query = query.where('updated_at', '>=', since)
  const notebookRows = (await query.orderBy('created_at', 'asc')) as NotebookRow[]

  const alive = notebookRows.filter((row) => row.deleted_at === null)
  const deleted = notebookRows.filter((row) => row.deleted_at !== null).map((row) => row.id)

  const pagesByNotebook = new Map<string, PageRow[]>()
  if (alive.length > 0) {
    const pageRows = (await db('notebook_page')
      .whereIn(
        'notebook_id',
        alive.map((row) => row.id),
      )
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')) as PageRow[]
    for (const page of pageRows) {
      const list = pagesByNotebook.get(page.notebook_id) ?? []
      list.push(page)
      pagesByNotebook.set(page.notebook_id, list)
    }
  }

  const notebooks = alive.map((row) => notebookDto(row, pagesByNotebook.get(row.id) ?? []))
  return res.json({ notebooks, deleted, syncedAt: syncedAt.toISOString() })
})

notebooksRouter.put('/reorder', async (req: Request, res: Response) => {
  const parsed = reorderSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }
  const userId = await requireUserId(req)
  for (const [index, notebookId] of parsed.data.ids.entries()) {
    await db('notebook')
      .where({ id: notebookId, user_id: userId })
      .whereNull('deleted_at')
      .update({ sort_order: index, updated_at: db.fn.now() })
  }
  return res.status(204).end()
})

notebooksRouter.put('/:id', async (req: Request, res: Response) => {
  const notebookId = validId(req.params.id)
  const parsed = notebookMetaSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }
  const userId = await requireUserId(req)
  const data = parsed.data

  const existing = (await db('notebook')
    .where({ id: notebookId, user_id: userId })
    .first()) as NotebookRow | undefined
  if (existing?.deleted_at) {
    throw createError('Cuaderno inexistente', 404, 'NOT_FOUND')
  }

  const fields = {
    title: data.title,
    course_slug: data.course_slug,
    course_title: data.course_title,
    pinned: data.pinned,
    sort_order: data.sort_order,
    updated_at: db.fn.now(),
  }

  if (existing) {
    await db('notebook').where({ id: notebookId, user_id: userId }).update(fields)
    const updated = (await db('notebook').where({ id: notebookId }).first()) as NotebookRow
    return res.json({ notebook: notebookMetaDto(updated) })
  }

  if (data.course_slug) {
    await db('notebook')
      .where({ user_id: userId, course_slug: data.course_slug })
      .whereNotNull('deleted_at')
      .del()
  }

  try {
    await db('notebook').insert({
      id: notebookId,
      user_id: userId,
      ...fields,
      created_at: new Date(data.created_at),
    })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    const mine = (await db('notebook')
      .where({ id: notebookId, user_id: userId })
      .first()) as NotebookRow | undefined
    if (!mine || mine.deleted_at) {
      throw createError('Conflicto de cuaderno', 409, 'CONFLICT')
    }
    await db('notebook').where({ id: notebookId, user_id: userId }).update(fields)
    const updated = (await db('notebook').where({ id: notebookId }).first()) as NotebookRow
    return res.json({ notebook: notebookMetaDto(updated) })
  }

  const created = (await db('notebook').where({ id: notebookId }).first()) as NotebookRow
  return res.json({ notebook: notebookMetaDto(created) })
})

notebooksRouter.delete('/:id', async (req: Request, res: Response) => {
  const notebookId = validId(req.params.id)
  const userId = await requireUserId(req)
  const existing = (await db('notebook')
    .where({ id: notebookId, user_id: userId })
    .first()) as NotebookRow | undefined
  if (!existing) {
    throw createError('Cuaderno inexistente', 404, 'NOT_FOUND')
  }
  if (!existing.deleted_at) {
    await db('notebook').where({ id: notebookId, user_id: userId }).update({
      deleted_at: db.fn.now(),
      updated_at: db.fn.now(),
    })
    await db('notebook_page').where({ notebook_id: notebookId }).update({
      body: '{}',
      deleted_ink_ids: '[]',
      deleted_at: db.fn.now(),
      updated_at: db.fn.now(),
    })
  }
  return res.status(204).end()
})

notebooksRouter.put('/:id/pages/:pageId', async (req: Request, res: Response) => {
  const notebookId = validId(req.params.id)
  const pageId = validId(req.params.pageId)
  const parsed = pageUpsertSchema.safeParse(req.body)
  if (!parsed.success) {
    throw createError('Datos inválidos', 400, 'VALIDATION_ERROR')
  }
  const userId = await requireUserId(req)
  const notebook = await findOwnedNotebook(userId, notebookId)
  if (!notebook) {
    throw createError('Cuaderno inexistente', 404, 'NOT_FOUND')
  }

  const data = parsed.data
  const incoming: SceneState = {
    elements: data.elements as unknown as SceneElement[],
    files: data.files,
    deletedInkIds: data.deleted_ink_ids,
  }

  let row = (await db('notebook_page')
    .where({ id: pageId, notebook_id: notebookId })
    .first()) as PageRow | undefined
  if (row?.deleted_at) {
    throw createError('Página inexistente', 404, 'NOT_FOUND')
  }

  let shouldMerge = true
  if (!row) {
    shouldMerge = false
    const merged = mergeScene({ elements: [], files: {}, deletedInkIds: [] }, incoming)
    try {
      await db('notebook_page').insert({
        id: pageId,
        notebook_id: notebookId,
        topic_slug: data.topic_slug,
        topic_title: data.topic_title,
        ...serializeScene(merged),
        version: 1,
        created_at: new Date(data.created_at),
        updated_at: db.fn.now(),
      })
      row = (await db('notebook_page').where({ id: pageId }).first()) as PageRow
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      const clash = (await db('notebook_page').where({ id: pageId }).first()) as
        | PageRow
        | undefined
      if (!clash || clash.deleted_at) {
        throw createError('Página inexistente', 404, 'NOT_FOUND')
      }
      if (clash.notebook_id !== notebookId) {
        throw createError('Conflicto de página', 409, 'CONFLICT')
      }
      row = clash
      shouldMerge = true
    }
  }

  if (shouldMerge && row) {
    const current = row as PageRow
    const merged = mergeScene(storedScene(current), incoming)
    await db('notebook_page').where({ id: pageId, notebook_id: notebookId }).update({
      ...serializeScene(merged),
      version: (current.version ?? 0) + 1,
      topic_slug: data.topic_slug,
      topic_title: data.topic_title,
      updated_at: db.fn.now(),
    })
    row = (await db('notebook_page').where({ id: pageId }).first()) as PageRow
  }

  await touchNotebook(notebookId)
  return res.json({ page: pageDto(row as PageRow) })
})

notebooksRouter.delete('/:id/pages/:pageId', async (req: Request, res: Response) => {
  const notebookId = validId(req.params.id)
  const pageId = validId(req.params.pageId)
  const userId = await requireUserId(req)
  const notebook = await findOwnedNotebook(userId, notebookId)
  if (!notebook) {
    throw createError('Cuaderno inexistente', 404, 'NOT_FOUND')
  }
  const row = (await db('notebook_page')
    .where({ id: pageId, notebook_id: notebookId })
    .first()) as PageRow | undefined
  if (!row) {
    throw createError('Página inexistente', 404, 'NOT_FOUND')
  }
  if (!row.deleted_at) {
    await db('notebook_page').where({ id: pageId, notebook_id: notebookId }).update({
      body: '{}',
      deleted_ink_ids: '[]',
      deleted_at: db.fn.now(),
      updated_at: db.fn.now(),
    })
  }
  await touchNotebook(notebookId)
  return res.status(204).end()
})
