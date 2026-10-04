import { Router } from 'express'
import type { Request, Response } from 'express'
import { db } from '../../db/knex.js'
import { createError } from '../../middleware/errors.js'

interface TopicRow {
  id: number
  subject_id: number
  parent_id: number | null
  name: string
  slug: string
}

interface TopicNode {
  id: number
  name: string
  slug: string
  children: TopicNode[]
}

function buildTree(rows: TopicRow[]): TopicNode[] {
  const byId = new Map<number, TopicNode>()
  const roots: TopicNode[] = []
  for (const row of rows) {
    byId.set(row.id, { id: row.id, name: row.name, slug: row.slug, children: [] })
  }
  for (const row of rows) {
    const node = byId.get(row.id)
    if (!node) continue
    if (row.parent_id && byId.has(row.parent_id)) {
      byId.get(row.parent_id)?.children.push(node)
    } else {
      roots.push(node)
    }
  }
  return roots
}

export const subjectsRouter = Router()

subjectsRouter.get('/', async (_req: Request, res: Response) => {
  const subjects = await db('subject')
    .select('id', 'name', 'slug', 'description', 'cover_image')
    .where({ status: 'ACTIVE' })
    .whereNull('deleted_at')
    .orderBy('sort_order', 'asc')
  res.json({ subjects })
})

subjectsRouter.get('/:slug', async (req: Request, res: Response) => {
  const subject = await db('subject')
    .select('id', 'name', 'slug', 'description', 'cover_image')
    .where({ slug: req.params.slug, status: 'ACTIVE' })
    .whereNull('deleted_at')
    .first()
  if (!subject) {
    throw createError('Materia inexistente', 404, 'NOT_FOUND')
  }
  const topics = await db<TopicRow>('topic')
    .select('id', 'subject_id', 'parent_id', 'name', 'slug')
    .where({ subject_id: subject.id })
    .orderBy('id', 'asc')
  res.json({ subject, topics: buildTree(topics) })
})
