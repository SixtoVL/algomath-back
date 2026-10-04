import { randomUUID } from 'node:crypto'
import * as jose from 'jose'
import { env } from '../config/env.js'

export interface AccessPayload {
  sub: number
  role: string
}

function secret(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

export async function signAccessToken(payload: AccessPayload): Promise<string> {
  return new jose.SignJWT({ role: payload.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(String(payload.sub))
    .setIssuedAt()
    .setExpirationTime(env.ACCESS_TOKEN_TTL)
    .sign(secret(env.JWT_ACCESS_SECRET))
}

export async function verifyAccessToken(token: string): Promise<AccessPayload> {
  const { payload } = await jose.jwtVerify(token, secret(env.JWT_ACCESS_SECRET))
  if (!payload.sub || typeof payload.role !== 'string') {
    throw new Error('Token sin identidad')
  }
  return { sub: Number(payload.sub), role: payload.role }
}

export async function signRefreshToken(userId: number): Promise<string> {
  return new jose.SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(String(userId))
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(env.REFRESH_TOKEN_TTL)
    .sign(secret(env.JWT_REFRESH_SECRET))
}

export async function verifyRefreshToken(token: string): Promise<number> {
  const { payload } = await jose.jwtVerify(token, secret(env.JWT_REFRESH_SECRET))
  if (!payload.sub) {
    throw new Error('Token sin identidad')
  }
  return Number(payload.sub)
}
