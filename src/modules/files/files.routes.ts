import { promises as fs } from 'node:fs'
import path from 'node:path'
import { Router } from 'express'
import type { Request, Response } from 'express'
import multer from 'multer'
import { z } from 'zod'
import { env } from '../../config/env.js'
import { optionalAuth, requireAdmin, requireAuth } from '../../middleware/auth.js'
import { createError } from '../../middleware/errors.js'
import { assertFileReadable, fileGate } from '../../shared/access.js'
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
