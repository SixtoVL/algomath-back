import { env } from '../../config/env.js'
import { db } from '../../db/knex.js'
import { renderTopicPdf } from '../../shared/pdf.js'
import type { PdfInput } from '../../shared/pdf.js'
import { LocalStorageProvider } from '../../shared/storage.js'
import { markTopicPdfOverlaysOutdated } from '../overlays/pdfOverlays.js'

const storage = new LocalStorageProvider(env.UPLOAD_DIR)

export interface TopicPdfResult {
  generated: boolean
  reason?: 'parent-not-published' | 'manual-source' | 'empty-content'
  url?: string
}

function pdfFilename(courseSlug: string, topicSlug: string): string {
  return `${courseSlug}--${topicSlug}.pdf`
}

export async function refreshAutoTopicPdf(
  topicId: number,
  userId: number | null,
): Promise<TopicPdfResult> {
  const topic = await db('topic')
    .select(
      'topic.id',
      'topic.title',
      'topic.slug',
      'topic.content_html',
      'topic.pdf_url',
      'topic.pdf_source',
      'topic.note_id',
    )
    .where({ 'topic.id': topicId })
    .first()
  if (!topic) {
    return { generated: false, reason: 'empty-content' }
  }
  const course = await db('note')
    .select('note.id', 'note.slug', 'note.status')
    .where({ 'note.id': topic.note_id })
    .first()
  if (!course || course.status !== 'PUBLISHED') {
    return { generated: false, reason: 'parent-not-published' }
  }
  if (topic.pdf_source === 'manual') {
    return { generated: false, reason: 'manual-source' }
  }
  const html = (topic.content_html ?? '').trim()
  if (!html) {
    return { generated: false, reason: 'empty-content' }
  }

  const input: PdfInput = { title: topic.title, html }
  const buffer = await renderTopicPdf(input)
  const stored = await storage.save(buffer, pdfFilename(course.slug, topic.slug))
  const [fileId] = await db('file').insert({
    uploaded_by: userId,
    original_name: `${topic.slug}.pdf`,
    storage_key: stored.storageKey,
    mime: 'application/pdf',
    size: buffer.length,
  })
  const url = `/api/files/${encodeURIComponent(stored.storageKey)}`

  const previousUrl: string | null = topic.pdf_url ?? null
  await db('topic').where({ id: topicId }).update({ pdf_url: url })
  await markTopicPdfOverlaysOutdated(topicId)

  if (previousUrl && previousUrl.startsWith('/api/files/')) {
    const previousKey = decodeURIComponent(previousUrl.slice('/api/files/'.length))
    const previousFile = await db('file').where({ storage_key: previousKey }).first()
    if (previousFile) {
      await db('file').where({ id: previousFile.id }).del()
      await storage.remove(previousKey).catch(() => undefined)
    }
  }
  void fileId
  return { generated: true, url }
}
