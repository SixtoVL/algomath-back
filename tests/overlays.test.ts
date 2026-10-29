import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const SUFFIX = 'overlays'
const COURSE = `curso-${SUFFIX}`
const TOPIC = `tema-${SUFFIX}`
const KEY_A = `test-${SUFFIX}/doc-a.pdf`
const KEY_B = `test-${SUFFIX}/doc-b.pdf`
const URL_A = `/api/files/${encodeURIComponent(KEY_A)}`
const URL_B = `/api/files/${encodeURIComponent(KEY_B)}`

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

const overlayBody = {
  url: URL_A,
  kind: 'HIGHLIGHT',
  page: 2,
  rects: [{ x: 10, y: 20, w: 30, h: 4 }],
}

let sectionId: number
let overlayId: number

beforeAll(async () => {
  await createUser(`admin-${SUFFIX}@example.com`, 'ADMIN')
  await createUser(`alice-${SUFFIX}@example.com`, 'USER')
  await createUser(`bob-${SUFFIX}@example.com`, 'USER')

  await db('note').where('slug', 'like', `%-%${SUFFIX}`).del()
  const admin = await db('user').where({ email: `admin-${SUFFIX}@example.com` }).first()
  const [courseId] = await db('note').insert({
    title: `Curso ${SUFFIX}`,
    slug: COURSE,
    content_md: '# Intro',
    content_html: '<h1>Intro</h1>',
    search_text: 'intro',
    status: 'PUBLISHED',
    visibility: 'PUBLIC',
    published_at: new Date(),
  })
  const [topicId] = await db('topic').insert({
    note_id: courseId,
    title: `Tema ${SUFFIX}`,
    slug: TOPIC,
    content_md: '# Tema',
    content_html: '<h1>Tema</h1>',
    search_text: 'tema',
    sort_order: 0,
  })
  await db('file').insert([
    {
      uploaded_by: admin.id,
      original_name: 'doc-a.pdf',
      storage_key: KEY_A,
      mime: 'application/pdf',
      size: 10,
    },
    {
      uploaded_by: admin.id,
      original_name: 'doc-b.pdf',
      storage_key: KEY_B,
      mime: 'application/pdf',
      size: 10,
    },
  ])
  const [section] = await db('topic_section').insert({
    topic_id: topicId,
    kind: 'PDF',
    payload: JSON.stringify({ url: URL_A, title: 'Guía' }),
    sort_order: 0,
  })
  sectionId = section as number
})

afterAll(async () => {
  const notes = await db('note').select('id').where('slug', 'like', `%-%${SUFFIX}`)
  const ids = notes.map((row: { id: number }) => row.id)
  if (ids.length > 0) {
    const topics = await db('topic').select('id').whereIn('note_id', ids)
    const topicIds = topics.map((row: { id: number }) => row.id)
    if (topicIds.length > 0) {
      await db('pdf_overlay').whereIn('topic_id', topicIds).del()
      await db('topic_section').whereIn('topic_id', topicIds).del()
    }
    await db('topic').whereIn('note_id', ids).del()
    await db('note_revision').whereIn('note_id', ids).del()
    await db('note_tag').whereIn('note_id', ids).del()
    await db('note').whereIn('id', ids).del()
  }
  await db('file').where('storage_key', 'like', `test-${SUFFIX}%`).del()
  await db('refresh_token').del()
  await db('user').where('email', 'like', `%-%${SUFFIX}@example.com`).del()
  await db.destroy()
})

describe('PDF overlays (anotaciones del visor)', () => {
  it('sin sesión responde 401', async () => {
    await request(app)
      .get(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .query({ url: URL_A })
      .expect(401)
  })

  it('crear resaltado y listar solo las marcas propias', async () => {
    const alice = await login(`alice-${SUFFIX}@example.com`)
    const bob = await login(`bob-${SUFFIX}@example.com`)

    const created = await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .set('Origin', ORIGIN)
      .set('Cookie', alice)
      .send(overlayBody)
      .expect(201)
    overlayId = created.body.overlay.id as number

    const mine = await request(app)
      .get(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .query({ url: URL_A })
      .set('Cookie', alice)
      .expect(200)
    expect(mine.body.overlays).toHaveLength(1)
    expect(mine.body.overlays[0].kind).toBe('HIGHLIGHT')
    expect(mine.body.overlays[0].page).toBe(2)
    expect(mine.body.overlays[0].rects).toEqual(overlayBody.rects)
    expect(mine.body.outdatedCount).toBe(0)

    const others = await request(app)
      .get(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .query({ url: URL_A })
      .set('Cookie', bob)
      .expect(200)
    expect(others.body.overlays).toHaveLength(0)
  })

  it('rechaza URL que no corresponde a un PDF vigente del tema', async () => {
    const alice = await login(`alice-${SUFFIX}@example.com`)
    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .set('Origin', ORIGIN)
      .set('Cookie', alice)
      .send({ ...overlayBody, url: `/api/files/test-${SUFFIX}/nada.pdf` })
      .expect(400)
  })

  it('rechaza kind inválido', async () => {
    const alice = await login(`alice-${SUFFIX}@example.com`)
    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .set('Origin', ORIGIN)
      .set('Cookie', alice)
      .send({ ...overlayBody, kind: 'PINTURA' })
      .expect(400)
  })

  it('crear trazo DRAW con points, color, strokeWidth y opacity', async () => {
    const alice = await login(`alice-${SUFFIX}@example.com`)
    const drawRect = {
      x: 10,
      y: 15,
      w: 25,
      h: 20,
      points: [10, 15, 15, 25, 22, 30, 35, 35],
      color: '#e03131',
      strokeWidth: 3,
      opacity: 0.8,
    }

    const created = await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .set('Origin', ORIGIN)
      .set('Cookie', alice)
      .send({ ...overlayBody, kind: 'DRAW', rects: [drawRect] })
      .expect(201)
    const id = created.body.overlay.id as number

    const mine = await request(app)
      .get(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .query({ url: URL_A })
      .set('Cookie', alice)
      .expect(200)
    const draw = mine.body.overlays.find((overlay: { id: number }) => overlay.id === id)
    expect(draw).toBeTruthy()
    expect(draw.kind).toBe('DRAW')
    expect(draw.rects[0].points).toEqual(drawRect.points)
    expect(draw.rects[0].color).toBe('#e03131')
    expect(draw.rects[0].strokeWidth).toBe(3)
    expect(draw.rects[0].opacity).toBe(0.8)

    await request(app)
      .delete(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays/${id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', alice)
      .expect(204)
  })

  it('borrar: solo la propia, la ajena responde 404', async () => {
    const alice = await login(`alice-${SUFFIX}@example.com`)
    const bob = await login(`bob-${SUFFIX}@example.com`)

    await request(app)
      .delete(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays/${overlayId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', bob)
      .expect(404)

    await request(app)
      .delete(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays/${overlayId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', alice)
      .expect(204)
  })

  it('al cambiar la url de la sección PDF las marcas quedan outdated y vuelven al restaurarla', async () => {
    const alice = await login(`alice-${SUFFIX}@example.com`)
    const admin = await login(`admin-${SUFFIX}@example.com`)

    const created = await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .set('Origin', ORIGIN)
      .set('Cookie', alice)
      .send(overlayBody)
      .expect(201)
    const id = created.body.overlay.id as number

    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/${sectionId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', admin)
      .send({ url: URL_B })
      .expect(200)

    const withNewUrl = await request(app)
      .get(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .query({ url: URL_B })
      .set('Cookie', alice)
      .expect(200)
    expect(withNewUrl.body.overlays).toHaveLength(0)
    expect(withNewUrl.body.outdatedCount).toBe(1)

    await request(app)
      .get(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .query({ url: URL_A })
      .set('Cookie', alice)
      .expect(400)

    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/${sectionId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', admin)
      .send({ url: URL_A })
      .expect(200)

    const restored = await request(app)
      .get(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays`)
      .query({ url: URL_A })
      .set('Cookie', alice)
      .expect(200)
    expect(restored.body.overlays).toHaveLength(1)
    expect(restored.body.overlays[0].id).toBe(id)
    expect(restored.body.outdatedCount).toBe(0)

    await request(app)
      .delete(`/api/courses/${COURSE}/${TOPIC}/pdf/overlays/${id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', alice)
      .expect(204)
  })
})
