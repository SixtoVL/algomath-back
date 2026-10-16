import rateLimit from 'express-rate-limit'
import { env } from '../config/env.js'

// En test se salta el límite: la suite hace cientos de peticiones desde la
// misma IP en segundos y el 429 resultante es ruido, no cobertura.
const skipInTest = () => env.NODE_ENV === 'test'

export const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: skipInTest,
})

export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: skipInTest,
  message: {
    error: { code: 'RATE_LIMITED', message: 'Demasiadas peticiones, intenta más tarde' },
  },
})
