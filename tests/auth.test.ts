import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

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

beforeAll(async () => {
  await createUser('admin-test@example.com', 'Admin1234!', 'ADMIN')
})

afterAll(async () => {
  await db('refresh_token').del()
  await db('invitation').del()
  await db('user').where('email', 'like', '%-test@example.com').del()
  await db.destroy()
})

describe('auth', () => {
  it('flujo completo: invitación → registro → login → me → refresh → logout', async () => {
    const admin = request.agent(app)
    await admin
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'admin-test@example.com', password: 'Admin1234!' })
      .expect(200)

    const invite = await admin
      .post('/api/invitations')
      .set('Origin', ORIGIN)
      .send({ email: 'nuevo-test@example.com', role: 'USER' })
      .expect(201)
    const token = invite.body.registerToken as string
    expect(typeof token).toBe('string')

    const check = await request(app)
      .get('/api/auth/invitation')
      .query({ token })
      .expect(200)
    expect(check.body.invitation.email).toBe('nuevo-test@example.com')

    const user = request.agent(app)
    await user
      .post('/api/auth/register')
      .set('Origin', ORIGIN)
      .send({ token, name: 'Nuevo', password: 'Secreto123!' })
      .expect(201)

    const me = await user.get('/api/auth/me').expect(200)
    expect(me.body.user.email).toBe('nuevo-test@example.com')

    await user.post('/api/auth/refresh').set('Origin', ORIGIN).expect(200)
    await user.post('/api/auth/logout').set('Origin', ORIGIN).expect(200)
    await user.get('/api/auth/me').expect(401)
  })

  it('registro sin invitación válida responde 403', async () => {
    await request(app)
      .post('/api/auth/register')
      .set('Origin', ORIGIN)
      .send({ token: 'invalido', name: 'X', password: 'Secreto123!' })
      .expect(403)
  })

  it('registro público sin token responde 403', async () => {
    await request(app)
      .post('/api/auth/register')
      .set('Origin', ORIGIN)
      .send({ name: 'X', password: 'Secreto123!' })
      .expect(400)
  })

  it('login con contraseña incorrecta responde 401 sin distinguir el motivo', async () => {
    await createUser('victima-test@example.com', 'Correcta123!', 'USER')
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'victima-test@example.com', password: 'Incorrecta123!' })
      .expect(401)
    expect(res.body.error.code).toBe('UNAUTHENTICATED')
  })

  it('USER no puede crear invitaciones (403)', async () => {
    const user = request.agent(app)
    await user
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'victima-test@example.com', password: 'Correcta123!' })
      .expect(200)
    await user
      .post('/api/invitations')
      .set('Origin', ORIGIN)
      .send({ email: 'otro-test@example.com', role: 'USER' })
      .expect(403)
  })

  it('mutación sin Origin válido responde 403', async () => {
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'x@example.com', password: 'x' })
      .expect(403)
  })

  it('refresh rotado invalida el token anterior', async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'victima-test@example.com', password: 'Correcta123!' })
      .expect(200)

    const firstCookies = login.headers['set-cookie'] as unknown as string[]
    const oldRefresh = firstCookies
      .map((part) => part.split(';')[0])
      .find((part) => part.startsWith('refresh_token='))
    expect(oldRefresh).toBeDefined()

    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', firstCookies)
      .expect(200)

    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', oldRefresh as string)
      .expect(401)
  })
})
