import { promises as fs } from 'node:fs'
import path from 'node:path'
import { Router } from 'express'
import type { Request, Response } from 'express'
import multer from 'multer'
import { z } from 'zod'
import { env } from '../../config/env.js'
import { optionalAuth, requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { assertFileReadable, fileGate, fileReferenceCount } from '../../shared/access.js'
import { db } from '../../db/knex.js'
import { LocalStorageProvider } from '../../shared/storage.js'

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024 },
})

const ALLOWED_MIME = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
])

const kindSchema = z.object({
  kind: z.enum(['pdf', 'image']).optional(),
})

export const filesRouter = Router()
const storage = new LocalStorageProvider(env.UPLOAD_DIR)

filesRouter.post(
  '/',
  requireAuth,
  requireAdmin,
  upload.single('file'),
  async (req: Request, res: Response) => {
    const parsed = kindSchema.safeParse(req.query)
    if (!parsed.success) {
      throw createError('Parámetros inválidos', 400, 'VALIDATION_ERROR')
    }
    if (!req.file) {
      throw createError('Falta el archivo (campo "file")', 400, 'VALIDATION_ERROR')
    }
    if (!ALLOWED_MIME.has(req.file.mimetype)) {
      throw createError('Tipo de archivo no permitido', 415, 'UNSUPPORTED_MEDIA')
    }
    if (parsed.data.kind === 'pdf' && req.file.mimetype !== 'application/pdf') {
      throw createError('Se esperaba un PDF', 415, 'UNSUPPORTED_MEDIA')
    }
    if (parsed.data.kind === 'image' && !req.file.mimetype.startsWith('image/')) {
      throw createError('Se esperaba una imagen', 415, 'UNSUPPORTED_MEDIA')
    }

    const stored = await storage.save(req.file.buffer, req.file.originalname)
    const [id] = await db('file').insert({
      uploaded_by: req.user?.id ?? null,
      original_name: req.file.originalname,
      storage_key: stored.storageKey,
      mime: req.file.mimetype,
      size: req.file.size,
    })
    return res.status(201).json({
      file: {
        id,
        key: stored.storageKey,
        url: `/api/files/${encodeURIComponent(stored.storageKey)}`,
        mime: req.file.mimetype,
        size: req.file.size,
      },
    })
  },
)

filesRouter.get('/', requireAuth, requireAdmin, async (_req: Request, res: Response) => {
  const rows = await db('file')
    .select(
      'file.id',
      'file.original_name',
      'file.storage_key',
      'file.mime',
      'file.size',
      'file.created_at',
      'user.name as uploaded_by_name',
    )
    .leftJoin('user', 'user.id', 'file.uploaded_by')
    .orderBy('file.created_at', 'desc')
  const files = await Promise.all(
    rows.map(async (row: {
      id: number
      original_name: string
      storage_key: string
      mime: string
      size: number
      created_at: Date
      uploaded_by_name: string | null
    }) => ({
      id: row.id,
      name: row.original_name,
      url: `/api/files/${encodeURIComponent(row.storage_key)}`,
      mime: row.mime,
      size: row.size,
      created_at: row.created_at,
      uploaded_by_name: row.uploaded_by_name,
      in_use: (await fileReferenceCount(row.storage_key)) > 0,
    })),
  )
  return res.json({ files })
})

filesRouter.delete(
  '/:id',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      throw createError('Identificador inválido', 400, 'VALIDATION_ERROR')
    }
    const row = await db('file').where({ id }).first()
    if (!row) {
      throw createError('Archivo inexistente', 404, 'NOT_FOUND')
    }
    if ((await fileReferenceCount(row.storage_key)) > 0) {
      throw createError(
        'El archivo está en uso por un curso o tema. Quítalo de ahí antes de eliminarlo.',
        409,
        'FILE_IN_USE',
      )
    }
    await storage.remove(row.storage_key).catch(() => undefined)
    await db('file').where({ id }).del()
    return res.json({ ok: true })
  },
)

filesRouter.get('/:key', optionalAuth, async (req: Request, res: Response) => {
  const key = path.basename(String(req.params.key))
  const row = await db('file').select('mime', 'size').where({ storage_key: key }).first()
  if (!row) {
    throw createError('Archivo inexistente', 404, 'NOT_FOUND')
  }
  // Candado real (§2.6): el archivo hereda el gate del curso/tema que lo
  // referencia. Sin referencias se sirve como hoy.
  assertFileReadable(await fileGate(key, req))
  const absolutePath = path.join(env.UPLOAD_DIR, key)
  try {
    await fs.access(absolutePath)
  } catch {
    throw createError('Archivo inexistente', 404, 'NOT_FOUND')
  }
  res.setHeader('Content-Type', row.mime)
  res.setHeader('Content-Length', String(row.size))
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.sendFile(path.resolve(absolutePath))
})
