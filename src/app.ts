import cookieParser from 'cookie-parser'
import cors from 'cors'
import express from 'express'
import type { Express } from 'express'
import helmet from 'helmet'
import { env } from './config/env.js'
import { requireOrigin } from './middleware/auth.js'
import { errorHandler, notFoundHandler, requestId } from './middleware/errors.js'
import { globalLimiter } from './middleware/rateLimit.js'
import { authRouter } from './modules/auth/auth.routes.js'
import { coursesRouter } from './modules/courses/courses.routes.js'
import { healthRouter } from './modules/health/health.routes.js'
import { invitationsRouter } from './modules/invitations/invitations.routes.js'
import { subjectsRouter } from './modules/subjects/subjects.routes.js'
import { usersRouter } from './modules/users/users.routes.js'

export function createApp(): Express {
  const app = express()

  app.disable('x-powered-by')
  app.use(helmet())
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }))
  app.use(express.json({ limit: '1mb' }))
  app.use(cookieParser())
  app.use(requestId)
  app.use(globalLimiter)
  app.use(requireOrigin)

  app.use('/api/auth', authRouter)
  app.use('/api/health', healthRouter)
  app.use('/api/invitations', invitationsRouter)
  app.use('/api/users', usersRouter)
  app.use('/api/subjects', subjectsRouter)
  app.use('/api/courses', coursesRouter)

  app.use(notFoundHandler)
  app.use(errorHandler)

  return app
}
