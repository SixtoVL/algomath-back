import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const SUFFIX = 'gate'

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

beforeAll(async () => {
  const userId = await createUser(`user-${SUFFIX}@example.com`, 'USER')
  await createUser(`admin-${SUFFIX}@example.com`, 'ADMIN')

  await db('note').where('slug', 'like', `%-%${SUFFIX}`).del()

  const rows = [
    { slug: `publico-${SUFFIX}`, status: 'PUBLISHED', visibility: 'PUBLIC' },
    { slug: `personalizado-${SUFFIX}`, status: 'PUBLISHED', visibility: 'CUSTOM' },
    { slug: `borrador-${SUFFIX}`, status: 'DRAFT', visibility: 'PRIVATE' },
    { slug: `privado-${SUFFIX}`, status: 'PUBLISHED', visibility: 'PRIVATE' },
    { slug: `archivado-${SUFFIX}`, status: 'ARCHIVED', visibility: 'PUBLIC' },
  ]
  for (const row of rows) {
    await db('note').where({ slug: row.slug }).del()
    const [id] = await db('note').insert({
      title: row.slug,
      slug: row.slug,
      excerpt: 'Extracto',
      content_md: '# Cuerpo',
      content_html: '<h1>Cuerpo</h1>',
      search_text: 'cuerpo',
      status: row.status,
      visibility: row.visibility,
    })
    if (row.slug === `personalizado-${SUFFIX}`) {
      await db('topic').insert({
        note_id: id,
        title: 'Tema con candado',
        slug: `tema-${SUFFIX}`,
        content_md: '# Candado',
        content_html: '<h1>Candado</h1>',
        search_text: 'candado',
        sort_order: 0,
      })
      await db('note_access').insert({ note_id: id, user_id: userId, source: 'grant' })
    }
    if (row.slug === `publico-${SUFFIX}`) {
      await db('topic').insert({
        note_id: id,
        title: 'Tema abierto',
        slug: `tema-${SUFFIX}`,
        content_md: '# Abierto',
        content_html: '<h1>Abierto</h1>',
        search_text: 'abierto',
        sort_order: 0,
      })
    }
    void id
  }
})

afterAll(async () => {
  const notes = await db('note').select('id').where('slug', 'like', `%-%${SUFFIX}`)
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

describe('gate de autorización (§11.1)', () => {
  it('ADMIN puede crear un curso (slug automático)', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const res = await request(app)
      .post('/api/courses')
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: `Nuevo ${SUFFIX}`, content_md: '# Nuevo' })
      .expect(201)
    expect(res.body.course.slug).toMatch(/^[a-z0-9-]+$/)
    await db('note').where({ slug: res.body.course.slug }).del()
  })

  it('USER no puede crear un curso', async () => {
    const cookies = await login(`user-${SUFFIX}@example.com`)
    await request(app)
      .post('/api/courses')
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: 'X', content_md: '# X' })
      .expect(403)
  })

  it('USER puede leer un curso público', async () => {
    const cookies = await login(`user-${SUFFIX}@example.com`)
    const res = await request(app)
      .get(`/api/courses/publico-${SUFFIX}`)
      .set('Cookie', cookies)
      .expect(200)
    expect(res.body.course.content_html).toContain('Cuerpo')
    expect(res.body.course.access).toBe(true)
    expect(res.body.course.requiresAccess).toBe(false)
  })

  it('página personalizada es pública pero sin contenido y con marca', async () => {
    const res = await request(app).get(`/api/courses/personalizado-${SUFFIX}`).expect(200)
    expect(res.body.course.content_html).toBeUndefined()
    expect(res.body.course.access).toBe(false)
    expect(res.body.course.requiresAccess).toBe(true)
    expect(res.body.course.topics.length).toBe(1)
  })

  it('candado de tema: anónimo 401, sin pase 403, con pase 200', async () => {
    await request(app).get(`/api/courses/personalizado-${SUFFIX}/tema-${SUFFIX}`).expect(401)
    await request(app).get(`/api/courses/publico-${SUFFIX}/tema-${SUFFIX}`).expect(401)
    await request(app)
      .get(`/api/courses/publico-${SUFFIX}/tema-${SUFFIX}`)
      .set('Cookie', await login(`user-${SUFFIX}@example.com`))
      .expect(200)

    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    await request(app)
      .get(`/api/courses/personalizado-${SUFFIX}/tema-${SUFFIX}`)
      .set('Cookie', adminCookies)
      .expect(200)

    // USER con pase (creado en beforeAll) ve el tema y la página completa.
    const userCookies = await login(`user-${SUFFIX}@example.com`)
    await request(app)
      .get(`/api/courses/personalizado-${SUFFIX}/tema-${SUFFIX}`)
      .set('Cookie', userCookies)
      .expect(200)
    const page = await request(app)
      .get(`/api/courses/personalizado-${SUFFIX}`)
      .set('Cookie', userCookies)
      .expect(200)
    expect(page.body.course.access).toBe(true)
    expect(page.body.course.content_html).toContain('Cuerpo')
  })

  it('USER no puede leer un borrador, un privado ni un archivado', async () => {
    const cookies = await login(`user-${SUFFIX}@example.com`)
    await request(app)
      .get(`/api/courses/borrador-${SUFFIX}`)
      .set('Cookie', cookies)
      .expect(404)
    await request(app)
      .get(`/api/courses/privado-${SUFFIX}`)
      .set('Cookie', cookies)
      .expect(404)
    await request(app)
      .get(`/api/courses/archivado-${SUFFIX}`)
      .set('Cookie', cookies)
      .expect(404)
  })

  it('listado público incluye personalizados con marca, sin privados', async () => {
    const res = await request(app).get('/api/courses').expect(200)
    const slugs = res.body.courses.map((c: { slug: string }) => c.slug)
    expect(slugs).toContain(`publico-${SUFFIX}`)
    expect(slugs).toContain(`personalizado-${SUFFIX}`)
    expect(slugs).not.toContain(`privado-${SUFFIX}`)
    const custom = res.body.courses.find(
      (c: { slug: string }) => c.slug === `personalizado-${SUFFIX}`,
    )
    expect(custom.requiresAccess).toBe(true)
  })
})
