import type { Knex } from 'knex'
import { env } from './src/config/env.js'

const config: { [key: string]: Knex.Config } = {
  development: {
    client: 'mysql2',
    connection: {
      host: env.DB_HOST,
      port: env.DB_PORT,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      database: env.DB_NAME,
    },
    pool: { min: 2, max: 10 },
    migrations: {
      directory: './src/migrations',
      extension: 'ts',
    },
    seeds: {
      directory: './src/seeds',
      extension: 'ts',
    },
  },

  production: {
    client: 'mysql2',
    connection: {
      host: env.DB_HOST,
      port: env.DB_PORT,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      database: env.DB_NAME,
    },
    pool: { min: 2, max: 10 },
    migrations: {
      directory: './dist/migrations',
      extension: 'js',
    },
  },

  test: {
    client: 'mysql2',
    connection: {
      host: env.DB_HOST,
      port: env.DB_PORT,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      database: env.DB_NAME_TEST ?? `${env.DB_NAME}_test`,
    },
    pool: { min: 1, max: 5 },
    migrations: {
      directory: './src/migrations',
      extension: 'ts',
    },
  },
}

export default config
