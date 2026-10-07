import type { Knex } from 'knex'

const demoContentMd = `## Presentación

El cálculo estudia el cambio y la acumulación. Este curso recorre sus tres pilares: límites, derivadas e integrales.

## Un ejemplo que lo resume todo

La integral de $x^2$ en el intervalo $[0,1]$:

$$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$$
`

export async function seed(knex: Knex): Promise<void> {
  const admin = await knex('user').where({ email: process.env.ADMIN_EMAIL }).first()

  const demoRow = {
    title: 'Límites laterales',
    excerpt: 'Cuándo un límite existe: los laterales coinciden.',
    level: 'Intermedio',
    duration: '2 h',
    cover_image: null,
    content_md: demoContentMd,
    content_html: '<h2>Presentación</h2><p>Contenido de ejemplo del seed.</p>',
    search_text: 'Presentación cálculo cambio acumulación límites derivadas integrales',
    status: 'PUBLISHED',
    visibility: 'PUBLIC',
    published_at: knex.fn.now(),
  }

  const note = await knex('note').where({ slug: 'limites-laterales' }).first()
  let noteId: number
  if (!note) {
    const [id] = await knex('note').insert({
      ...demoRow,
      slug: 'limites-laterales',
      created_by: admin?.id ?? null,
    })
    noteId = id as number
  } else {
    noteId = note.id as number
    await knex('note').where({ id: noteId }).update(demoRow)
  }

  const demoTopics = [
    {
      title: 'Definición formal',
      slug: 'definicion-formal',
      excerpt: 'Épsilon y delta sin miedo.',
      content_md: '$$\\lim_{x \\to a} f(x) = L$$\n\nEl límite existe cuando los laterales coinciden.',
      content_html: '<p>$$\\lim_{x \\to a} f(x) = L$$</p><p>El límite existe cuando los laterales coinciden.</p>',
      search_text: 'definición formal epsilon delta',
    },
    {
      title: 'Límites laterales',
      slug: 'laterales',
      excerpt: 'Por izquierda y por derecha.',
      content_md: '$$\\lim_{x \\to a^-} f(x)$$\n\nPor izquierda y por derecha.',
      content_html: '<p>$$\\lim_{x \\to a^-} f(x)$$</p><p>Por izquierda y por derecha.</p>',
      search_text: 'límites laterales izquierda derecha',
    },
  ]
  for (const [position, topic] of demoTopics.entries()) {
    const exists = await knex('topic')
      .where({ note_id: noteId, slug: topic.slug })
      .first()
    if (!exists) {
      await knex('topic').insert({ ...topic, note_id: noteId, sort_order: position })
    } else {
      await knex('topic').where({ id: exists.id }).update({ ...topic, sort_order: position })
    }
  }

  let tag = await knex('tag').where({ slug: 'calculo' }).first()
  if (!tag) {
    const [id] = await knex('tag').insert({ name: 'Cálculo', slug: 'calculo' })
    tag = { id }
  }
  const existingLink = await knex('note_tag')
    .where({ note_id: noteId, tag_id: tag.id })
    .first()
  if (!existingLink) {
    await knex('note_tag').insert({ note_id: noteId, tag_id: tag.id })
  }
}
