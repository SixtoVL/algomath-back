import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const SUFFIX = 'gate'

async function createUser(email: string, roleName: 'ADMIN' | 'USER'): Promise<void> {
  const existing = await db('user').where({ email }).first()
  if (existing) return
  const role = await db('role').where({ name: roleName }).first()
  await db('user').insert({
    email,
    password_hash: await hashPassword('Secreto123!'),
    name: email.split('@')[0],
    role_id: role.id,
    status: 'ACTIVE',
  })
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
  await createUser(`admin-${SUFFIX}@example.com`, 'ADMIN')
  await createUser(`user-${SUFFIX}@example.com`, 'USER')

  await db('subject')
    .where({ slug: `fisica-${SUFFIX}` })
    .del()
  const [subjectId] = await db('subject').insert({
    name: 'Física gate',
    slug: `fisica-${SUFFIX}`,
    status: 'ACTIVE',
    sort_order: 0,
  })
  const [topicId] = await db('topic').insert({
    subject_id: subjectId,
    parent_id: null,
    name: 'Cinemática',
    slug: `cinematica-${SUFFIX}`,
  })

  const rows = [
    { slug: `publico-${SUFFIX}`, status: 'PUBLISHED', visibility: 'PUBLIC' },
    { slug: `protegido-${SUFFIX}`, status: 'PUBLISHED', visibility: 'PROTECTED' },
    { slug: `borrador-${SUFFIX}`, status: 'DRAFT', visibility: 'PRIVATE' },
    { slug: `privado-${SUFFIX}`, status: 'PUBLISHED', visibility: 'PRIVATE' },
    { slug: `archivado-${SUFFIX}`, status: 'ARCHIVED', visibility: 'PUBLIC' },
  ]
  for (const row of rows) {
    await db('note').where({ slug: row.slug }).del()
    await db('note').insert({
      subject_id: subjectId,
      topic_id: topicId,
      title: row.slug,
      slug: row.slug,
      excerpt: 'Extracto',
      content_md: '# Cuerpo',
      content_html: '<h1>Cuerpo</h1>',
      search_text: 'cuerpo',
      status: row.status,
      visibility: row.visibility,
    })
  }
})

afterAll(async () => {
  await db('note_tag').del()
  await db('note_revision').del()
  await db('note').where('slug', 'like', `%-%${SUFFIX}`).del()
  await db('topic').where('slug', 'like', `%-%${SUFFIX}`).del()
  await db('subject').where('slug', 'like', `%-%${SUFFIX}`).del()
  await db('refresh_token').del()
  await db('user').where('email', 'like', `%-%${SUFFIX}@example.com`).del()
  await db.destroy()
})

describe('gate de autorización (§11.1)', () => {
  it('ADMIN puede crear un curso', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const subject = await db('subject')
      .where({ slug: `fisica-${SUFFIX}` })
      .first()
    const res = await request(app)
      .post('/api/courses')
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({
        subject_id: subject.id,
        title: `Nuevo ${SUFFIX}`,
        slug: `nuevo-${SUFFIX}`,
        content_md: '# Nuevo',
      })
      .expect(201)
    expect(res.body.course.slug).toBe(`nuevo-${SUFFIX}`)
    await db('note')
      .where({ slug: `nuevo-${SUFFIX}` })
      .del()
  })

  it('USER no puede crear un curso', async () => {
    const cookies = await login(`user-${SUFFIX}@example.com`)
    const subject = await db('subject')
      .where({ slug: `fisica-${SUFFIX}` })
      .first()
    await request(app)
      .post('/api/courses')
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({
        subject_id: subject.id,
        title: 'X',
        slug: `x-${SUFFIX}`,
        content_md: '# X',
      })
      .expect(403)
  })

  it('USER puede leer un curso público', async () => {
    const cookies = await login(`user-${SUFFIX}@example.com`)
    const res = await request(app)
      .get(`/api/courses/publico-${SUFFIX}`)
      .set('Cookie', cookies)
      .expect(200)
    expect(res.body.course.content_html).toContain('Cuerpo')
  })

  it('USER no puede leer un curso protegido (solo teaser)', async () => {
    const cookies = await login(`user-${SUFFIX}@example.com`)
    const res = await request(app)
      .get(`/api/courses/protegido-${SUFFIX}`)
      .set('Cookie', cookies)
      .expect(200)
    expect(res.body.course.teaser).toBe(true)
    expect(res.body.course.content_html).toBeUndefined()
  })

  it('USER no puede leer un borrador', async () => {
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
})
