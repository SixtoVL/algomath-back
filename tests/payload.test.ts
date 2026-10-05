import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { env } from '../src/config/env.js'

const ORIGIN = env.CORS_ORIGIN
const app = createApp()

describe('límites de petición', () => {
  it('cuerpo mayor a 10 MB responde 413 con mensaje claro', async () => {
    const big = 'x'.repeat(11 * 1024 * 1024)
    const res = await request(app)
      .post('/api/courses')
      .set('Origin', ORIGIN)
      .send({ title: 'Grande', slug: 'grande', content_md: big })
      .expect(413)
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE')
  })
})
