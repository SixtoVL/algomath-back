import type { NextFunction, Request, Response } from 'express'
import { env } from '../config/env.js'
import { db } from '../db/knex.js'
import { createError } from './errors.js'
import { verifyAccessToken } from '../shared/jwt.js'
import { hashToken } from '../shared/tokens.js'

export interface SessionUser {
  id: number
  role: string
}

export async function serviceTokenAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = req.get('x-api-token')
  if (!token) {
    next()
    return
  }
  try {
    const row = await db('user')
      .join('role', 'role.id', 'user.role_id')
      .select('user.id as id', 'role.name as role')
      .where({ 'user.service_token_hash': hashToken(token), 'user.status': 'ACTIVE' })
      .first()
    if (!row) {
      next(createError('Token de servicio inválido', 401, 'UNAUTHENTICATED'))
      return
    }
    req.user = { id: row.id as number, role: row.role as string }
    req.serviceAuth = true
    next()
  } catch {
    next(createError('Token de servicio inválido', 401, 'UNAUTHENTICATED'))
  }
}

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (req.serviceAuth) {
    next()
    return
  }
  const token = req.cookies?.access_token as string | undefined
  if (!token) {
    next(createError('No autenticado', 401, 'UNAUTHENTICATED'))
    return
  }
  try {
    const payload = await verifyAccessToken(token)
    req.user = { id: payload.sub, role: payload.role }
    next()
  } catch {
    next(createError('Sesión inválida o expirada', 401, 'UNAUTHENTICATED'))
  }
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(createError('No autenticado', 401, 'UNAUTHENTICATED'))
    return
  }
  if (req.user.role !== 'ADMIN') {
    next(createError('Sin permiso', 403, 'FORBIDDEN'))
    return
  }
  next()
}

// Sesión opcional para rutas públicas: si hay cookie válida se adjunta el
// usuario; si no hay (o es inválida), se sigue como anónimo sin 401.
// Sirve a la matriz CUSTOM (página pública, temas con candado).
export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = req.cookies?.access_token as string | undefined
  if (!token) {
    next()
    return
  }
  try {
    const payload = await verifyAccessToken(token)
    req.user = { id: payload.sub, role: payload.role }
    next()
  } catch {
    next()
  }
}

const MUTATIONS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function requireOrigin(req: Request, _res: Response, next: NextFunction): void {
  if (!MUTATIONS.has(req.method)) {
    next()
    return
  }
  if (req.serviceAuth) {
    next()
    return
  }
  const origin = req.get('origin')
  const allowed = env.CORS_ORIGIN.split(',').map((item) => item.trim())
  if (!origin || !allowed.includes(origin)) {
    next(createError('Origen no permitido', 403, 'FORBIDDEN'))
    return
  }
  next()
}
