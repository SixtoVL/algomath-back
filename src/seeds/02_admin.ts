import bcrypt from 'bcryptjs'
import type { Knex } from 'knex'

export async function seed(knex: Knex): Promise<void> {
  const email = process.env.ADMIN_EMAIL
  const password = process.env.ADMIN_PASSWORD

  if (!email || !password) {
    throw new Error('Seed de admin: define ADMIN_EMAIL y ADMIN_PASSWORD en tu .env local')
  }

  const existing = await knex('user').where({ email }).first()
  if (existing) {
    return
  }

  const adminRole = await knex('role').where({ name: 'ADMIN' }).first()
  if (!adminRole) {
    throw new Error('Seed de admin: ejecuta primero el seed de roles')
  }

  const passwordHash = await bcrypt.hash(password, 12)
  await knex('user').insert({
    email,
    password_hash: passwordHash,
    name: 'Angel Sixto',
    role_id: adminRole.id,
    status: 'ACTIVE',
  })
}
