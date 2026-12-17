import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()
const SUFFIX = `prg${Date.now().toString(36)}`

const OWN_USER_EMAILS = [
  `admin-${SUFFIX}@example.com`,
  `alice-${SUFFIX}@example.com`,
  `bob-${SUFFIX}@example.com`,
]

async function createUser(email: string, roleName: 'ADMIN' | 'USER'): Promise<string[]> {
  const existing = await db('user').where({ email }).first()
  if (!existing) {
    const role = await db('role').where({ name: roleName }).first()
    await db('user').insert({
      email,
      password_hash: await hashPassword('Pass1234!'),
      name: roleName.toLowerCase(),
      role_id: role.id,
      status: 'ACTIVE',
    })
  }
  const res = await request(app)
    .post('/api/auth/login')
    .set('Origin', ORIGIN)
    .send({ email, password: 'Pass1234!' })
    .expect(200)
  return res.headers['set-cookie'] as unknown as string[]
}

function markSection(sectionId: number, completed: boolean, cookies: string[]) {
  return request(app)
    .put(`/api/progress/sections/${sectionId}`)
    .set('Origin', ORIGIN)
    .set('Cookie', cookies)
    .send({ completed })
}

function markTopic(topicId: number, completed: boolean, cookies: string[]) {
  return request(app)
    .put(`/api/progress/topics/${topicId}`)
    .set('Origin', ORIGIN)
    .set('Cookie', cookies)
    .send({ completed })
}

function getCourseProgress(cookies: string[]) {
  return request(app).get(`/api/progress/courses/${courseSlug}`).set('Cookie', cookies)
}

let adminCookies: string[]
let aliceCookies: string[]
let bobCookies: string[]
let courseSlug: string
let sectionedTopicId: number
let legacyTopicId: number
let sectionIds: number[]

beforeAll(async () => {
  adminCookies = await createUser(`admin-${SUFFIX}@example.com`, 'ADMIN')
  aliceCookies = await createUser(`alice-${SUFFIX}@example.com`, 'USER')
  bobCookies = await createUser(`bob-${SUFFIX}@example.com`, 'USER')

  const created = await request(app)
    .post('/api/courses')
    .set('Origin', ORIGIN)
    .set('Cookie', adminCookies)
    .send({ title: `Progreso ${SUFFIX}`, content_md: '# Intro' })
    .expect(201)
  courseSlug = created.body.course.slug as string

  const note = await db('note').where({ slug: courseSlug }).first()
  const [sectionedRow] = await db('topic').insert({
    note_id: note.id,
    title: 'Tema con secciones',
    slug: 'tema-secciones',
    content_md: '',
    content_html: '',
    search_text: '',
    sort_order: 0,
  })
  sectionedTopicId = Number(sectionedRow)
  const [legacyRow] = await db('topic').insert({
    note_id: note.id,
    title: 'Tema legacy',
    slug: 'tema-legacy',
    content_md: '# Legacy',
    content_html: '<p>Legacy</p>',
    search_text: 'legacy',
    sort_order: 1,
  })
  legacyTopicId = Number(legacyRow)

  const first = await request(app)
    .post(`/api/courses/${courseSlug}/tema-secciones/sections`)
    .set('Origin', ORIGIN)
    .set('Cookie', adminCookies)
    .send({ kind: 'TEXT', markdown: '## Uno' })
    .expect(201)
  const second = await request(app)
    .post(`/api/courses/${courseSlug}/tema-secciones/sections`)
    .set('Origin', ORIGIN)
    .set('Cookie', adminCookies)
    .send({ kind: 'TEXT', markdown: '## Dos' })
    .expect(201)
  sectionIds = [first.body.section.id as number, second.body.section.id as number]

  await request(app)
    .post(`/api/courses/${courseSlug}/publish`)
    .set('Origin', ORIGIN)
    .set('Cookie', adminCookies)
    .expect(200)
})

afterAll(async () => {
  await db('note').where('slug', 'like', `%${SUFFIX}%`).del()
  await db('user').whereIn('email', OWN_USER_EMAILS).del()
  await db.destroy()
})

describe('PUT /api/progress/sections/:sectionId', () => {
  it('marca, es idempotente, completa el tema y desmarca con percent correcto', async () => {
    const initial = await getCourseProgress(aliceCookies).expect(200)
    expect(initial.body.totalUnits).toBe(3)
    expect(initial.body.percent).toBe(0)

    await markSection(sectionIds[0], true, aliceCookies).expect(204)
    const afterOne = await getCourseProgress(aliceCookies).expect(200)
    expect(afterOne.body.percent).toBe(33)
    const topicOne = afterOne.body.topics.find(
      (entry: { topicId: number }) => entry.topicId === sectionedTopicId,
    )
    expect(topicOne.completedSectionIds).toEqual([sectionIds[0]])
    expect(topicOne.completed).toBe(false)

    await markSection(sectionIds[0], true, aliceCookies).expect(204)
    const afterRepeat = await getCourseProgress(aliceCookies).expect(200)
    expect(afterRepeat.body.percent).toBe(33)

    await markSection(sectionIds[1], true, aliceCookies).expect(204)
    const afterBoth = await getCourseProgress(aliceCookies).expect(200)
    expect(afterBoth.body.percent).toBe(67)
    const topicBoth = afterBoth.body.topics.find(
      (entry: { topicId: number }) => entry.topicId === sectionedTopicId,
    )
    expect(topicBoth.completed).toBe(true)
    expect(topicBoth.percent).toBe(100)

    await markSection(sectionIds[0], false, aliceCookies).expect(204)
    const afterUnmark = await getCourseProgress(aliceCookies).expect(200)
    expect(afterUnmark.body.percent).toBe(33)
  })

  it('aislamiento por usuario: bob no ve el progreso de alice', async () => {
    const res = await getCourseProgress(bobCookies).expect(200)
    expect(res.body.percent).toBe(0)
    expect(res.body.completedUnits).toBe(0)
    const topic = res.body.topics.find(
      (entry: { topicId: number }) => entry.topicId === sectionedTopicId,
    )
    expect(topic.completedSectionIds).toEqual([])
  })

  it('sección inexistente 404, cuerpo inválido 400 y sin sesión 401', async () => {
    await markSection(999999, true, aliceCookies).expect(404)
    await markSection(sectionIds[0], 'yes', aliceCookies).expect(400)
    await request(app)
      .put(`/api/progress/sections/${sectionIds[0]}`)
      .set('Origin', ORIGIN)
      .send({ completed: true })
      .expect(401)
    await request(app).get(`/api/progress/courses/${courseSlug}`).expect(401)
  })
})

describe('PUT /api/progress/topics/:topicId (temas legacy)', () => {
  it('marcar el tema legacy suma su unidad y desmarcar la resta', async () => {
    await markTopic(legacyTopicId, true, aliceCookies).expect(204)
    const marked = await getCourseProgress(aliceCookies).expect(200)
    expect(marked.body.percent).toBe(67)
    const legacy = marked.body.topics.find(
      (entry: { topicId: number }) => entry.topicId === legacyTopicId,
    )
    expect(legacy.totalSections).toBe(0)
    expect(legacy.completed).toBe(true)
    expect(legacy.percent).toBe(100)

    await markTopic(legacyTopicId, true, aliceCookies).expect(204)
    const repeat = await getCourseProgress(aliceCookies).expect(200)
    expect(repeat.body.percent).toBe(67)

    await markTopic(legacyTopicId, false, aliceCookies).expect(204)
    const unmarked = await getCourseProgress(aliceCookies).expect(200)
    expect(unmarked.body.percent).toBe(33)
  })

  it('tema inexistente 404 y sin sesión 401', async () => {
    await markTopic(999999, true, aliceCookies).expect(404)
    await request(app)
      .put(`/api/progress/topics/${legacyTopicId}`)
      .set('Origin', ORIGIN)
      .send({ completed: true })
      .expect(401)
  })
})

describe('GET /api/progress/summary', () => {
  it('lista solo cursos con progreso del usuario al 100%', async () => {
    await markSection(sectionIds[0], true, aliceCookies).expect(204)
    await markTopic(legacyTopicId, true, aliceCookies).expect(204)
    const full = await getCourseProgress(aliceCookies).expect(200)
    expect(full.body.percent).toBe(100)

    const res = await request(app)
      .get('/api/progress/summary')
      .set('Cookie', aliceCookies)
      .expect(200)
    expect(res.body.courses).toContainEqual({ slug: courseSlug, percent: 100 })

    const bob = await request(app).get('/api/progress/summary').set('Cookie', bobCookies).expect(200)
    expect(bob.body.courses).toEqual([])
  })

  it('sin sesión responde 401', async () => {
    await request(app).get('/api/progress/summary').expect(401)
  })
})

describe('GET/PUT /api/progress/sections/:sectionId/answers (examen)', () => {
  let examSectionId: number

  beforeAll(async () => {
    const note = await db('note').where({ slug: courseSlug }).first()
    await db('topic').insert({
      note_id: note.id,
      title: 'Tema examen',
      slug: 'tema-examen',
      content_md: '',
      content_html: '',
      search_text: '',
      sort_order: 2,
    })
    const created = await request(app)
      .post(`/api/courses/${courseSlug}/tema-examen/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookies)
      .send({
        kind: 'EXAM',
        questions: [
          { q: 'P1?', options: ['a', 'b'], answer: 0 },
          { q: 'P2?', options: ['a', 'b', 'c'], answer: 2 },
        ],
      })
      .expect(201)
    examSectionId = created.body.section.id as number
  })

  function putAnswers(body: unknown, cookies: string[]) {
    return request(app)
      .put(`/api/progress/sections/${examSectionId}/answers`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send(body)
  }

  function getAnswers(cookies: string[]) {
    return request(app)
      .get(`/api/progress/sections/${examSectionId}/answers`)
      .set('Cookie', cookies)
  }

  it('guarda respuestas con order, las devuelve y el segundo envío sobreescribe', async () => {
    await putAnswers({ answers: [0, 2], order: [1, 0] }, aliceCookies).expect(204)
    const first = await getAnswers(aliceCookies).expect(200)
    expect(first.body.attempt.answers).toEqual([0, 2])
    expect(first.body.attempt.order).toEqual([1, 0])
    expect(first.body.attempt.updatedAt).toBeTruthy()

    await putAnswers({ answers: [1, null] }, aliceCookies).expect(204)
    const second = await getAnswers(aliceCookies).expect(200)
    expect(second.body.attempt.answers).toEqual([1, null])
    expect(second.body.attempt.order).toBe(null)

    const bob = await getAnswers(bobCookies).expect(200)
    expect(bob.body.attempt).toBe(null)
  })

  it('validaciones: 401 sin sesión, 404 inexistente, 400 no-EXAM/cuerpo inválido', async () => {
    await request(app)
      .put(`/api/progress/sections/${examSectionId}/answers`)
      .set('Origin', ORIGIN)
      .send({ answers: [0, 0] })
      .expect(401)
    await request(app).get(`/api/progress/sections/${examSectionId}/answers`).expect(401)

    await request(app)
      .put('/api/progress/sections/999999/answers')
      .set('Origin', ORIGIN)
      .set('Cookie', aliceCookies)
      .send({ answers: [0, 0] })
      .expect(404)
    await request(app)
      .get('/api/progress/sections/999999/answers')
      .set('Cookie', aliceCookies)
      .expect(404)

    await request(app)
      .put(`/api/progress/sections/${sectionIds[0]}/answers`)
      .set('Origin', ORIGIN)
      .set('Cookie', aliceCookies)
      .send({ answers: [0] })
      .expect(400)
    const textSection = await request(app)
      .get(`/api/progress/sections/${sectionIds[0]}/answers`)
      .set('Cookie', aliceCookies)
      .expect(200)
    expect(textSection.body.attempt).toBe(null)

    await putAnswers({ answers: [0] }, aliceCookies).expect(400)
    await putAnswers({ answers: [0, 5] }, aliceCookies).expect(400)
    await putAnswers({ answers: [0, 1], order: [0, 0] }, aliceCookies).expect(400)
    await putAnswers({ answers: [0, 1], order: [0, 2] }, aliceCookies).expect(400)
    await putAnswers({ answers: ['a', 'b'] }, aliceCookies).expect(400)
  })
})
