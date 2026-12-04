import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { db } from '../src/db/knex.js'
import { hashPassword } from '../src/shared/passwords.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

const OWN_USER_EMAILS = [
  'admin-test@example.com',
  'nuevo-test@example.com',
  'victima-test@example.com',
  'reset-test@example.com',
  'voluntaria-test@example.com',
  'dispositivos-test@example.com',
  'dispositivos-rot-test@example.com',
  'dispositivos-out-test@example.com',
  'dispositivos-lim-test@example.com',
]

async function createUser(
  email: string,
  password: string,
  roleName: 'ADMIN' | 'USER',
): Promise<number> {
  const existing = await db('user').where({ email }).first()
  if (existing) {
    return existing.id as number
  }
  const role = await db('role').where({ name: roleName }).first()
  const [id] = await db('user').insert({
    email,
    password_hash: await hashPassword(password),
    name: email.split('@')[0],
    role_id: role.id,
    status: 'ACTIVE',
  })
  return id as number
}

beforeAll(async () => {
  const ids = db('user').select('id').whereIn('email', OWN_USER_EMAILS)
  await db('refresh_token').whereIn('user_id', ids).del()
  await db('user').whereIn('email', OWN_USER_EMAILS).del()
  await createUser('admin-test@example.com', 'Admin1234!', 'ADMIN')
})

afterAll(async () => {
  await db('refresh_token').del()
  await db('user').whereIn('email', OWN_USER_EMAILS).del()
  await db.destroy()
})

describe('auth', () => {
  it('flujo completo: admin crea usuario → login temp → change-password → login nueva → me → refresh → logout', async () => {
    const admin = request.agent(app)
    await admin
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'admin-test@example.com', password: 'Admin1234!' })
      .expect(200)

    const created = await admin
      .post('/api/users')
      .set('Origin', ORIGIN)
      .send({ email: 'nuevo-test@example.com', name: 'Nuevo', role: 'USER', plan: 'MONTHLY' })
      .expect(201)
    const tempPassword = created.body.tempPassword as string
    expect(typeof tempPassword).toBe('string')
    expect(tempPassword.length).toBe(10)
    expect(created.body.user.plan).toBe('MONTHLY')
    expect(Boolean(created.body.user.must_change_password)).toBe(true)

    const user = request.agent(app)
    const loginTemp = await user
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'nuevo-test@example.com', password: tempPassword })
      .expect(200)
    expect(loginTemp.body.user.must_change_password).toBeTruthy()

    await user
      .post('/api/auth/change-password')
      .set('Origin', ORIGIN)
      .send({ newPassword: 'MiClave123!' })
      .expect(200)

    const loginNew = await user
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'nuevo-test@example.com', password: 'MiClave123!' })
      .expect(200)
    expect(loginNew.body.user.must_change_password).toBeFalsy()

    const me = await user.get('/api/auth/me').expect(200)
    expect(me.body.user.email).toBe('nuevo-test@example.com')
    expect(me.body.user.must_change_password).toBeFalsy()

    await user.post('/api/auth/refresh').set('Origin', ORIGIN).expect(200)
    await user.post('/api/auth/logout').set('Origin', ORIGIN).expect(200)
    await user.get('/api/auth/me').expect(401)
  })

  it('cambio voluntario exige la contraseña actual: sin ella 400, incorrecta 400, correcta 200', async () => {
    await createUser('voluntaria-test@example.com', 'Original123!', 'USER')
    const user = request.agent(app)
    await user
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'voluntaria-test@example.com', password: 'Original123!' })
      .expect(200)

    const sinActual = await user
      .post('/api/auth/change-password')
      .set('Origin', ORIGIN)
      .send({ newPassword: 'NuevaClave123!' })
      .expect(400)
    expect(sinActual.body.error.code).toBe('VALIDATION_ERROR')

    const incorrecta = await user
      .post('/api/auth/change-password')
      .set('Origin', ORIGIN)
      .send({ newPassword: 'NuevaClave123!', currentPassword: 'Trucha999!' })
      .expect(400)
    expect(incorrecta.body.error.message).toMatch(/actual no es correcta/)

    await user
      .post('/api/auth/change-password')
      .set('Origin', ORIGIN)
      .send({ newPassword: 'NuevaClave123!', currentPassword: 'Original123!' })
      .expect(200)

    await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'voluntaria-test@example.com', password: 'NuevaClave123!' })
      .expect(200)
  })

  it('login con contraseña incorrecta responde 401 sin distinguir el motivo', async () => {
    await createUser('victima-test@example.com', 'Correcta123!', 'USER')
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'victima-test@example.com', password: 'Incorrecta123!' })
      .expect(401)
    expect(res.body.error.code).toBe('UNAUTHENTICATED')
  })

  it('USER no puede crear usuarios (403)', async () => {
    const user = request.agent(app)
    await user
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'victima-test@example.com', password: 'Correcta123!' })
      .expect(200)
    await user
      .post('/api/users')
      .set('Origin', ORIGIN)
      .send({ email: 'otro-test@example.com', name: 'Otro', role: 'USER' })
      .expect(403)
  })

  it('crear usuario con email duplicado responde 409', async () => {
    const admin = request.agent(app)
    await admin
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'admin-test@example.com', password: 'Admin1234!' })
      .expect(200)
    await admin
      .post('/api/users')
      .set('Origin', ORIGIN)
      .send({ email: 'admin-test@example.com', name: 'Dup', role: 'USER' })
      .expect(409)
  })

  it('reset-password genera nueva contraseña temporal y fuerza cambio', async () => {
    const admin = request.agent(app)
    await admin
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'admin-test@example.com', password: 'Admin1234!' })
      .expect(200)

    const created = await admin
      .post('/api/users')
      .set('Origin', ORIGIN)
      .send({ email: 'reset-test@example.com', name: 'Reset', role: 'USER' })
      .expect(201)

    const reset = await admin
      .post(`/api/users/${created.body.user.id}/reset-password`)
      .set('Origin', ORIGIN)
      .expect(200)
    expect(typeof reset.body.tempPassword).toBe('string')
    expect(reset.body.tempPassword.length).toBe(10)
    expect(reset.body.tempPassword).not.toBe(created.body.tempPassword)

    const login = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'reset-test@example.com', password: reset.body.tempPassword })
      .expect(200)
    expect(login.body.user.must_change_password).toBeTruthy()
  })

  it('mutación sin Origin válido responde 403', async () => {
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'x@example.com', password: 'x' })
      .expect(403)
  })

  it('refresh rotado invalida el token anterior', async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'victima-test@example.com', password: 'Correcta123!' })
      .expect(200)

    const firstCookies = login.headers['set-cookie'] as unknown as string[]
    const oldRefresh = firstCookies
      .map((part) => part.split(';')[0])
      .find((part) => part.startsWith('refresh_token='))
    expect(oldRefresh).toBeDefined()

    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', firstCookies)
      .expect(200)

    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', oldRefresh as string)
      .expect(401)
  })

  async function loginDev(email: string, password: string): Promise<string[]> {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email, password })
      .expect(200)
    return res.headers['set-cookie'] as unknown as string[]
  }

  function refreshCookieOf(cookies: string[]): string {
    const found = cookies
      .map((part) => part.split(';')[0])
      .find((part) => part.startsWith('refresh_token='))
    expect(found).toBeDefined()
    return found as string
  }

  function doRefresh(cookies: string[]) {
    return request(app)
      .post('/api/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', cookies)
  }

  it('un tercer login evicta la sesión más antigua: el 1ro falla al refrescar, el 2do y el 3ro siguen vivos', async () => {
    await createUser('dispositivos-test@example.com', 'Clave1234!', 'USER')
    const a = await loginDev('dispositivos-test@example.com', 'Clave1234!')
    const b = await loginDev('dispositivos-test@example.com', 'Clave1234!')
    const c = await loginDev('dispositivos-test@example.com', 'Clave1234!')

    await doRefresh(a).expect(401)
    await doRefresh(b).expect(200)
    await doRefresh(c).expect(200)
  })

  it('rotar el refresh no consume cupo: tras refresh, un segundo dispositivo entra y ambos refrescan', async () => {
    await createUser('dispositivos-rot-test@example.com', 'Clave1234!', 'USER')
    const a = await loginDev('dispositivos-rot-test@example.com', 'Clave1234!')
    const rotated = await doRefresh(a).expect(200)
    const aRotated = rotated.headers['set-cookie'] as unknown as string[]

    const b = await loginDev('dispositivos-rot-test@example.com', 'Clave1234!')

    await doRefresh(aRotated).expect(200)
    await doRefresh(b).expect(200)
  })

  it('logout libera el cupo y no afecta a las otras sesiones', async () => {
    await createUser('dispositivos-out-test@example.com', 'Clave1234!', 'USER')
    const a = await loginDev('dispositivos-out-test@example.com', 'Clave1234!')
    const b = await loginDev('dispositivos-out-test@example.com', 'Clave1234!')

    await request(app)
      .post('/api/auth/logout')
      .set('Origin', ORIGIN)
      .set('Cookie', refreshCookieOf(b))
      .expect(200)

    await doRefresh(a).expect(200)
    const c = await loginDev('dispositivos-out-test@example.com', 'Clave1234!')
    await doRefresh(c).expect(200)
  })

  it('el admin cambia max_devices: con 1, el segundo login evicta al primero; fuera de 1-5 responde 400', async () => {
    await createUser('dispositivos-lim-test@example.com', 'Clave1234!', 'USER')
    const target = await db('user')
      .where({ email: 'dispositivos-lim-test@example.com' })
      .first()

    const admin = request.agent(app)
    await admin
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'admin-test@example.com', password: 'Admin1234!' })
      .expect(200)

    await admin
      .patch(`/api/users/${target.id}`)
      .set('Origin', ORIGIN)
      .send({ max_devices: 1 })
      .expect(200)

    const d1 = await loginDev('dispositivos-lim-test@example.com', 'Clave1234!')
    const d2 = await loginDev('dispositivos-lim-test@example.com', 'Clave1234!')
    await doRefresh(d1).expect(401)
    await doRefresh(d2).expect(200)

    await admin
      .patch(`/api/users/${target.id}`)
      .set('Origin', ORIGIN)
      .send({ max_devices: 0 })
      .expect(400)
    await admin
      .patch(`/api/users/${target.id}`)
      .set('Origin', ORIGIN)
      .send({ max_devices: 6 })
      .expect(400)
  })
})
