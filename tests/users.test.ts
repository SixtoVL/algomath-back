import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const ADMIN_EMAIL = 'u-admin-test@example.com'
const TARGET_EMAIL = 'u-target-test@example.com'
const PROMOTED_EMAIL = 'u-promoted-test@example.com'
const extraEmails: string[] = []

async function createUser(
  email: string,
  password: string,
  roleName: 'ADMIN' | 'USER',
): Promise<number> {
  const existing = await db('user').where({ email }).first()
  if (existing) {
    return existing.id as number
  }
  const role = await db('role').where({ name: roleName }).first()
  const [id] = await db('user').insert({
    email,
    password_hash: await hashPassword(password),
    name: email.split('@')[0],
    role_id: role.id,
    status: 'ACTIVE',
  })
  return id as number
}

let adminId = 0
let targetId = 0
let promotedId = 0

beforeAll(async () => {
  adminId = await createUser(ADMIN_EMAIL, 'Admin1234!', 'ADMIN')
  targetId = await createUser(TARGET_EMAIL, 'Target1234!', 'USER')
  promotedId = await createUser(PROMOTED_EMAIL, 'Promo1234!', 'USER')
})

afterAll(async () => {
  await db('refresh_token').del()
  await db('user')
    .whereIn('email', [ADMIN_EMAIL, TARGET_EMAIL, PROMOTED_EMAIL, ...extraEmails])
    .del()
  await db.destroy()
})

async function adminAgent() {
  const agent = request.agent(app)
  await agent
    .post('/api/auth/login')
    .set('Origin', ORIGIN)
    .send({ email: ADMIN_EMAIL, password: 'Admin1234!' })
    .expect(200)
  return agent
}

describe('users admin', () => {
  it('admin cambia el rol de otro usuario', async () => {
    const admin = await adminAgent()
    await admin
      .patch(`/api/users/${promotedId}`)
      .set('Origin', ORIGIN)
      .send({ role: 'ADMIN' })
      .expect(200)

    const list = await admin.get('/api/users').set('Origin', ORIGIN).expect(200)
    const promoted = (list.body.users as { id: number; role: string }[]).find(
      (user) => user.id === promotedId,
    )
    expect(promoted?.role).toBe('ADMIN')
  })

  it('admin no puede cambiar su propio rol', async () => {
    const admin = await adminAgent()
    const res = await admin
      .patch(`/api/users/${adminId}`)
      .set('Origin', ORIGIN)
      .send({ role: 'USER' })
      .expect(400)
    expect(res.body.error.code).toBe('VALIDATION_ERROR')

    const list = await admin.get('/api/users').set('Origin', ORIGIN).expect(200)
    const self = (list.body.users as { id: number; role: string }[]).find(
      (user) => user.id === adminId,
    )
    expect(self?.role).toBe('ADMIN')
  })

  it('USER no puede cambiar roles (403)', async () => {
    const user = request.agent(app)
    await user
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: TARGET_EMAIL, password: 'Target1234!' })
      .expect(200)
    await user
      .patch(`/api/users/${promotedId}`)
      .set('Origin', ORIGIN)
      .send({ role: 'USER' })
      .expect(403)
  })

  it('PATCH de usuario inexistente responde 404', async () => {
    const admin = await adminAgent()
    await admin
      .patch('/api/users/999999')
      .set('Origin', ORIGIN)
      .send({ role: 'USER' })
      .expect(404)
  })

  it('PATCH con rol inválido responde 400', async () => {
    const admin = await adminAgent()
    await admin
      .patch(`/api/users/${targetId}`)
      .set('Origin', ORIGIN)
      .send({ role: 'SUPERADMIN' })
      .expect(400)
  })
})

describe('cuadernos opcionales por usuario (KB-21)', () => {
  it('crear sin notebooks_enabled queda activado por defecto', async () => {
    const admin = await adminAgent()
    const email = `u-nb-on-${Date.now().toString(36)}@example.com`
    extraEmails.push(email)
    const created = await admin
      .post('/api/users')
      .set('Origin', ORIGIN)
      .send({ email, name: 'Nb On', role: 'USER' })
      .expect(201)
    expect(created.body.user.notebooks_enabled).toBe(true)
  })

  it('crear con notebooks_enabled false lo refleja, /me lo devuelve y el admin lo alterna', async () => {
    const admin = await adminAgent()
    const email = `u-nb-off-${Date.now().toString(36)}@example.com`
    extraEmails.push(email)
    const created = await admin
      .post('/api/users')
      .set('Origin', ORIGIN)
      .send({ email, name: 'Nb Off', role: 'USER', notebooks_enabled: false })
      .expect(201)
    expect(created.body.user.notebooks_enabled).toBe(false)

    const agent = request.agent(app)
    await agent
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email, password: created.body.tempPassword })
      .expect(200)
    const me = await agent.get('/api/auth/me').expect(200)
    expect(me.body.user.notebooks_enabled).toBe(false)

    await admin
      .patch(`/api/users/${created.body.user.id}`)
      .set('Origin', ORIGIN)
      .send({ notebooks_enabled: true })
      .expect(200)
    const meAfter = await agent.get('/api/auth/me').expect(200)
    expect(meAfter.body.user.notebooks_enabled).toBe(true)

    const list = await admin.get('/api/users').set('Origin', ORIGIN).expect(200)
    const found = (list.body.users as { id: number; notebooks_enabled: boolean }[]).find(
      (user) => user.id === created.body.user.id,
    )
    expect(found?.notebooks_enabled).toBe(true)
  })
})
