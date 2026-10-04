import { afterEach, describe, expect, it, vi } from 'vitest'

const validEnv: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '4000',
  DB_HOST: '127.0.0.1',
  DB_PORT: '3306',
  DB_NAME: 'algomath_test',
  DB_NAME_TEST: 'algomath_test_e2e',
  DB_USER: 'root',
  DB_PASSWORD: 'secret',
  JWT_ACCESS_SECRET: '1234567890abcdef',
  JWT_REFRESH_SECRET: 'abcdef1234567890',
  ACCESS_TOKEN_TTL: '15m',
  REFRESH_TOKEN_TTL: '30d',
  CORS_ORIGIN: 'http://localhost:5173',
  COOKIE_SECURE: 'false',
  UPLOAD_DIR: 'uploads',
  MAX_UPLOAD_MB: '10',
}

async function loadEnvWith(overrides: Record<string, string | undefined>) {
  vi.resetModules()
  process.env = { ...validEnv, ...overrides }
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) {
      delete process.env[key]
    }
  }
  return import('./env.js')
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('config/env', () => {
  it('acepta un entorno válido y aplica defaults', async () => {
    const { env } = await loadEnvWith({})
    expect(env.DB_NAME).toBe('algomath_test')
    expect(env.PORT).toBe(4000)
    expect(env.COOKIE_SECURE).toBe(false)
  })

  it('rechaza secretos JWT ausentes o cortos', async () => {
    await expect(loadEnvWith({ JWT_ACCESS_SECRET: undefined })).rejects.toThrow(
      /JWT_ACCESS_SECRET/,
    )
    await expect(loadEnvWith({ JWT_ACCESS_SECRET: 'corto' })).rejects.toThrow(
      /JWT_ACCESS_SECRET/,
    )
  })

  it('rechaza DB_HOST ausente', async () => {
    await expect(loadEnvWith({ DB_HOST: undefined })).rejects.toThrow(/DB_HOST/)
  })
})
