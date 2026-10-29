import { db } from '../../db/knex.js'

export function storageKeyFromUrl(url: string): string {
  return decodeURIComponent(url.slice('/api/files/'.length))
}

function payloadUrl(payload: unknown): string | null {
  const parsed = typeof payload === 'string' ? (JSON.parse(payload) as Record<string, unknown>) : payload
  const url = (parsed as Record<string, unknown> | null)?.url
  return typeof url === 'string' && url.startsWith('/api/files/') ? url : null
}

export async function currentTopicPdfUrls(topicId: number): Promise<string[]> {
  const keys = new Set<string>()
  const topic = await db('topic').select('topic.pdf_url').where({ id: topicId }).first()
  if (topic?.pdf_url && String(topic.pdf_url).startsWith('/api/files/')) {
    keys.add(storageKeyFromUrl(String(topic.pdf_url)))
  }
  const sections = await db('topic_section')
    .select('topic_section.payload')
    .where({ topic_id: topicId, kind: 'PDF' })
  for (const row of sections as { payload: unknown }[]) {
    const url = payloadUrl(row.payload)
    if (url) keys.add(storageKeyFromUrl(url))
  }
  return [...keys]
}

export async function markTopicPdfOverlaysOutdated(topicId: number): Promise<void> {
  const keys = await currentTopicPdfUrls(topicId)
  if (keys.length === 0) {
    await db('pdf_overlay').where({ topic_id: topicId }).update({ outdated: true })
    return
  }
  await db('pdf_overlay')
    .where({ topic_id: topicId })
    .whereNotIn('pdf_storage_key', keys)
    .update({ outdated: true })
  await db('pdf_overlay')
    .where({ topic_id: topicId })
    .whereIn('pdf_storage_key', keys)
    .update({ outdated: false })
}
