import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const SUFFIX = 'sections'
const COURSE = `curso-${SUFFIX}`
const TOPIC = `tema-${SUFFIX}`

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
  await db('topic').insert({
    note_id: courseId,
    title: `Tema ${SUFFIX}`,
    slug: TOPIC,
    content_md: '# Tema',
    content_html: '<h1>Tema</h1>',
    search_text: 'tema',
    sort_order: 0,
  })
  await db('file').insert({
    uploaded_by: admin.id,
    original_name: 'imagen.png',
    storage_key: `test-${SUFFIX}/imagen.png`,
    mime: 'image/png',
    size: 10,
  })
})

afterAll(async () => {
  const notes = await db('note').select('id').where('slug', 'like', `%-%${SUFFIX}`)
  const ids = notes.map((row: { id: number }) => row.id)
  if (ids.length > 0) {
    const topics = await db('topic').select('id').whereIn('note_id', ids)
    const topicIds = topics.map((row: { id: number }) => row.id)
    if (topicIds.length > 0) {
      await db('topic_section').whereIn('topic_id', topicIds).del()
    }
    await db('topic').whereIn('note_id', ids).del()
    await db('note_revision').whereIn('note_id', ids).del()
    await db('note_tag').whereIn('note_id', ids).del()
    await db('note').whereIn('id', ids).del()
  }
  await db('file').where('storage_key', 'like', `test-${SUFFIX}%`).del()
  await db('user').where('email', 'like', `%-%${SUFFIX}@example.com`).del()
  await db.destroy()
})

async function createSection(
  cookies: string[],
  body: Record<string, unknown>,
): Promise<{ id: number; kind: string }> {
  const res = await request(app)
    .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
    .set('Origin', ORIGIN)
    .set('Cookie', cookies)
    .send(body)
    .expect(201)
  return res.body.section as { id: number; kind: string }
}

describe('secciones admin', () => {
  it('ADMIN crea TEXT y deriva html/search; USER recibe 403', async () => {
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    const section = await createSection(adminCookies, {
      kind: 'TEXT',
      markdown: '# Hola secciones',
    })
    expect(section.kind).toBe('TEXT')

    const topic = await db('topic').where({ slug: TOPIC }).first()
    expect(topic.content_html).toContain('Hola secciones')
    expect(topic.search_text).toContain('Hola secciones')

    const userCookies = await login(`user-${SUFFIX}@example.com`)
    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', userCookies)
      .send({ kind: 'TEXT', markdown: '# X' })
      .expect(403)

    await db('topic_section').where({ id: section.id }).del()
  })

  it('cuerpo inválido 400: kind desconocido, video no-YouTube, quiz inválido', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ kind: 'AUDIO', url: 'https://x.test/a.mp3' })
      .expect(400)
    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ kind: 'VIDEO', url: 'https://vimeo.com/123' })
      .expect(400)
    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({
        kind: 'QUIZ',
        questions: [{ q: 'Q?', options: ['a', 'b'], answer: 5 }],
      })
      .expect(400)
  })

  it('VIDEO YouTube + IMAGE interna + QUIZ válido se crean', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const video = await createSection(cookies, {
      kind: 'VIDEO',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    })
    const image = await createSection(cookies, {
      kind: 'IMAGE',
      url: `/api/files/test-${SUFFIX}/imagen.png`,
      caption: 'Figura 1',
    })
    const quiz = await createSection(cookies, {
      kind: 'QUIZ',
      questions: [{ q: '¿2+2?', options: ['3', '4'], answer: 1 }],
    })
    expect([video.kind, image.kind, quiz.kind]).toEqual(['VIDEO', 'IMAGE', 'QUIZ'])
    const topic = await db('topic').where({ slug: TOPIC }).first()
    expect(topic.search_text).toContain('Figura 1')
    await db('topic_section').whereIn('id', [video.id, image.id, quiz.id]).del()
  })

  it('título opcional: se crea, entra en search, se edita y se limpia con null', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const section = await createSection(cookies, {
      kind: 'TEXT',
      markdown: '# Con título',
      title: 'Definición de límite',
    })
    const created = await db('topic_section').where({ id: section.id }).first()
    const createdPayload =
      typeof created.payload === 'string' ? JSON.parse(created.payload) : created.payload
    expect(createdPayload.title).toBe('Definición de límite')
    const topic = await db('topic').where({ slug: TOPIC }).first()
    expect(topic.search_text).toContain('Definición de límite')

    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/${section.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: 'Otro título' })
      .expect(200)
    const edited = await db('topic_section').where({ id: section.id }).first()
    const editedPayload =
      typeof edited.payload === 'string' ? JSON.parse(edited.payload) : edited.payload
    expect(editedPayload.title).toBe('Otro título')

    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/${section.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: null })
      .expect(200)
    const cleared = await db('topic_section').where({ id: section.id }).first()
    const clearedPayload =
      typeof cleared.payload === 'string' ? JSON.parse(cleared.payload) : cleared.payload
    expect(clearedPayload.title).toBe(null)

    await db('topic_section').where({ id: section.id }).del()
  })

  it('PATCH edita y DELETE borra; inexistentes dan 404', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const section = await createSection(cookies, { kind: 'TEXT', markdown: '# V1' })
    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/${section.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ markdown: '# V2 editado' })
      .expect(200)
    const edited = await db('topic_section').where({ id: section.id }).first()
    // mysql2 devuelve la columna JSON ya parseada como objeto.
    const editedPayload =
      typeof edited.payload === 'string' ? JSON.parse(edited.payload) : edited.payload
    expect(editedPayload.markdown).toBe('# V2 editado')

    await request(app)
      .delete(`/api/courses/${COURSE}/${TOPIC}/sections/${section.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(204)
    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/999999999`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ markdown: '# X' })
      .expect(404)
    await request(app)
      .delete(`/api/courses/${COURSE}/${TOPIC}/sections/999999999`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(404)
  })

  it('reorder reordena y rechaza listas incompletas', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const first = await createSection(cookies, { kind: 'TEXT', markdown: '# Uno' })
    const second = await createSection(cookies, { kind: 'TEXT', markdown: '# Dos' })
    await request(app)
      .put(`/api/courses/${COURSE}/${TOPIC}/sections/reorder`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ order: [second.id, first.id] })
      .expect(200)
    const rows = await db('topic_section')
      .select('topic_section.id')
      .join('topic', 'topic.id', 'topic_section.topic_id')
      .where('topic.slug', TOPIC)
      .orderBy('topic_section.sort_order', 'asc')
    expect(rows[0].id).toBe(second.id)
    await request(app)
      .put(`/api/courses/${COURSE}/${TOPIC}/sections/reorder`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ order: [first.id] })
      .expect(400)
    await db('topic_section').whereIn('id', [first.id, second.id]).del()
  })

  it('CAROUSEL: crea con 20 imágenes como máximo, valida y hace PATCH de images', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const admin = await db('user').where({ email: `admin-${SUFFIX}@example.com` }).first()
    await db('file').insert({
      uploaded_by: admin.id,
      original_name: 'imagen2.png',
      storage_key: `test-${SUFFIX}/imagen2.png`,
      mime: 'image/png',
      size: 10,
    })
    const slide1 = { url: `/api/files/test-${SUFFIX}/imagen.png`, caption: 'Primera lámina' }
    const slide2 = { url: `/api/files/test-${SUFFIX}/imagen2.png`, caption: 'Segunda lámina' }
    const section = await createSection(cookies, {
      kind: 'CAROUSEL',
      images: [slide1, slide2],
      title: 'Galería del tema',
    })
    expect(section.kind).toBe('CAROUSEL')
    const created = await db('topic_section').where({ id: section.id }).first()
    const createdPayload =
      typeof created.payload === 'string' ? JSON.parse(created.payload) : created.payload
    expect(createdPayload.images).toHaveLength(2)
    expect(createdPayload.images[0].url).toBe(slide1.url)
    expect(createdPayload.title).toBe('Galería del tema')
    const topic = await db('topic').where({ slug: TOPIC }).first()
    expect(topic.search_text).toContain('Primera lámina')
    expect(topic.search_text).toContain('Galería del tema')

    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ kind: 'CAROUSEL', images: [] })
      .expect(400)
    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ kind: 'CAROUSEL', images: [{ url: 'https://externo.test/a.png' }] })
      .expect(400)
    const twentyOne = Array.from({ length: 21 }, () => ({ url: slide1.url }))
    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ kind: 'CAROUSEL', images: twentyOne })
      .expect(400)

    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/${section.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ images: [slide2], title: null })
      .expect(200)
    const edited = await db('topic_section').where({ id: section.id }).first()
    const editedPayload =
      typeof edited.payload === 'string' ? JSON.parse(edited.payload) : edited.payload
    expect(editedPayload.images).toHaveLength(1)
    expect(editedPayload.images[0].url).toBe(slide2.url)
    expect(editedPayload.title).toBe(null)

    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/${section.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ images: [] })
      .expect(400)

    await db('topic_section').where({ id: section.id }).del()
    await db('file').where({ storage_key: `test-${SUFFIX}/imagen2.png` }).del()
  })

  it('FLASHCARD: crea tarjetas, indexa en search, valida y hace PATCH', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const section = await createSection(cookies, {
      kind: 'FLASHCARD',
      cards: [
        { front: '¿Qué es una derivada?', back: 'Tasa de cambio instantánea' },
        { front: '¿Qué es un límite?', back: 'Valor al que tiende una función' },
      ],
      title: 'Repaso de conceptos',
    })
    expect(section.kind).toBe('FLASHCARD')
    const created = await db('topic_section').where({ id: section.id }).first()
    const createdPayload =
      typeof created.payload === 'string' ? JSON.parse(created.payload) : created.payload
    expect(createdPayload.cards).toHaveLength(2)
    expect(createdPayload.title).toBe('Repaso de conceptos')
    const topic = await db('topic').where({ slug: TOPIC }).first()
    expect(topic.search_text).toContain('Tasa de cambio instantánea')

    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ kind: 'FLASHCARD', cards: [] })
      .expect(400)
    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ kind: 'FLASHCARD', cards: [{ front: 'x', back: '' }] })
      .expect(400)

    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/${section.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ cards: [{ front: 'Frente nuevo', back: 'Reverso nuevo' }], title: null })
      .expect(200)
    const edited = await db('topic_section').where({ id: section.id }).first()
    const editedPayload =
      typeof edited.payload === 'string' ? JSON.parse(edited.payload) : edited.payload
    expect(editedPayload.cards).toHaveLength(1)
    expect(editedPayload.cards[0].front).toBe('Frente nuevo')
    expect(editedPayload.title).toBe(null)

    await db('topic_section').where({ id: section.id }).del()
  })

  it('EXAM: crea con defaults (pass 60, shuffle false), valida y hace PATCH', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const section = await createSection(cookies, {
      kind: 'EXAM',
      questions: [
        { q: 'Examen: ¿2+2?', options: ['3', '4'], answer: 1, explanation: 'Suma básica' },
        { q: 'Examen: ¿3+3?', options: ['5', '6'], answer: 1 },
      ],
      title: 'Examen parcial',
    })
    expect(section.kind).toBe('EXAM')
    const created = await db('topic_section').where({ id: section.id }).first()
    const createdPayload =
      typeof created.payload === 'string' ? JSON.parse(created.payload) : created.payload
    expect(createdPayload.questions).toHaveLength(2)
    expect(createdPayload.passScore).toBe(60)
    expect(createdPayload.shuffle).toBe(false)
    expect(createdPayload.title).toBe('Examen parcial')
    const topic = await db('topic').where({ slug: TOPIC }).first()
    expect(topic.search_text).toContain('Examen: ¿2+2?')

    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ kind: 'EXAM', questions: [{ q: 'Q?', options: ['a', 'b'], answer: 1 }], passScore: 150 })
      .expect(400)
    await request(app)
      .post(`/api/courses/${COURSE}/${TOPIC}/sections`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ kind: 'EXAM', questions: [] })
      .expect(400)

    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/${section.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ passScore: 80, shuffle: true })
      .expect(200)
    const edited = await db('topic_section').where({ id: section.id }).first()
    const editedPayload =
      typeof edited.payload === 'string' ? JSON.parse(edited.payload) : edited.payload
    expect(editedPayload.passScore).toBe(80)
    expect(editedPayload.shuffle).toBe(true)
    expect(editedPayload.questions).toHaveLength(2)

    await request(app)
      .patch(`/api/courses/${COURSE}/${TOPIC}/sections/${section.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ passScore: -5 })
      .expect(400)

    await db('topic_section').where({ id: section.id }).del()
  })
})

describe('secciones públicas', () => {
  it('el detalle incluye sections en orden; TEXT expone html sin markdown', async () => {
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    const userCookies = await login(`user-${SUFFIX}@example.com`)
    const text = await createSection(adminCookies, {
      kind: 'TEXT',
      markdown: '# Público',
      title: 'Bienvenida',
    })
    const video = await createSection(adminCookies, {
      kind: 'VIDEO',
      url: 'https://youtu.be/dQw4w9WgXcQ',
    })
    const res = await request(app)
      .get(`/api/courses/${COURSE}/${TOPIC}`)
      .set('Cookie', userCookies)
      .expect(200)
    const sections = res.body.topic.sections as {
      id: number
      kind: string
      title: string | null
      payload: Record<string, unknown>
    }[]
    expect(sections.map((s) => s.id)).toEqual([text.id, video.id])
    const textSection = sections.find((s) => s.kind === 'TEXT')
    expect(textSection?.payload.html).toContain('Público')
    expect(textSection?.payload.markdown).toBeUndefined()
    expect(textSection?.title).toBe('Bienvenida')
    const videoSection = sections.find((s) => s.kind === 'VIDEO')
    expect(videoSection?.title).toBe(null)
    await db('topic_section').whereIn('id', [text.id, video.id]).del()
  })

  it('CAROUSEL expone payload.images completo en el detalle público', async () => {
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    const userCookies = await login(`user-${SUFFIX}@example.com`)
    const section = await createSection(adminCookies, {
      kind: 'CAROUSEL',
      images: [
        { url: `/api/files/test-${SUFFIX}/imagen.png`, caption: 'Lámina A' },
        { url: `/api/files/test-${SUFFIX}/imagen.png`, caption: 'Lámina B' },
      ],
      title: 'Recorrido',
    })
    const res = await request(app)
      .get(`/api/courses/${COURSE}/${TOPIC}`)
      .set('Cookie', userCookies)
      .expect(200)
    const carousel = (res.body.topic.sections as {
      id: number
      kind: string
      title: string | null
      payload: { images?: { url: string; caption?: string }[] }
    }[]).find((s) => s.id === section.id)
    expect(carousel?.kind).toBe('CAROUSEL')
    expect(carousel?.title).toBe('Recorrido')
    expect(carousel?.payload.images).toHaveLength(2)
    expect(carousel?.payload.images?.[0].caption).toBe('Lámina A')
    await db('topic_section').where({ id: section.id }).del()
  })

  it('FLASHCARD y EXAM exponen payload completo en el detalle público', async () => {
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    const userCookies = await login(`user-${SUFFIX}@example.com`)
    const cards = await createSection(adminCookies, {
      kind: 'FLASHCARD',
      cards: [{ front: 'Frente público', back: 'Reverso público' }],
    })
    const exam = await createSection(adminCookies, {
      kind: 'EXAM',
      questions: [{ q: 'Pregunta pública', options: ['a', 'b'], answer: 0 }],
      passScore: 75,
      shuffle: true,
    })
    const res = await request(app)
      .get(`/api/courses/${COURSE}/${TOPIC}`)
      .set('Cookie', userCookies)
      .expect(200)
    const sections = res.body.topic.sections as {
      id: number
      kind: string
      payload: Record<string, unknown>
    }[]
    const cardsSection = sections.find((s) => s.id === cards.id)
    expect(cardsSection?.kind).toBe('FLASHCARD')
    expect(cardsSection?.payload.cards).toEqual([
      { front: 'Frente público', back: 'Reverso público' },
    ])
    const examSection = sections.find((s) => s.id === exam.id)
    expect(examSection?.kind).toBe('EXAM')
    expect(examSection?.payload.questions).toHaveLength(1)
    expect(examSection?.payload.passScore).toBe(75)
    expect(examSection?.payload.shuffle).toBe(true)
    await db('topic_section').whereIn('id', [cards.id, exam.id]).del()
  })
})
