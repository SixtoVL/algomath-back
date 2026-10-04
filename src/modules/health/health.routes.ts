import { Router } from 'express'
import type { Request, Response } from 'express'
import { checkDatabase } from '../../db/knex.js'

export const healthRouter = Router()

healthRouter.get('/', async (_req: Request, res: Response) => {
  const db = await checkDatabase()
  const status = db.up ? 'ok' : 'degraded'
  res.status(db.up ? 200 : 503).json({
    status,
    db: db.up ? 'up' : 'down',
    latencyMs: db.latencyMs,
  })
})
