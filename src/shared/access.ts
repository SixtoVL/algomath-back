import type { Request } from 'express'
import { db } from '../db/knex.js'  
import { createError } from '../middleware/errors.js'

// Matriz de visibilidad (2.13): PUBLIC (página y temario abiertos, temas
// con registro), PRIVATE (invisible salvo admin), CUSTOM (página del curso
// pública + temas con candado: admin o con pase). PROTECTED/teaser no existe.
export type CourseVisibility = 'PUBLIC' | 'PRIVATE' | 'CUSTOM'

export const VISIBILITIES: CourseVisibility[] = ['PUBLIC', 'PRIVATE', 'CUSTOM']

export function isAdmin(req: Request): boolean {
  return req.user?.role === 'ADMIN'
}

export async function hasGrant(noteId: number, userId: number): Promise<boolean> {
  const row = await db('note_access')
    .select('id')
    .where({ note_id: noteId, user_id: userId })
    .first()
  return Boolean(row)
}

export type CourseGate = 'full' | 'marketing' | 'none'

// Página del curso y temario (títulos): PUBLIC y CUSTOM abiertos.
// Solo cursos PUBLISHED y no borrados llegan aquí; el llamador lo filtra.
export async function courseGate(
  note: { id: number; visibility: string },
  req: Request,
): Promise<CourseGate> {
  if (note.visibility === 'PUBLIC') return 'full'
  if (!req.user) return note.visibility === 'CUSTOM' ? 'marketing' : 'none'
  if (isAdmin(req)) return 'full'
  if (note.visibility === 'CUSTOM') {
    return (await hasGrant(note.id, req.user.id)) ? 'full' : 'marketing'
  }
  return 'none'
}

export interface GatedNote {
  id: number
  status: string
  visibility: string
}

// Candado de tema (contenido): PUBLIC exige sesión (cualquiera vale);
// CUSTOM exige pase (o admin); PRIVATE oculta existencia.
// Sin sesión → 401 (ir a login); con sesión sin pase → 403; otro → 404.
export async function assertTopicReadable(
  note: GatedNote | undefined,
  req: Request,
): Promise<void> {
  if (!note || note.status !== 'PUBLISHED') {
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }
  if (note.visibility === 'PUBLIC') {
    if (!req.user) {
      throw createError('Inicia sesión para ver este tema', 401, 'UNAUTHENTICATED')
    }
    return
  }
  if (!req.user) {
    if (note.visibility === 'CUSTOM') {
      throw createError('Inicia sesión para ver este tema', 401, 'UNAUTHENTICATED')
    }
    throw createError('Curso inexistente', 404, 'NOT_FOUND')
  }
  if (isAdmin(req)) return
  if (note.visibility === 'CUSTOM') {
    if (await hasGrant(note.id, req.user.id)) return
    throw createError('Este tema requiere acceso', 403, 'FORBIDDEN')
  }
  throw createError('Curso inexistente', 404, 'NOT_FOUND')
}

function escapeLike(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

type FileVerdict =
  | { kind: 'allow' }
  | { kind: 'login' }
  | { kind: 'grant'; noteId: number }
  | { kind: 'hidden' }

// Candado real de archivos (§2.6): resuelve a qué curso/tema pertenece la
// clave buscando portadas y payloads de secciones. Gana la referencia más
// permisiva (una URL ya pública no se puede "despublicar" por otra vía).
// Sin referencias (huérfano) se sirve como hoy.
export async function fileGate(storageKey: string, req: Request): Promise<FileVerdict> {
  const like = `%${escapeLike(storageKey)}%`
  const covers = await db('note')
    .select('note.id', 'note.status', 'note.visibility')
    .whereRaw('note.cover_image LIKE ? ESCAPE ?', [like, '\\'])
    .whereNull('note.deleted_at')
  const sections = await db('topic_section')
    .select('topic_section.topic_id')
    .whereRaw("topic_section.payload LIKE ? ESCAPE ?", [like, '\\'])
  let noteIds: number[] = []
  if (sections.length > 0) {
    const topicRows = await db('topic')
      .select('topic.note_id')
      .whereIn(
        'topic.id',
        sections.map((row: { topic_id: number }) => row.topic_id),
      )
    noteIds = topicRows.map((row: { note_id: number }) => row.note_id)
  }
  const notes = new Map<number, { id: number; status: string; visibility: string }>()
  for (const row of covers as { id: number; status: string; visibility: string }[]) {
    notes.set(row.id, row)
  }
  if (noteIds.length > 0) {
    const extra = await db('note')
      .select('note.id', 'note.status', 'note.visibility')
      .whereIn('note.id', noteIds)
      .whereNull('note.deleted_at')
    for (const row of extra as { id: number; status: string; visibility: string }[]) {
      notes.set(row.id, row)
    }
  }
  if (notes.size === 0) return { kind: 'allow' }
  if (req.user && isAdmin(req)) return { kind: 'allow' }

  let gated: FileVerdict | null = null
  let hidden = false
  for (const note of notes.values()) {
    if (note.status === 'PUBLISHED' && note.visibility === 'PUBLIC') {
      return { kind: 'allow' }
    }
    if (note.status === 'PUBLISHED' && note.visibility === 'CUSTOM') {
      if (req.user && (isAdmin(req) || (await hasGrant(note.id, req.user.id)))) {
        return { kind: 'allow' }
      }
      if (!gated) {
        gated = req.user ? { kind: 'grant', noteId: note.id } : { kind: 'login' }
      }
    } else {
      hidden = true
    }
  }
  if (hidden) return { kind: 'hidden' }
  return gated ?? { kind: 'allow' }
}

export function assertFileReadable(
  verdict: FileVerdict,
): void {
  if (verdict.kind === 'allow') return
  if (verdict.kind === 'login') {
    throw createError('Inicia sesión para ver este archivo', 401, 'UNAUTHENTICATED')
  }
  if (verdict.kind === 'grant') {
    throw createError('Este archivo requiere acceso', 403, 'FORBIDDEN')
  }
  throw createError('Archivo inexistente', 404, 'NOT_FOUND')
}

const SECTION_KIND_LABELS: Record<string, string> = {
  IMAGE: 'Imagen',
  PDF: 'PDF',
  CAROUSEL: 'Carrusel',
}

export async function fileLocations(storageKey: string): Promise<string[]> {
  const like = `%${escapeLike(storageKey)}%`
  const url = `/api/files/${encodeURIComponent(storageKey)}`
  const locations: string[] = []

  const avatars = await db('user').select('name').where('avatar', url)
  for (const row of avatars as { name: string }[]) {
    locations.push(`Foto de perfil de "${row.name}"`)
  }

  const covers = await db('note')
    .select('note.title')
    .whereRaw('note.cover_image LIKE ? ESCAPE ?', [like, '\\'])
    .whereNull('note.deleted_at')
  for (const row of covers as { title: string }[]) {
    locations.push(`Portada · Curso "${row.title}"`)
  }

  const sections = await db('topic_section')
    .select('topic_section.kind', 'topic_section.topic_id')
    .whereRaw('topic_section.payload LIKE ? ESCAPE ?', [like, '\\'])
  if (sections.length > 0) {
    const topicRows = await db('topic')
      .join('note', 'note.id', 'topic.note_id')
      .select(
        'topic.id as topic_id',
        'topic.title as topic_title',
        'note.title as note_title',
      )
      .whereIn(
        'topic.id',
        sections.map((row: { topic_id: number }) => row.topic_id),
      )
      .whereNull('note.deleted_at')
    const topicById = new Map(
      topicRows.map((row: { topic_id: number; topic_title: string; note_title: string }) => [
        row.topic_id,
        row,
      ]),
    )
    for (const section of sections as { kind: string; topic_id: number }[]) {
      const topic = topicById.get(section.topic_id)
      if (!topic) continue
      const label = SECTION_KIND_LABELS[section.kind] ?? 'Sección'
      locations.push(`${label} · Tema "${topic.topic_title}" · Curso "${topic.note_title}"`)
    }
  }

  const topicPdfs = await db('topic')
    .join('note', 'note.id', 'topic.note_id')
    .select('topic.title as topic_title', 'note.title as note_title')
    .whereRaw('topic.pdf_url LIKE ? ESCAPE ?', [like, '\\'])
    .whereNull('note.deleted_at')
  for (const row of topicPdfs as { topic_title: string; note_title: string }[]) {
    locations.push(`PDF del tema "${row.topic_title}" · Curso "${row.note_title}"`)
  }

  return [...new Set(locations)]
}
