import knex from 'knex'
import type { Knex } from 'knex'
import { env } from '../config/env.js'

export function testDatabaseName(): string {
  return env.DB_NAME_TEST ?? `${env.DB_NAME}_test`
}

function buildKnex(database: string): Knex {
  return knex({
    client: 'mysql2',
    connection: {
      host: env.DB_HOST,
      port: env.DB_PORT,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      database,
    },
    pool: { min: 1, max: 5 },
    migrations: {
      directory: env.NODE_ENV === 'production' ? './dist/migrations' : './src/migrations',
      extension: env.NODE_ENV === 'production' ? 'js' : 'ts',
    },
  })
}

export const db: Knex =
  env.NODE_ENV === 'test' ? buildKnex(testDatabaseName()) : buildKnex(env.DB_NAME)

export function buildTestKnex(): Knex {
  return buildKnex(testDatabaseName())
}

export async function checkDatabase(): Promise<{ up: boolean; latencyMs: number }> {
  const startedAt = Date.now()
  try {
    await db.raw('SELECT 1')
    return { up: true, latencyMs: Date.now() - startedAt }
  } catch {
    return { up: false, latencyMs: Date.now() - startedAt }
  }
}
