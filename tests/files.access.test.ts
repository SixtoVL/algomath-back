import { promises as fs } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

// Candado real de archivos (§2.6): el archivo hereda el gate del curso/tema
// que lo referencia (portada o payload de sección). Sin referencias se
// sirve como hoy.
const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const SUFFIX = 'files'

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

async function writeDiskFile(key: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(env.UPLOAD_DIR, key)), { recursive: true })
  await fs.writeFile(path.join(env.UPLOAD_DIR, key), 'fake-bytes')
}

beforeAll(async () => {
  await createUser(`user-${SUFFIX}@example.com`, 'USER')
  const admin = await db('user').where({ email: `admin-${SUFFIX}@example.com` }).first()
  const adminId =
    admin?.id ?? (await createUser(`admin-${SUFFIX}@example.com`, 'ADMIN'))

  await db('note').where('slug', 'like', `%${SUFFIX}%`).del()

  const makeCourse = async (slug: string, visibility: string) => {
    const [id] = await db('note').insert({
      title: slug,
      slug,
      content_md: '# Cuerpo',
      content_html: '<h1>Cuerpo</h1>',
      search_text: 'cuerpo',
      status: 'PUBLISHED',
      visibility,
      published_at: new Date(),
    })
    return id as number
  }
  const publicId = await makeCourse(`publico-${SUFFIX}`, 'PUBLIC')
  const customId = await makeCourse(`personalizado-${SUFFIX}`, 'CUSTOM')
  const privateId = await makeCourse(`privado-${SUFFIX}`, 'PRIVATE')

  const makeFile = async (key: string) => {
    await writeDiskFile(key)
    await db('file').insert({
      uploaded_by: adminId,
      original_name: 'a.png',
      storage_key: key,
      mime: 'image/png',
      size: 10,
    })
  }
  await makeFile(`test-${SUFFIX}-publica.png`)
  await makeFile(`test-${SUFFIX}-custom.png`)
  await makeFile(`test-${SUFFIX}-privada.png`)
  await makeFile(`test-${SUFFIX}-huerfana.png`)
  await makeFile(`test-${SUFFIX}-avatar.png`)
  await db('user')
    .where({ email: `user-${SUFFIX}@example.com` })
    .update({ avatar: `/api/files/test-${SUFFIX}-avatar.png` })

  const makeSection = async (noteId: number, key: string) => {
    const [topicId] = await db('topic').insert({
      note_id: noteId,
      title: `Tema ${key}`,
      slug: `tema-${key}-${SUFFIX}`,
      content_md: '# T',
      content_html: '<h1>T</h1>',
      search_text: 't',
      sort_order: 0,
    })
    await db('topic_section').insert({
      topic_id: topicId,
      kind: 'IMAGE',
      payload: JSON.stringify({ url: `/api/files/${key}`, caption: 'x' }),
      sort_order: 0,
    })
  }
  await makeSection(publicId, `test-${SUFFIX}-publica.png`)
  await makeSection(customId, `test-${SUFFIX}-custom.png`)
  await makeSection(privateId, `test-${SUFFIX}-privada.png`)
})

afterAll(async () => {
  const notes = await db('note').select('id').where('slug', 'like', `%${SUFFIX}%`)
  const ids = notes.map((row: { id: number }) => row.id)
  if (ids.length > 0) {
    const topics = await db('topic').select('id').whereIn('note_id', ids)
    const topicIds = topics.map((row: { id: number }) => row.id)
    if (topicIds.length > 0) {
      await db('topic_section').whereIn('topic_id', topicIds).del()
    }
    await db('note_access').whereIn('note_id', ids).del()
    await db('topic').whereIn('note_id', ids).del()
    await db('note_revision').whereIn('note_id', ids).del()
    await db('note_tag').whereIn('note_id', ids).del()
    await db('note').whereIn('id', ids).del()
  }
  await db('file').where('storage_key', 'like', `test-${SUFFIX}%`).del()
  for (const key of ['publica.png', 'custom.png', 'privada.png', 'huerfana.png', 'avatar.png']) {
    await fs.rm(path.join(env.UPLOAD_DIR, `test-${SUFFIX}-${key}`), { force: true })
  }
  await db('user').where('email', 'like', `%${SUFFIX}@example.com`).del()
  await db.destroy()
})

describe('candado de archivos', () => {
  it('pública se sirve a anónimos; huérfana también', async () => {
    await request(app).get(`/api/files/test-${SUFFIX}-publica.png`).expect(200)
    await request(app).get(`/api/files/test-${SUFFIX}-huerfana.png`).expect(200)
  })

  it('personalizada: anónimo 401, sin pase 403, admin 200', async () => {
    const url = `/api/files/test-${SUFFIX}-custom.png`
    await request(app).get(url).expect(401)
    const plainCookies = await login(`user-${SUFFIX}@example.com`)
    await request(app).get(url).set('Cookie', plainCookies).expect(403)
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    await request(app).get(url).set('Cookie', adminCookies).expect(200)
  })

  it('con pase se sirve el archivo personalizado', async () => {
    const user = await db('user').where({ email: `user-${SUFFIX}@example.com` }).first()
    const note = await db('note').where({ slug: `personalizado-${SUFFIX}` }).first()
    await db('note_access').insert({ note_id: note.id, user_id: user.id, source: 'grant' })
    const cookies = await login(`user-${SUFFIX}@example.com`)
    await request(app)
      .get(`/api/files/test-${SUFFIX}-custom.png`)
      .set('Cookie', cookies)
      .expect(200)
    await db('note_access').where({ note_id: note.id, user_id: user.id }).del()
  })

  it('privada: anónimo y user 404, admin 200', async () => {
    const url = `/api/files/test-${SUFFIX}-privada.png`
    await request(app).get(url).expect(404)
    const userCookies = await login(`user-${SUFFIX}@example.com`)
    await request(app).get(url).set('Cookie', userCookies).expect(404)
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    await request(app).get(url).set('Cookie', adminCookies).expect(200)
  })

  it('inexistente 404', async () => {
    await request(app).get(`/api/files/test-${SUFFIX}-no-existe.png`).expect(404)
  })
})

describe('gestor de archivos (ADM-13)', () => {
  it('listado: anónimo 401, user 403, admin 200 con in_use y locations', async () => {
    await request(app).get('/api/files').expect(401)
    const userCookies = await login(`user-${SUFFIX}@example.com`)
    await request(app).get('/api/files').set('Cookie', userCookies).expect(403)
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    const res = await request(app).get('/api/files').set('Cookie', adminCookies).expect(200)
    const files = res.body.files as {
      name: string
      url: string
      in_use: boolean
      locations: string[]
    }[]
    const findByUrl = (key: string) =>
      files.find((f) => f.url === `/api/files/test-${SUFFIX}-${key}`)
    expect(findByUrl('publica.png')?.in_use).toBeTruthy()
    expect(findByUrl('publica.png')?.locations).toContain(
      `Imagen · Tema "Tema test-${SUFFIX}-publica.png" · Curso "publico-${SUFFIX}"`,
    )
    expect(findByUrl('custom.png')?.in_use).toBeTruthy()
    expect(findByUrl('privada.png')?.in_use).toBeTruthy()
    expect(findByUrl('huerfana.png')?.in_use).toBeFalsy()
    expect(findByUrl('huerfana.png')?.locations).toEqual([])
    expect(findByUrl('avatar.png')?.in_use).toBeTruthy()
    expect(findByUrl('avatar.png')?.locations).toContain(
      `Foto de perfil de "user-${SUFFIX}"`,
    )
  })

  it('borrar en uso → 200 y desaparece de disco y de la tabla', async () => {
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    const key = `test-${SUFFIX}-publica.png`
    const row = await db('file').where({ storage_key: key }).first()
    await request(app)
      .delete(`/api/files/${row.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookies)
      .expect(200)
    const gone = await db('file').where({ id: row.id }).first()
    expect(gone).toBeUndefined()
    await expect(fs.access(path.join(env.UPLOAD_DIR, key))).rejects.toThrow()
    const section = await db('topic_section')
      .whereRaw('payload LIKE ?', [`%${key}%`])
      .first()
    expect(section).toBeTruthy()
  })

  it('borrar huérfano → 200 y desaparece de disco y de la tabla', async () => {
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    const key = `test-${SUFFIX}-huerfana.png`
    const row = await db('file').where({ storage_key: key }).first()
    expect(row).toBeTruthy()
    await request(app)
      .delete(`/api/files/${row.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookies)
      .expect(200)
    const gone = await db('file').where({ id: row.id }).first()
    expect(gone).toBeUndefined()
    await expect(fs.access(path.join(env.UPLOAD_DIR, key))).rejects.toThrow()
  })

  it('borrar inexistente → 404', async () => {
    const adminCookies = await login(`admin-${SUFFIX}@example.com`)
    await request(app)
      .delete('/api/files/99999999')
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookies)
      .expect(404)
  })
})
