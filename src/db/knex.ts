import knex from 'knex'
import type { Knex } from 'knex'
import { env } from '../config/env.js'

export const db: Knex = knex({
  client: 'mysql2',
  connection: {
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
  },
  pool: { min: 2, max: 10 },
})

export async function checkDatabase(): Promise<{ up: boolean; latencyMs: number }> {
  const startedAt = Date.now()
  try {
    await db.raw('SELECT 1')
    return { up: true, latencyMs: Date.now() - startedAt }
  } catch {
    return { up: false, latencyMs: Date.now() - startedAt }
  }
}
