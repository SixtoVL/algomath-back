export async function setup(): Promise<void> {
  process.env.NODE_ENV = 'test'

  const { buildTestKnex, testDatabaseName } = await import('../src/db/knex.js')
  const mysql = await import('mysql2/promise')

  const dbName = testDatabaseName()
  const admin = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  })
  await admin.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\``)
  await admin.end()

  const db = buildTestKnex()
  await db.migrate.latest()
  await db('role')
    .insert([{ name: 'ADMIN' }, { name: 'USER' }])
    .onConflict('name')
    .ignore()
  await db.destroy()
}

export async function teardown(): Promise<void> {
  const { db } = await import('../src/db/knex.js')
  await db.destroy()
}
