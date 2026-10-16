import { Router } from 'express'
import type { Request, Response } from 'express'
import { db } from '../../db/knex.js'

export const tagsRouter = Router()

// Etiquetas públicas: solo las que tienen al menos un curso visible
// (PUBLISHED + PUBLIC/CUSTOM + no borrado). Sin paginación: el vocabulario es pequeño.
tagsRouter.get('/', async (_req: Request, res: Response) => {
  const tags = await db('tag')
    .select('tag.name', 'tag.slug')
    .join('note_tag', 'note_tag.tag_id', 'tag.id')
    .join('note', 'note.id', 'note_tag.note_id')
    .where({ 'note.status': 'PUBLISHED' })
    .whereIn('note.visibility', ['PUBLIC', 'CUSTOM'])
    .whereNull('note.deleted_at')
    .groupBy('tag.id', 'tag.name', 'tag.slug')
    .orderBy('tag.name', 'asc')
  return res.json({ tags })
})
