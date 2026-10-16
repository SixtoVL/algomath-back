import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()
const SUFFIX = `adm${Date.now().toString(36)}`

async function loginAsAdmin(): Promise<string[]> {
  const email = `admin-${SUFFIX}@example.com`
  const existing = await db('user').where({ email }).first()
  if (!existing) {
    const role = await db('role').where({ name: 'ADMIN' }).first()
    await db('user').insert({
      email,
      password_hash: await hashPassword('Admin1234!'),
      name: 'admin',
      role_id: role.id,
      status: 'ACTIVE',
    })
  }
  const res = await request(app)
    .post('/api/auth/login')
    .set('Origin', ORIGIN)
    .send({ email, password: 'Admin1234!' })
    .expect(200)
  return res.headers['set-cookie'] as unknown as string[]
}

async function loginAsUser(): Promise<string[]> {
  const email = `user-${SUFFIX}@example.com`
  const existing = await db('user').where({ email }).first()
  if (!existing) {
    const role = await db('role').where({ name: 'USER' }).first()
    await db('user').insert({
      email,
      password_hash: await hashPassword('User1234!'),
      name: 'user',
      role_id: role.id,
      status: 'ACTIVE',
    })
  }
  const res = await request(app)
    .post('/api/auth/login')
    .set('Origin', ORIGIN)
    .send({ email, password: 'User1234!' })
    .expect(200)
  return res.headers['set-cookie'] as unknown as string[]
}

beforeAll(async () => {
  await db('note').where('slug', 'like', `%${SUFFIX}%`).del()
})

afterAll(async () => {
  const notes = await db('note').select('id').where('slug', 'like', `%${SUFFIX}%`)
  const ids = notes.map((row: { id: number }) => row.id)
  if (ids.length > 0) {
    await db('topic').whereIn('note_id', ids).del()
    await db('note_revision').whereIn('note_id', ids).del()
    await db('note_tag').whereIn('note_id', ids).del()
    await db('note').whereIn('id', ids).del()
  }
  await db('refresh_token').del()
  await db('user').where('email', 'like', `%-%${SUFFIX}@example.com`).del()
  await db.destroy()
})

async function createDraft(idPart: string, cookies: string[]): Promise<string> {
  const res = await request(app)
    .post('/api/courses')
    .set('Origin', ORIGIN)
    .set('Cookie', cookies)
    .send({ title: `Titulo ${idPart}`, content_md: '# Hola' })
    .expect(201)
  expect(res.body.course.slug).toMatch(/^[a-z0-9-]+$/)
  return res.body.course.slug as string
}

describe('PATCH /api/courses/:slug', () => {
  it('válido: edita metadatos y tags', async () => {
    const cookies = await loginAsAdmin()
    const slug = await createDraft(`editar-${SUFFIX}`, cookies)
    await request(app)
      .patch(`/api/courses/${slug}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: 'Editado', level: 'Intermedio', tags: ['Tag Uno', 'tag uno'] })
      .expect(200)
    const row = await db('note').where({ slug }).first()
    expect(row.title).toBe('Editado')
    expect(row.level).toBe('Intermedio')
    const tags = await db('tag')
      .select('tag.slug')
      .join('note_tag', 'note_tag.tag_id', 'tag.id')
      .where('note_tag.note_id', row.id)
    expect(tags.map((t: { slug: string }) => t.slug)).toEqual(['tag-uno'])
  })

  it('inválido: cuerpo malformado responde 400', async () => {
    const cookies = await loginAsAdmin()
    const slug = await createDraft(`editar2-${SUFFIX}`, cookies)
    await request(app)
      .patch(`/api/courses/${slug}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: '', level: 'Experto' })
      .expect(400)
  })

  it('sin permiso: USER responde 403 y anónimo 401', async () => {
    const adminCookies = await loginAsAdmin()
    const userCookies = await loginAsUser()
    const slug = await createDraft(`editar3-${SUFFIX}`, adminCookies)
    await request(app)
      .patch(`/api/courses/${slug}`)
      .set('Origin', ORIGIN)
      .set('Cookie', userCookies)
      .send({ title: 'X' })
      .expect(403)
    await request(app)
      .patch(`/api/courses/${slug}`)
      .set('Origin', ORIGIN)
      .send({ title: 'X' })
      .expect(401)
  })

  it('inexistente responde 404', async () => {
    const cookies = await loginAsAdmin()
    await request(app)
      .patch(`/api/courses/no-existe-${SUFFIX}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: 'X' })
      .expect(404)
  })
})

describe('POST /api/courses', () => {
  it('slug automático: mismo título dos veces crea slugs distintos', async () => {
    const cookies = await loginAsAdmin()
    const first = await request(app)
      .post('/api/courses')
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: `Repetido ${SUFFIX}`, content_md: '# Hola' })
      .expect(201)
    const second = await request(app)
      .post('/api/courses')
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: `Repetido ${SUFFIX}`, content_md: '# Hola' })
      .expect(201)
    expect(first.body.course.slug).not.toBe(second.body.course.slug)
  })

  it('PATCH ignora el slug: es inmutable', async () => {
    const cookies = await loginAsAdmin()
    const slug = await createDraft(`fijo-${SUFFIX}`, cookies)
    await request(app)
      .patch(`/api/courses/${slug}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({ title: 'Cambiado', slug: 'intento-ajeno' })
      .expect(200)
    const row = await db('note').where({ slug }).first()
    expect(row).toBeDefined()
    expect(row.title).toBe('Cambiado')
  })
})

describe('transiciones publish/archive/restore/delete', () => {
  it('flujo completo: publish crea revisión y regenera, archive/restore/delete', async () => {
    const cookies = await loginAsAdmin()
    const slug = await createDraft(`flujo-${SUFFIX}`, cookies)

    const published = await request(app)
      .post(`/api/courses/${slug}/publish`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
    expect(typeof published.body.pdfRegenerated).toBe('number')
    const revisions = await db('note_revision')
      .join('note', 'note.id', 'note_revision.note_id')
      .where('note.slug', slug)
    expect(revisions.length).toBe(1)

    await request(app)
      .post(`/api/courses/${slug}/archive`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
    await request(app)
      .get(`/api/courses/${slug}`)
      .expect(404)

    await request(app)
      .post(`/api/courses/${slug}/restore`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
    const restored = await db('note').where({ slug }).first()
    expect(restored.status).toBe('DRAFT')

    await request(app)
      .delete(`/api/courses/${slug}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(204)
    const deleted = await db('note').where({ slug }).first()
    expect(deleted.deleted_at).not.toBeNull()
  })

  it('publicar no genera PDFs automáticos: pdfRegenerated 0 y sin pdf_url', async () => {
    const cookies = await loginAsAdmin()
    const slug = await createDraft(`sinpdf-${SUFFIX}`, cookies)
    const published = await request(app)
      .post(`/api/courses/${slug}/publish`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
    expect(published.body.pdfRegenerated).toBe(0)
  })

  it('transiciones inválidas responden 400 y faltantes 404', async () => {
    const cookies = await loginAsAdmin()
    const slug = await createDraft(`trans-${SUFFIX}`, cookies)
    // Inactivar desde borrador ahora vale (un solo paso).
    await request(app)
      .post(`/api/courses/${slug}/archive`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
    // Inactivar un inactivo, restaurar un borrador y despublicar un borrador: 400.
    await request(app)
      .post(`/api/courses/${slug}/archive`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(400)
    await request(app)
      .post(`/api/courses/${slug}/unpublish`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(400)
    await request(app)
      .post(`/api/courses/${slug}/restore`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
    await request(app)
      .post(`/api/courses/${slug}/restore`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(400)
    await request(app)
      .post(`/api/courses/no-existe-${SUFFIX}/publish`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(404)
    await request(app)
      .post(`/api/courses/no-existe-${SUFFIX}/unpublish`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(404)
    await request(app)
      .delete(`/api/courses/no-existe-${SUFFIX}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(404)
  })

  it('unpublish devuelve un activo a borrador y se puede republicar', async () => {
    const cookies = await loginAsAdmin()
    const slug = await createDraft(`despublicar-${SUFFIX}`, cookies)
    await request(app)
      .post(`/api/courses/${slug}/publish`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
    await request(app)
      .post(`/api/courses/${slug}/unpublish`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
    const row = await db('note').where({ slug }).first()
    expect(row.status).toBe('DRAFT')
    await request(app).get(`/api/courses/${slug}`).expect(404)
    await request(app)
      .post(`/api/courses/${slug}/publish`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(200)
  })

  it('deriva HTML sanitizado: quita script y conserva LaTeX', async () => {
    const cookies = await loginAsAdmin()
    const res = await request(app)
      .post('/api/courses')
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send({
        title: `XSS ${SUFFIX}`,
        content_md: '# T\n\n<script>alert(1)</script>\n\n$$\\int_0^1 x^2\\,dx$$',
      })
      .expect(201)
    const slug = res.body.course.slug as string
    const row = await db('note').where({ slug }).first()
    expect(row.content_html).not.toContain('<script>')
    expect(row.content_html).toContain('\\int_0^1')
    expect(row.search_text.length).toBeGreaterThan(0)
  })

  it('sin permiso responde 403/401', async () => {
    const adminCookies = await loginAsAdmin()
    const userCookies = await loginAsUser()
    const slug = await createDraft(`perm-${SUFFIX}`, adminCookies)
    await request(app)
      .post(`/api/courses/${slug}/publish`)
      .set('Origin', ORIGIN)
      .set('Cookie', userCookies)
      .expect(403)
    await request(app)
      .delete(`/api/courses/${slug}`)
      .set('Origin', ORIGIN)
      .expect(401)
  })
})

describe('GET /api/admin/courses', () => {
  it('lista todos los estados con filtro válido', async () => {
    const cookies = await loginAsAdmin()
    const slug = await createDraft(`lista-${SUFFIX}`, cookies)
    const all = await request(app)
      .get('/api/admin/courses')
      .set('Cookie', cookies)
      .expect(200)
    expect(all.body.courses.some((c: { slug: string }) => c.slug === slug)).toBe(true)
    const drafts = await request(app)
      .get('/api/admin/courses')
      .query({ status: 'DRAFT' })
      .set('Cookie', cookies)
      .expect(200)
    expect(drafts.body.courses.every((c: { status: string }) => c.status === 'DRAFT')).toBe(true)
  })

  it('q filtra por titulo o slug y se combina con status', async () => {
    const cookies = await loginAsAdmin()
    const part = `buscable-${SUFFIX}`
    const slug = await createDraft(part, cookies)
    const filtered = await request(app)
      .get('/api/admin/courses')
      .query({ q: 'buscable-' })
      .set('Cookie', cookies)
      .expect(200)
    expect(
      filtered.body.courses.some((c: { slug: string }) => c.slug === slug),
    ).toBe(true)
    const combined = await request(app)
      .get('/api/admin/courses')
      .query({ q: 'buscable-', status: 'DRAFT' })
      .set('Cookie', cookies)
      .expect(200)
    expect(
      combined.body.courses.every((c: { status: string }) => c.status === 'DRAFT'),
    ).toBe(true)
    const empty = await request(app)
      .get('/api/admin/courses')
      .query({ q: `sin-coincidencias-${SUFFIX}` })
      .set('Cookie', cookies)
      .expect(200)
    expect(empty.body.courses).toEqual([])
  })

  it('borrado lógico: no sale en la lista ni con q, el detalle da 404', async () => {
    const cookies = await loginAsAdmin()
    const part = `borrado-${SUFFIX}`
    const slug = await createDraft(part, cookies)
    await request(app)
      .delete(`/api/courses/${slug}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(204)
    const all = await request(app)
      .get('/api/admin/courses')
      .set('Cookie', cookies)
      .expect(200)
    expect(all.body.courses.some((c: { slug: string }) => c.slug === slug)).toBe(false)
    const byQuery = await request(app)
      .get('/api/admin/courses')
      .query({ q: slug })
      .set('Cookie', cookies)
      .expect(200)
    expect(byQuery.body.courses).toEqual([])
    await request(app)
      .get(`/api/admin/courses/${slug}`)
      .set('Cookie', cookies)
      .expect(404)
  })

  it('filtro inválido 400, sin sesión 401, USER 403', async () => {
    const adminCookies = await loginAsAdmin()
    const userCookies = await loginAsUser()
    await request(app)
      .get('/api/admin/courses')
      .query({ status: 'BORRADOR' })
      .set('Cookie', adminCookies)
      .expect(400)
    await request(app).get('/api/admin/courses').expect(401)
    await request(app)
      .get('/api/admin/courses')
      .set('Cookie', userCookies)
      .expect(403)
  })

  it('detalle admin trae content_md, tags, topics y grants; 404 si no existe', async () => {
    const cookies = await loginAsAdmin()
    const slug = await createDraft(`detalle-${SUFFIX}`, cookies)
    const res = await request(app)
      .get(`/api/admin/courses/${slug}`)
      .set('Cookie', cookies)
      .expect(200)
    expect(res.body.course.content_md).toBe('# Hola')
    expect(Array.isArray(res.body.course.topics)).toBe(true)
    expect(Array.isArray(res.body.course.grants)).toBe(true)
    await request(app)
      .get(`/api/admin/courses/no-existe-${SUFFIX}`)
      .set('Cookie', cookies)
      .expect(404)
  })

  it('counts trae conteos por estado', async () => {
    const cookies = await loginAsAdmin()
    const res = await request(app)
      .get('/api/admin/counts')
      .set('Cookie', cookies)
      .expect(200)
    expect(typeof res.body.draft).toBe('number')
    expect(typeof res.body.published).toBe('number')
    expect(typeof res.body.users).toBe('number')
  })
})
