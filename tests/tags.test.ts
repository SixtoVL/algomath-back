import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { db } from '../src/db/knex.js'

const app = createApp()
const SUFFIX = 'tags'

async function ensureTag(name: string, slug: string): Promise<number> {
  const existing = await db('tag').where({ slug }).first()
  if (existing) return existing.id as number
  const [id] = await db('tag').insert({ name, slug })
  return id as number
}

beforeAll(async () => {
  await db('note').where('slug', 'like', `%-%${SUFFIX}`).del()
  await db('tag').where('slug', 'like', `%-%${SUFFIX}`).del()

  const [publicId] = await db('note').insert({
    title: `Curso publico ${SUFFIX}`,
    slug: `curso-publico-${SUFFIX}`,
    content_md: '# Intro',
    content_html: '<h1>Intro</h1>',
    search_text: 'intro',
    status: 'PUBLISHED',
    visibility: 'PUBLIC',
    published_at: new Date(),
  })
  const [draftId] = await db('note').insert({
    title: `Curso borrador ${SUFFIX}`,
    slug: `curso-borrador-${SUFFIX}`,
    content_md: '# Borrador',
    content_html: '<h1>Borrador</h1>',
    search_text: 'borrador',
    status: 'DRAFT',
    visibility: 'PRIVATE',
  })
  const publicTag = await ensureTag(`Publica ${SUFFIX}`, `publica-${SUFFIX}`)
  const draftTag = await ensureTag(`Borrador ${SUFFIX}`, `borrador-${SUFFIX}`)
  await db('note_tag').insert([
    { note_id: publicId, tag_id: publicTag },
    { note_id: draftId, tag_id: draftTag },
  ])
})

afterAll(async () => {
  const notes = await db('note').select('id').where('slug', 'like', `%-%${SUFFIX}`)
  const ids = notes.map((row: { id: number }) => row.id)
  if (ids.length > 0) {
    await db('note_tag').whereIn('note_id', ids).del()
    await db('note').whereIn('id', ids).del()
  }
  await db('tag').where('slug', 'like', `%-%${SUFFIX}`).del()
  await db.destroy()
})

describe('GET /api/tags', () => {
  it('lista solo tags con curso visible, ordenados por nombre', async () => {
    const res = await request(app).get('/api/tags').expect(200)
    expect(Array.isArray(res.body.tags)).toBe(true)
    const slugs = res.body.tags.map((t: { slug: string }) => t.slug)
    expect(slugs).toContain(`publica-${SUFFIX}`)
    expect(slugs).not.toContain(`borrador-${SUFFIX}`)
    const names = res.body.tags.map((t: { name: string }) => t.name)
    expect([...names].sort((a, b) => a.localeCompare(b))).toEqual(names)
  })
})
