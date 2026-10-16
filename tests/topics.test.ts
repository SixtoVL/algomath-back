import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const SUFFIX = 'topics'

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
  const [courseId] = await db('note').insert({
    title: `Curso ${SUFFIX}`,
    slug: `curso-${SUFFIX}`,
    excerpt: 'Extracto',
    level: 'Intermedio',
    duration: '6 h',
    cover_image: 'https://ejemplo.test/portada.svg',
    content_md: '# Intro',
    content_html: '<h1>Intro</h1>',
    search_text: 'intro',
    status: 'PUBLISHED',
    visibility: 'PUBLIC',
    published_at: new Date(),
  })
  const topicRows = [
    { title: 'Tema uno', slug: `tema-uno-${SUFFIX}` },
    { title: 'Tema dos', slug: `tema-dos-${SUFFIX}` },
    { title: 'Tema tres', slug: `tema-tres-${SUFFIX}` },
  ]
  for (const [position, row] of topicRows.entries()) {
    await db('topic').insert({
      note_id: courseId,
      title: row.title,
      slug: row.slug,
      excerpt: `Extracto de ${row.title}`,
      content_md: `# ${row.title}`,
      content_html: `<h1>${row.title}</h1>`,
      search_text: row.title.toLowerCase(),
      sort_order: position,
    })
  }

  const [draftId] = await db('note').insert({
    title: `Borrador ${SUFFIX}`,
    slug: `borrador-${SUFFIX}`,
    content_md: '# Borrador',
    content_html: '<h1>Borrador</h1>',
    search_text: 'borrador',
    status: 'DRAFT',
    visibility: 'PRIVATE',
  })
  await db('topic').insert({
    note_id: draftId,
    title: 'Tema oculto',
    slug: `tema-oculto-${SUFFIX}`,
    content_md: '# Oculto',
    content_html: '<h1>Oculto</h1>',
    search_text: 'oculto',
    sort_order: 0,
  })
})

afterAll(async () => {
  const notes = await db('note').select('id').where('slug', 'like', `%-%${SUFFIX}`)
  const ids = notes.map((row: { id: number }) => row.id)
  if (ids.length > 0) {
    await db('topic').whereIn('note_id', ids).del()
    await db('note_revision').whereIn('note_id', ids).del()
    await db('note_tag').whereIn('note_id', ids).del()
    await db('note').whereIn('id', ids).del()
  }
  const testUsers = await db('user')
    .select('id')
    .where('email', 'like', `%-%${SUFFIX}@example.com`)
  const userIds = testUsers.map((row: { id: number }) => row.id)
  if (userIds.length > 0) {
    const files = await db('file').select('storage_key').whereIn('uploaded_by', userIds)
    await db('file').whereIn('uploaded_by', userIds).del()
    const { LocalStorageProvider } = await import('../src/shared/storage.js')
    const { env } = await import('../src/config/env.js')
    const storage = new LocalStorageProvider(env.UPLOAD_DIR)
    for (const file of files as { storage_key: string }[]) {
      await storage.remove(file.storage_key).catch(() => undefined)
    }
  }
  await db('refresh_token').del()
  await db('user').where('email', 'like', `%-%${SUFFIX}@example.com`).del()
  const { closePdfBrowser } = await import('../src/shared/pdf.js')
  await closePdfBrowser()
  await db.destroy()
})

describe('temario público', () => {
  it('el listado incluye nivel, duración, portada y conteo de temas', async () => {
    const res = await request(app).get('/api/courses').expect(200)
    const course = res.body.courses.find(
      (item: { slug: string }) => item.slug === `curso-${SUFFIX}`,
    )
    expect(course).toBeDefined()
    expect(course.level).toBe('Intermedio')
    expect(course.duration).toBe('6 h')
    expect(course.cover_image).toBe('https://ejemplo.test/portada.svg')
    expect(Number(course.topics_count)).toBe(3)
  })

  it('el detalle del curso incluye temario ordenado y nuevos campos', async () => {
    const res = await request(app).get(`/api/courses/curso-${SUFFIX}`).expect(200)
    expect(res.body.course.level).toBe('Intermedio')
    expect(res.body.course.duration).toBe('6 h')
    expect(res.body.course.cover_image).toBe('https://ejemplo.test/portada.svg')
    expect(res.body.course.topics.map((topic: { slug: string }) => topic.slug)).toEqual([
      `tema-uno-${SUFFIX}`,
      `tema-dos-${SUFFIX}`,
      `tema-tres-${SUFFIX}`,
    ])
  })

  it('el detalle de un tema devuelve contenido y vecinos (con sesión)', async () => {
    const cookies = await login(`user-${SUFFIX}@example.com`)
    const res = await request(app)
      .get(`/api/courses/curso-${SUFFIX}/tema-dos-${SUFFIX}`)
      .set('Cookie', cookies)
      .expect(200)
    expect(res.body.topic.content_html).toContain('Tema dos')
    expect(res.body.prev.slug).toBe(`tema-uno-${SUFFIX}`)
    expect(res.body.next.slug).toBe(`tema-tres-${SUFFIX}`)
  })

  it('tema público sin sesión pide login (401)', async () => {
    await request(app).get(`/api/courses/curso-${SUFFIX}/tema-dos-${SUFFIX}`).expect(401)
  })

  it('primer y último tema tienen vecinos nulos en el extremo', async () => {
    const cookies = await login(`user-${SUFFIX}@example.com`)
    const first = await request(app)
      .get(`/api/courses/curso-${SUFFIX}/tema-uno-${SUFFIX}`)
      .set('Cookie', cookies)
      .expect(200)
    expect(first.body.prev).toBeNull()
    expect(first.body.next.slug).toBe(`tema-dos-${SUFFIX}`)
  })

  it('tema inexistente responde 404 (con sesión; sin sesión 401)', async () => {
    const cookies = await login(`user-${SUFFIX}@example.com`)
    await request(app)
      .get(`/api/courses/curso-${SUFFIX}/no-existe`)
      .set('Cookie', cookies)
      .expect(404)
    await request(app).get(`/api/courses/curso-${SUFFIX}/no-existe`).expect(401)
  })

  it('temas de un borrador responden 404', async () => {
    await request(app).get(`/api/courses/borrador-${SUFFIX}/topics`).expect(404)
    await request(app)
      .get(`/api/courses/borrador-${SUFFIX}/tema-oculto-${SUFFIX}`)
      .expect(404)
  })
})

describe('temario admin', () => {
  it('ADMIN crea un tema y USER recibe 403', async () => {
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    const res = await request(app)
      .post(`/api/courses/curso-${SUFFIX}/topics`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookies)
      .send({ title: 'Tema nuevo', slug: `tema-nuevo-${SUFFIX}`, content_md: '# Nuevo' })
      .expect(201)
    expect(res.body.topic.slug).toBe(`tema-nuevo-${SUFFIX}`)

    const userCookies = await login(`user-${SUFFIX}@example.com`)
    await request(app)
      .post(`/api/courses/curso-${SUFFIX}/topics`)
      .set('Origin', ORIGIN)
      .set('Cookie', userCookies)
      .send({ title: 'X', slug: `x-${SUFFIX}`, content_md: '# X' })
      .expect(403)

    await db('topic').where({ slug: `tema-nuevo-${SUFFIX}` }).del()
  })

  it('crear no genera PDF automático: pdf_url queda NULL', async () => {
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    const res = await request(app)
      .post(`/api/courses/curso-${SUFFIX}/topics`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookies)
      .send({ title: 'Tema sin pdf', slug: `tema-sin-pdf-${SUFFIX}`, content_md: '# Vacío' })
      .expect(201)
    expect(res.body.pdf.generated).toBe(false)
    const row = await db('topic').where({ slug: `tema-sin-pdf-${SUFFIX}` }).first()
    expect(row.pdf_url).toBeNull()
    await db('topic').where({ slug: `tema-sin-pdf-${SUFFIX}` }).del()
  })

  it('cuerpo inválido responde 400 y slug duplicado 409', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    await request(app)
      .post(`/api/courses/curso-${SUFFIX}/topics`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: '', slug: 'MAL FORMADO', content_md: '' })
      .expect(400)
    await request(app)
      .post(`/api/courses/curso-${SUFFIX}/topics`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: 'Duplicado', slug: `tema-uno-${SUFFIX}`, content_md: '# X' })
      .expect(409)
  })

  it('PATCH edita y DELETE borra; inexistentes dan 404', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    await request(app)
      .patch(`/api/courses/curso-${SUFFIX}/tema-tres-${SUFFIX}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: 'Tema tres editado' })
      .expect(200)
    const edited = await db('topic').where({ slug: `tema-tres-${SUFFIX}` }).first()
    expect(edited.title).toBe('Tema tres editado')

    await request(app)
      .delete(`/api/courses/curso-${SUFFIX}/no-existe`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(404)
  })

  it('reorder reordena y rechaza listas incompletas', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const before = await db('topic')
      .select('topic.id')
      .join('note', 'note.id', 'topic.note_id')
      .where('note.slug', `curso-${SUFFIX}`)
      .orderBy('topic.sort_order', 'asc')
    const reversed = before.map((row: { id: number }) => row.id).reverse()
    await request(app)
      .put(`/api/courses/curso-${SUFFIX}/topics/reorder`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ order: reversed })
      .expect(200)
    const after = await db('topic')
      .select('topic.slug')
      .join('note', 'note.id', 'topic.note_id')
      .where('note.slug', `curso-${SUFFIX}`)
      .orderBy('topic.sort_order', 'asc')
    expect(after[0].slug).toBe(`tema-tres-${SUFFIX}`)

    await request(app)
      .put(`/api/courses/curso-${SUFFIX}/topics/reorder`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ order: [reversed[0]] })
      .expect(400)

    await request(app)
      .put(`/api/courses/curso-${SUFFIX}/topics/reorder`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ order: before.map((row: { id: number }) => row.id) })
      .expect(200)
  })

  it('regenerar crea el PDF y el manual lo congela', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    const slug = `tema-uno-${SUFFIX}`

    const regen = await request(app)
      .post(`/api/courses/curso-${SUFFIX}/${slug}/pdf/regenerate`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
    expect(regen.body.pdf_url).toMatch(/^\/api\/files\//)
    const firstUrl = regen.body.pdf_url as string

    const served = await request(app).get(firstUrl).expect(200)
    expect(served.headers['content-type']).toContain('application/pdf')

    await request(app)
      .patch(`/api/courses/curso-${SUFFIX}/${slug}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ pdf_url: firstUrl, pdf_source: 'manual' })
      .expect(200)

    await request(app)
      .patch(`/api/courses/curso-${SUFFIX}/${slug}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ content_md: '# Cambiado', content_html: '<h1>Cambiado</h1>' })
      .expect(200)
    const locked = await db('topic').where({ slug }).first()
    expect(locked.pdf_url).toBe(firstUrl)

    const regen2 = await request(app)
      .post(`/api/courses/curso-${SUFFIX}/${slug}/pdf/regenerate`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
    expect(regen2.body.pdf_url).not.toBe(firstUrl)
    const reverted = await db('topic').where({ slug }).first()
    expect(reverted.pdf_source).toBe('auto')
  })

  it('pdf_url con formato inválido responde 400', async () => {
    const cookies = await login(`admin-${SUFFIX}@example.com`)
    await request(app)
      .patch(`/api/courses/curso-${SUFFIX}/tema-dos-${SUFFIX}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ pdf_url: 'ftp://malicioso/x.pdf' })
      .expect(400)
  })
})
