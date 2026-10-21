import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'
import { LocalStorageProvider } from '../src/shared/storage.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const USER_EMAIL = 'p-user-test@example.com'

const PNG_BUFFER = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64),
])

async function createUser(email: string, password: string, roleName: 'ADMIN' | 'USER') {
  const role = await db('role').where({ name: roleName }).first()
  await db('user').insert({
    email,
    password_hash: await hashPassword(password),
    name: 'Perfil Test',
    role_id: role.id,
    plan: 'MONTHLY',
    status: 'ACTIVE',
  })
}

const uploadedKeys: string[] = []

async function userAgent() {
  const agent = request.agent(app)
  await agent
    .post('/api/auth/login')
    .set('Origin', ORIGIN)
    .send({ email: USER_EMAIL, password: 'Perfil123!' })
    .expect(200)
  return agent
}

beforeAll(async () => {
  await createUser(USER_EMAIL, 'Perfil123!', 'USER')
})

afterAll(async () => {
  for (const key of uploadedKeys) {
    await db('file').where({ storage_key: key }).del().catch(() => undefined)
    await new LocalStorageProvider(env.UPLOAD_DIR).remove(key).catch(() => undefined)
  }
  await db('refresh_token').del()
  await db('user').where({ email: USER_EMAIL }).del()
  await db.destroy()
})

function keyFromUrl(url: string): string {
  return decodeURIComponent(url.replace('/api/files/', ''))
}

describe('perfil propio', () => {
  it('GET /api/auth/me incluye plan, status y created_at', async () => {
    const agent = await userAgent()
    const me = await agent.get('/api/auth/me').expect(200)
    expect(me.body.user.plan).toBe('MONTHLY')
    expect(me.body.user.status).toBe('ACTIVE')
    expect(me.body.user.created_at).toBeTruthy()
  })

  it('sube avatar como USER (no admin) y /me lo refleja', async () => {
    const agent = await userAgent()
    const res = await agent
      .post('/api/users/me/avatar')
      .set('Origin', ORIGIN)
      .attach('file', PNG_BUFFER, { filename: 'avatar.png', contentType: 'image/png' })
      .expect(201)
    expect(res.body.url).toMatch(/^\/api\/files\//)
    uploadedKeys.push(keyFromUrl(res.body.url))

    const me = await agent.get('/api/auth/me').expect(200)
    expect(me.body.user.avatar).toBe(res.body.url)

    const file = await request(app).get(res.body.url).expect(200)
    expect(file.headers['content-type']).toContain('image/png')
  })

  it('rechaza tipo de imagen no permitido (415)', async () => {
    const agent = await userAgent()
    await agent
      .post('/api/users/me/avatar')
      .set('Origin', ORIGIN)
      .attach('file', Buffer.from('<svg/>'), {
        filename: 'avatar.svg',
        contentType: 'image/svg+xml',
      })
      .expect(415)
  })

  it('rechaza la subida sin archivo (400)', async () => {
    const agent = await userAgent()
    await agent
      .post('/api/users/me/avatar')
      .set('Origin', ORIGIN)
      .expect(400)
  })

  it('PATCH /api/users/me con avatar null vacía la foto y borra el archivo', async () => {
    const agent = await userAgent()
    const upload = await agent
      .post('/api/users/me/avatar')
      .set('Origin', ORIGIN)
      .attach('file', PNG_BUFFER, { filename: 'avatar.png', contentType: 'image/png' })
      .expect(201)
    const key = keyFromUrl(upload.body.url as string)
    uploadedKeys.push(key)

    await agent
      .patch('/api/users/me')
      .set('Origin', ORIGIN)
      .send({ avatar: null })
      .expect(200)

    const me = await agent.get('/api/auth/me').expect(200)
    expect(me.body.user.avatar).toBeNull()
    const row = await db('file').where({ storage_key: key }).first()
    expect(row).toBeUndefined()
  })

  it('USER no puede listar usuarios (403)', async () => {
    const agent = await userAgent()
    await agent.get('/api/users').set('Origin', ORIGIN).expect(403)
  })
})
