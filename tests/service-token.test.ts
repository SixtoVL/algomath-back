import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'
import { hashToken } from '../src/shared/tokens.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const ADMIN_EMAIL = `svc-admin-${Date.now().toString(36)}@example.com`
const USER_EMAIL = `svc-user-${Date.now().toString(36)}@example.com`

let adminId = 0
let adminCookies: string[] = []
let userCookies: string[] = []

async function createUser(email: string, password: string, roleName: 'ADMIN' | 'USER'): Promise<number> {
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

async function login(email: string, password: string): Promise<string[]> {
  const res = await request(app)
    .post('/api/auth/login')
    .set('Origin', ORIGIN)
    .send({ email, password })
    .expect(200)
  return res.headers['set-cookie'] as unknown as string[]
}

beforeAll(async () => {
  adminId = await createUser(ADMIN_EMAIL, 'Admin1234!', 'ADMIN')
  await createUser(USER_EMAIL, 'User1234!', 'USER')
  adminCookies = await login(ADMIN_EMAIL, 'Admin1234!')
  userCookies = await login(USER_EMAIL, 'User1234!')
})

afterAll(async () => {
  const notes = await db('note').select('id').where({ created_by: adminId })
  const ids = notes.map((row: { id: number }) => row.id)
  if (ids.length > 0) {
    await db('topic').whereIn('note_id', ids).del()
    await db('note_revision').whereIn('note_id', ids).del()
    await db('note_tag').whereIn('note_id', ids).del()
    await db('note').whereIn('id', ids).del()
  }
  await db('refresh_token').del()
  await db('user').whereIn('email', [ADMIN_EMAIL, USER_EMAIL]).del()
  await db.destroy()
})

async function generateToken(cookies: string[]): Promise<string> {
  const res = await request(app)
    .post('/api/admin/service-token')
    .set('Origin', ORIGIN)
    .set('Cookie', cookies)
    .expect(201)
  return res.body.token as string
}

describe('service token (KB-22)', () => {
  it('POST genera un token y guarda solo el hash', async () => {
    const token = await generateToken(adminCookies)
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    const row = await db('user').where({ id: adminId }).first()
    expect(row.service_token_hash).toBe(hashToken(token))
    expect(row.service_token_hash).not.toBe(token)
    expect(row.service_token_created_at).toBeTruthy()
  })

  it('GET reporta estado sin exponer el token', async () => {
    const res = await request(app)
      .get('/api/admin/service-token')
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookies)
      .expect(200)
    expect(res.body.active).toBe(true)
    expect(res.body.created_at).toBeTruthy()
    expect(JSON.stringify(res.body)).not.toMatch(/^[0-9a-f]{64}$/)
  })

  it('mutación sin Origin pero con x-api-token válida pasa (exento de CSRF)', async () => {
    const token = await generateToken(adminCookies)
    const res = await request(app)
      .post('/api/courses')
      .set('x-api-token', token)
      .send({ title: `Curso svc ${Date.now()}`, content_md: '# Hola' })
      .expect(201)
    const slug = res.body.course.slug as string
    await request(app)
      .delete(`/api/courses/${slug}`)
      .set('x-api-token', token)
      .expect(204)
  })

  it('x-api-token inválida responde 401', async () => {
    await request(app)
      .post('/api/courses')
      .set('x-api-token', 'f'.repeat(64))
      .send({ title: 'Nope', content_md: '# x' })
      .expect(401)
  })

  it('sin token y sin Origin sigue respondiendo 403 (regresión CSRF)', async () => {
    await request(app)
      .post('/api/courses')
      .set('Cookie', adminCookies)
      .send({ title: 'Nope', content_md: '# x' })
      .expect(403)
  })

  it('la sesión por cookie sigue funcionando con Origin (regresión)', async () => {
    await request(app)
      .post('/api/courses')
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookies)
      .send({ title: `Cookie svc ${Date.now()}`, content_md: '# Hola' })
      .expect(201)
  })

  it('USER no puede generar token (403)', async () => {
    await request(app)
      .post('/api/admin/service-token')
      .set('Origin', ORIGIN)
      .set('Cookie', userCookies)
      .expect(403)
  })

  it('token de usuario desactivado deja de autenticar', async () => {
    const token = await generateToken(adminCookies)
    await db('user').where({ id: adminId }).update({ status: 'DISABLED' })
    await request(app)
      .get('/api/admin/courses')
      .set('x-api-token', token)
      .expect(401)
    await db('user').where({ id: adminId }).update({ status: 'ACTIVE' })
  })

  it('DELETE revoca el token y el siguiente uso da 401', async () => {
    const token = await generateToken(adminCookies)
    await request(app)
      .get('/api/admin/courses')
      .set('x-api-token', token)
      .expect(200)
    await request(app)
      .delete('/api/admin/service-token')
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookies)
      .expect(204)
    await request(app)
      .get('/api/admin/courses')
      .set('x-api-token', token)
      .expect(401)
    const row = await db('user').where({ id: adminId }).first()
    expect(row.service_token_hash).toBeNull()
  })

  it('DELETE sin token activo responde 404', async () => {
    await request(app)
      .delete('/api/admin/service-token')
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookies)
      .expect(404)
  })
})
