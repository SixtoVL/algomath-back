import cookieParser from 'cookie-parser'
import cors from 'cors'
import express from 'express'
import type { Express } from 'express'
import rateLimit from 'express-rate-limit'
import helmet from 'helmet'
import { env } from './config/env.js'
import { errorHandler, notFoundHandler, requestId } from './middleware/errors.js'
import { healthRouter } from './modules/health/health.routes.js'

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    error: { code: 'RATE_LIMITED', message: 'Demasiadas peticiones, intenta más tarde' },
  },
})

export function createApp(): Express {
  const app = express()

  app.disable('x-powered-by')
  app.use(helmet())
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }))
  app.use(express.json({ limit: '1mb' }))
  app.use(cookieParser())
  app.use(requestId)
  app.use(globalLimiter)

  app.use('/api/auth', authLimiter)
  app.use('/api/health', healthRouter)

  app.use(notFoundHandler)
  app.use(errorHandler)

  return app
}
