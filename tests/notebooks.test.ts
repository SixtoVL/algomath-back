import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()
const SUFFIX = `nb${Date.now().toString(36)}`

const OWN_USER_EMAILS = [`alice-${SUFFIX}@example.com`, `bob-${SUFFIX}@example.com`]

const NB_ONE = `nb-one-${SUFFIX}`
const NB_TWO = `nb-two-${SUFFIX}`
const NB_COURSE = `nb-course-${SUFFIX}`
const PAGE_ONE = `page-one-${SUFFIX}`
const PAGE_DUP = `page-dup-${SUFFIX}`

function nap(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function createUser(email: string, roleName: 'USER'): Promise<string[]> {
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

function metaBody(overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString()
  return {
    title: `Cuaderno ${SUFFIX}`,
    course_slug: null,
    course_title: null,
    pinned: false,
    sort_order: 0,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function element(id: string, updated: number, extra: Record<string, unknown> = {}) {
  return { id, type: 'rectangle', updated, version: 1, x: 10, y: 10, width: 40, height: 30, ...extra }
}

function pageBody(overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString()
  return {
    topic_slug: null,
    topic_title: null,
    created_at: now,
    updated_at: now,
    base_version: 0,
    elements: [element('stroke-a', 1000)],
    files: {},
    deleted_ink_ids: [],
    ...overrides,
  }
}

function putMeta(id: string, cookies: string[], body: Record<string, unknown>) {
  return request(app)
    .put(`/api/notebooks/${id}`)
    .set('Origin', ORIGIN)
    .set('Cookie', cookies)
    .send(body)
}

function putPage(notebookId: string, pageId: string, cookies: string[], body: Record<string, unknown>) {
  return request(app)
    .put(`/api/notebooks/${notebookId}/pages/${pageId}`)
    .set('Origin', ORIGIN)
    .set('Cookie', cookies)
    .send(body)
}

function getNotebooks(cookies: string[], since?: string) {
  const req = request(app).get('/api/notebooks').set('Cookie', cookies)
  if (since) req.query({ since })
  return req
}

let aliceCookies: string[]
let bobCookies: string[]

beforeAll(async () => {
  aliceCookies = await createUser(`alice-${SUFFIX}@example.com`, 'USER')
  bobCookies = await createUser(`bob-${SUFFIX}@example.com`, 'USER')
})

afterAll(async () => {
  await db('refresh_token').del()
  await db('user').whereIn('email', OWN_USER_EMAILS).del()
  await db.destroy()
})

describe('sesión y origen', () => {
  it('responde 401 sin sesión en todos los métodos', async () => {
    await request(app).get('/api/notebooks').expect(401)
    await request(app)
      .put(`/api/notebooks/${NB_ONE}`)
      .set('Origin', ORIGIN)
      .send(metaBody())
      .expect(401)
    await request(app)
      .put(`/api/notebooks/${NB_ONE}/pages/${PAGE_ONE}`)
      .set('Origin', ORIGIN)
      .send(pageBody())
      .expect(401)
    await request(app)
      .delete(`/api/notebooks/${NB_ONE}`)
      .set('Origin', ORIGIN)
      .expect(401)
  })

  it('rechaza mutaciones sin Origin válido', async () => {
    await request(app)
      .put(`/api/notebooks/${NB_ONE}`)
      .set('Cookie', aliceCookies)
      .send(metaBody())
      .expect(403)
  })

  it('rechaza un cursor since inválido con 400', async () => {
    await getNotebooks(aliceCookies, 'ayer').expect(400)
  })

  it('con notebooks_enabled apagado todos los métodos responden 403 y se recuperan al activarlo', async () => {
    const email = `carol-${SUFFIX}@example.com`
    OWN_USER_EMAILS.push(email)
    const cookies = await createUser(email, 'USER')
    await db('user').where({ email }).update({ notebooks_enabled: false })

    const denied = await getNotebooks(cookies).expect(403)
    expect(denied.body.error.code).toBe('NOTEBOOKS_DISABLED')
    await request(app)
      .put(`/api/notebooks/${NB_ONE}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send(metaBody())
      .expect(403)
    await request(app)
      .put(`/api/notebooks/${NB_ONE}/pages/${PAGE_ONE}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .send(pageBody())
      .expect(403)
    await request(app)
      .delete(`/api/notebooks/${NB_ONE}`)
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
      .expect(403)

    await db('user').where({ email }).update({ notebooks_enabled: true })
    await getNotebooks(cookies).expect(200)
  })
})

describe('CRUD de cuadernos', () => {
  it('crea, lista y actualiza por upsert', async () => {
    const created = await putMeta(NB_ONE, aliceCookies, metaBody()).expect(200)
    expect(created.body.notebook.id).toBe(NB_ONE)
    expect(created.body.notebook.title).toBe(`Cuaderno ${SUFFIX}`)

    const list = await getNotebooks(aliceCookies).expect(200)
    const found = list.body.notebooks.find((entry: { id: string }) => entry.id === NB_ONE)
    expect(found).toBeTruthy()
    expect(found.pages).toEqual([])
    expect(found.deleted_page_ids).toEqual([])

    await putMeta(NB_ONE, aliceCookies, metaBody({ title: `Renombrado ${SUFFIX}` })).expect(200)
    const after = await getNotebooks(aliceCookies).expect(200)
    const renamed = after.body.notebooks.find((entry: { id: string }) => entry.id === NB_ONE)
    expect(renamed.title).toBe(`Renombrado ${SUFFIX}`)
  })

  it('valida el cuerpo del meta con 400', async () => {
    await putMeta(NB_ONE, aliceCookies, { title: '' }).expect(400)
  })

  it('el mismo course_slug vivo da 409 y tras borrar permite recrear', async () => {
    await putMeta(
      NB_COURSE,
      aliceCookies,
      metaBody({ course_slug: `curso-${SUFFIX}`, course_title: 'Curso' }),
    ).expect(200)

    const clash = await putMeta(
      `nb-course-b-${SUFFIX}`,
      aliceCookies,
      metaBody({ course_slug: `curso-${SUFFIX}`, course_title: 'Curso' }),
    )
    expect(clash.status).toBe(409)
    expect(clash.body.error.code).toBe('CONFLICT')

    await request(app)
      .delete(`/api/notebooks/${NB_COURSE}`)
      .set('Origin', ORIGIN)
      .set('Cookie', aliceCookies)
      .expect(204)

    await putMeta(
      `nb-course-b-${SUFFIX}`,
      aliceCookies,
      metaBody({ course_slug: `curso-${SUFFIX}`, course_title: 'Curso' }),
    ).expect(200)
  })

  it('no permite meta de un cuaderno ajeno ni eliminado', async () => {
    await putMeta(NB_ONE, bobCookies, metaBody({ title: 'Intento ajeno' })).expect(409)
    await request(app)
      .delete(`/api/notebooks/${NB_ONE}`)
      .set('Origin', ORIGIN)
      .set('Cookie', bobCookies)
      .expect(404)
    await getNotebooks(bobCookies).expect(200).then((res) => {
      expect(res.body.notebooks.find((entry: { id: string }) => entry.id === NB_ONE)).toBeUndefined()
    })
  })
})

describe('merge de escenas (fusión por id)', () => {
  it('dos dispositivos que empujan escenas distintas conservan ambos trazos', async () => {
    await putMeta(NB_ONE, aliceCookies, metaBody()).expect(200)

    const first = await putPage(
      NB_ONE,
      PAGE_ONE,
      aliceCookies,
      pageBody({ elements: [element('stroke-a', 1000)] }),
    ).expect(200)
    expect(first.body.page.version).toBe(1)

    const second = await putPage(
      NB_ONE,
      PAGE_ONE,
      aliceCookies,
      pageBody({ elements: [element('stroke-b', 2000)] }),
    ).expect(200)
    expect(second.body.page.version).toBe(2)
    expect(second.body.page.elements.map((entry: { id: string }) => entry.id).sort()).toEqual([
      'stroke-a',
      'stroke-b',
    ])

    const list = await getNotebooks(aliceCookies).expect(200)
    const notebook = list.body.notebooks.find((entry: { id: string }) => entry.id === NB_ONE)
    const page = notebook.pages.find((entry: { id: string }) => entry.id === PAGE_ONE)
    expect(page.elements.map((entry: { id: string }) => entry.id).sort()).toEqual([
      'stroke-a',
      'stroke-b',
    ])
    expect(page.version).toBe(2)
  })

  it('el mismo trazo editado en ambos lados gana el updated más reciente', async () => {
    await putPage(
      NB_ONE,
      PAGE_DUP,
      aliceCookies,
      pageBody({ elements: [element('shared', 5000, { x: 1 })] }),
    ).expect(200)
    const merged = await putPage(
      NB_ONE,
      PAGE_DUP,
      aliceCookies,
      pageBody({ elements: [element('shared', 9000, { x: 2 })] }),
    ).expect(200)
    expect(merged.body.page.elements).toHaveLength(1)
    expect(merged.body.page.elements[0].updated).toBe(9000)
    expect(merged.body.page.elements[0].x).toBe(2)
  })

  it('la tumba de un trazo no resucita aunque otro lado lo empuje vivo', async () => {
    await putPage(
      NB_ONE,
      PAGE_ONE,
      aliceCookies,
      pageBody({ elements: [element('stroke-c', 3000)] }),
    ).expect(200)

    const dead = await putPage(
      NB_ONE,
      PAGE_ONE,
      aliceCookies,
      pageBody({ elements: [], deleted_ink_ids: ['stroke-a', 'stroke-c'] }),
    ).expect(200)
    expect(dead.body.page.elements.map((entry: { id: string }) => entry.id)).toEqual(['stroke-b'])

    const zombie = await putPage(
      NB_ONE,
      PAGE_ONE,
      aliceCookies,
      pageBody({ elements: [element('stroke-a', 99_000)], deleted_ink_ids: [] }),
    ).expect(200)
    const ids = zombie.body.page.elements.map((entry: { id: string }) => entry.id)
    expect(ids).not.toContain('stroke-a')
    expect(zombie.body.page.deleted_ink_ids).toContain('stroke-a')
    expect(ids).toContain('stroke-b')
  })

  it('purga los files que ya no referencia ninguna imagen viva', async () => {
    const withImage = await putPage(
      NB_ONE,
      `page-img-${SUFFIX}`,
      aliceCookies,
      pageBody({
        elements: [element('img-1', 4000, { type: 'image', fileId: 'file-1' })],
        files: { 'file-1': { id: 'file-1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AA', created: 1 } },
      }),
    ).expect(200)
    expect(withImage.body.page.files['file-1']).toBeTruthy()

    const cleared = await putPage(
      NB_ONE,
      `page-img-${SUFFIX}`,
      aliceCookies,
      pageBody({ elements: [], deleted_ink_ids: ['img-1'] }),
    ).expect(200)
    expect(cleared.body.page.files).toEqual({})
  })
})

describe('borrado de páginas y cuadernos', () => {
  it('borrar página la reporta en deleted_page_ids y sale de pages', async () => {
    await putMeta(NB_TWO, aliceCookies, metaBody({ title: `Borrables ${SUFFIX}` })).expect(200)
    await putPage(NB_TWO, `page-del-${SUFFIX}`, aliceCookies, pageBody()).expect(200)

    await request(app)
      .delete(`/api/notebooks/${NB_TWO}/pages/page-del-${SUFFIX}`)
      .set('Origin', ORIGIN)
      .set('Cookie', aliceCookies)
      .expect(204)

    const list = await getNotebooks(aliceCookies).expect(200)
    const notebook = list.body.notebooks.find((entry: { id: string }) => entry.id === NB_TWO)
    expect(notebook.pages.find((entry: { id: string }) => entry.id === PAGE_ONE)).toBeUndefined()
    expect(notebook.deleted_page_ids).toContain(`page-del-${SUFFIX}`)

    await putPage(NB_TWO, `page-del-${SUFFIX}`, aliceCookies, pageBody()).expect(404)
  })

  it('el borrado del cuaderno viaja en deleted con since incremental', async () => {
    await nap(1100)
    const full = await getNotebooks(aliceCookies).expect(200)
    const cursor = full.body.syncedAt as string

    await putMeta(NB_ONE, aliceCookies, metaBody({ title: `Tocado ${SUFFIX}` })).expect(200)
    await request(app)
      .delete(`/api/notebooks/${NB_TWO}`)
      .set('Origin', ORIGIN)
      .set('Cookie', aliceCookies)
      .expect(204)
    await nap(1100)

    const incremental = await getNotebooks(aliceCookies, cursor).expect(200)
    const ids = incremental.body.notebooks.map((entry: { id: string }) => entry.id)
    expect(ids).toContain(NB_ONE)
    expect(ids).not.toContain(NB_TWO)
    expect(incremental.body.deleted).toContain(NB_TWO)
  })
})

describe('PUT /api/notebooks/reorder', () => {
  it('aplica el orden solo a los cuadernos del usuario y acepta ids desconocidos', async () => {
    await putMeta(NB_ONE, aliceCookies, metaBody({ sort_order: 5 })).expect(200)

    const res = await request(app)
      .put('/api/notebooks/reorder')
      .set('Origin', ORIGIN)
      .set('Cookie', aliceCookies)
      .send({ ids: [NB_ONE, 'id-desconocido'] })
      .expect(204)

    expect(res.status).toBe(204)
    const list = await getNotebooks(aliceCookies).expect(200)
    const notebook = list.body.notebooks.find((entry: { id: string }) => entry.id === NB_ONE)
    expect(notebook.sort_order).toBe(0)
  })

  it('valida el cuerpo con 400', async () => {
    await request(app)
      .put('/api/notebooks/reorder')
      .set('Origin', ORIGIN)
      .set('Cookie', aliceCookies)
      .send({ ids: 'nope' })
      .expect(400)
  })
})
