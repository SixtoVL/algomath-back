import cookieParser from 'cookie-parser'
import cors from 'cors'
import express from 'express'
import type { Express } from 'express'
import helmet from 'helmet'
import { env } from './config/env.js'
import { requireOrigin, serviceTokenAuth } from './middleware/auth.js'
import { errorHandler, notFoundHandler, requestId } from './middleware/errors.js'
import { globalLimiter } from './middleware/rateLimit.js'
import { adminRouter } from './modules/admin/admin.routes.js'
import { authRouter } from './modules/auth/auth.routes.js'
import { coursesRouter } from './modules/courses/courses.routes.js'
import { filesRouter } from './modules/files/files.routes.js'
import { healthRouter } from './modules/health/health.routes.js'
import { notebooksRouter } from './modules/notebooks/notebooks.routes.js'
import { overlaysRouter } from './modules/overlays/overlays.routes.js'
import { progressRouter } from './modules/progress/progress.routes.js'
import { sectionsRouter } from './modules/sections/sections.routes.js'
import { tagsRouter } from './modules/tags/tags.routes.js'
import { topicsRouter } from './modules/topics/topics.routes.js'
import { usersRouter } from './modules/users/users.routes.js'

export function createApp(): Express {
  const app = express()

  app.disable('x-powered-by')
  app.use(helmet())
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }))
  app.use(express.json({ limit: '30mb' }))
  app.use(cookieParser())
  app.use(requestId)
  app.use(globalLimiter)
  app.use(serviceTokenAuth)
  app.use(requireOrigin)

  app.use('/api/auth', authRouter)
  app.use('/api/admin', adminRouter)
  app.use('/api/health', healthRouter)
  app.use('/api/users', usersRouter)
  app.use('/api/courses', coursesRouter)
  app.use('/api/tags', tagsRouter)
  app.use('/api/files', filesRouter)
  app.use('/api/progress', progressRouter)
  app.use('/api/notebooks', notebooksRouter)
  app.use('/api', topicsRouter)
  app.use('/api', sectionsRouter)
  app.use('/api', overlaysRouter)

  app.use(notFoundHandler)
  app.use(errorHandler)

  return app
}
