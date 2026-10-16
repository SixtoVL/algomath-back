import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const SUFFIX = 'grants'

async function createUser(email: string, roleName: 'ADMIN' | 'USER'): Promise<number> {
  const existing = await db('user').where({ email }).first()
  if (existing) return existing.id as number
  const role = await db('role').where({ name: roleName }).first()
  const [id] = await db('user').insert({
    email,
    password_hash: await hashPassword('Secreto123!'),
    name: email.split('@')[0],
    role_id: role.id,
    status: 'ACTIVE',
  })
  return id as number
}

async function login(email: string): Promise<string[]> {
  const res = await request(app)
    .post('/api/auth/login')
    .set('Origin', ORIGIN)
    .send({ email, password: 'Secreto123!' })
    .expect(200)
  return res.headers['set-cookie'] as unknown as string[]
}

let courseSlug = ''

beforeAll(async () => {
  await createUser(`admin-${SUFFIX}@example.com`, 'ADMIN')
  await createUser(`user-${SUFFIX}@example.com`, 'USER')
  await db('note').where('slug', 'like', `%${SUFFIX}%`).del()
  const adminCookies = await login(`admin-${SUFFIX}@example.com`)
  const res = await request(app)
    .post('/api/courses')
    .set('Origin', ORIGIN)
    .set('Cookie', adminCookies)
    .send({ title: `Con pases ${SUFFIX}`, content_md: '# Hola' })
    .expect(201)
  courseSlug = res.body.course.slug as string
})

afterAll(async () => {
  const notes = await db('note').select('id').where('slug', 'like', `%${SUFFIX}%`)
  const ids = notes.map((row: { id: number }) => row.id)
  if (ids.length > 0) {
    await db('note_access').whereIn('note_id', ids).del()
    await db('topic').whereIn('note_id', ids).del()
    await db('note_revision').whereIn('note_id', ids).del()
    await db('note_tag').whereIn('note_id', ids).del()
    await db('note').whereIn('id', ids).del()
  }
  await db('refresh_token').del()
  await db('user').where('email', 'like', `%-%${SUFFIX}@example.com`).del()
  await db.destroy()
})

describe('pases de acceso (CUSTOM)', () => {
  it('ADMIN otorga y lista; duplicado 409; revoca con 204', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const user = await db('user').where({ email: `user-${SUFFIX}@example.com` }).first()
    await request(app)
      .post(`/api/courses/${courseSlug}/grants`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ user_id: user.id })
      .expect(201)
    const listed = await request(app)
      .get(`/api/courses/${courseSlug}/grants`)
      .set('Cookie', cookies)
      .expect(200)
    expect(listed.body.grants.some((g: { user_id: number }) => g.user_id === user.id)).toBe(true)
    await request(app)
      .post(`/api/courses/${courseSlug}/grants`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ user_id: user.id })
      .expect(409)
    await request(app)
      .delete(`/api/courses/${courseSlug}/grants/${user.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(204)
    await request(app)
      .delete(`/api/courses/${courseSlug}/grants/${user.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(404)
  })

  it('inválido 400, usuario inexistente 404, curso inexistente 404', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    await request(app)
      .post(`/api/courses/${courseSlug}/grants`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ user_id: -3 })
      .expect(400)
    await request(app)
      .post(`/api/courses/${courseSlug}/grants`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ user_id: 999999999 })
      .expect(404)
    await request(app)
      .post(`/api/courses/no-existe-${SUFFIX}/grants`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ user_id: 1 })
      .expect(404)
  })

  it('USER 403 y anónimo 401', async () => {
    const userCookies = await login(`user-${SUFFIX}@example.com`)
    const user = await db('user').where({ email: `user-${SUFFIX}@example.com` }).first()
    await request(app)
      .get(`/api/courses/${courseSlug}/grants`)
      .set('Cookie', userCookies)
      .expect(403)
    await request(app)
      .post(`/api/courses/${courseSlug}/grants`)
      .set('Origin', ORIGIN)
      .set('Cookie', userCookies)
      .send({ user_id: user.id })
      .expect(403)
    await request(app).get(`/api/courses/${courseSlug}/grants`).expect(401)
  })
})
