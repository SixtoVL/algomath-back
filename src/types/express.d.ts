import type { SessionUser } from '../middleware/auth.js'

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser
      serviceAuth?: boolean
    }
  }
}

export {}
