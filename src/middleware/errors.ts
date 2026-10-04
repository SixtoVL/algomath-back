import { randomUUID } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'

export interface AppError extends Error {
  statusCode?: number
  code?: string
}

export function createError(
  message: string,
  statusCode = 500,
  code = 'INTERNAL_ERROR',
): AppError {
  const error = new Error(message) as AppError
  error.statusCode = statusCode
  error.code = code
  return error
}

export function requestId(_req: Request, res: Response, next: NextFunction): void {
  res.locals.requestId = randomUUID()
  next()
}

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'Recurso no encontrado' },
  })
}

// Express exige 4 argumentos para reconocer un middleware de errores.
export function errorHandler(
  err: AppError,
  _req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction,
): void {
  const statusCode = err.statusCode ?? 500
  const code = err.code ?? 'INTERNAL_ERROR'
  const message = statusCode >= 500 ? 'Error interno del servidor' : err.message

  if (statusCode >= 500) {
    console.error(`[${res.locals.requestId}]`, err)
  }

  res.status(statusCode).json({ error: { code, message } })
}
