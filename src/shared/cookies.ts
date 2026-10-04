import type { Response } from 'express'
import { env } from '../config/env.js'

export const ACCESS_COOKIE = 'access_token'
export const REFRESH_COOKIE = 'refresh_token'

function parseTtlToMs(value: string): number {
  const match = /^(\d+)([smhd])$/.exec(value.trim())
  if (!match) {
    throw new Error(`TTL inválido: ${value}`)
  }
  const amount = Number(match[1])
  const unit = match[2]
  const factor =
    unit === 's'
      ? 1000
      : unit === 'm'
        ? 60 * 1000
        : unit === 'h'
          ? 3600 * 1000
          : 86400 * 1000
  return amount * factor
}

export function setAuthCookies(
  res: Response,
  tokens: { access: string; refresh: string },
): void {
  const base = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: env.COOKIE_SECURE,
    path: '/',
  }
  res.cookie(ACCESS_COOKIE, tokens.access, {
    ...base,
    maxAge: parseTtlToMs(env.ACCESS_TOKEN_TTL),
  })
  res.cookie(REFRESH_COOKIE, tokens.refresh, {
    ...base,
    maxAge: parseTtlToMs(env.REFRESH_TOKEN_TTL),
  })
}

export function clearAuthCookies(res: Response): void {
  const base = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: env.COOKIE_SECURE,
    path: '/',
  }
  res.clearCookie(ACCESS_COOKIE, base)
  res.clearCookie(REFRESH_COOKIE, base)
}
