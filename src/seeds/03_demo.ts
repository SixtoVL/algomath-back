import type { Knex } from 'knex'

const demoContentMd = `## Presentación

El cálculo estudia el cambio y la acumulación. Este curso recorre sus tres pilares: límites, derivadas e integrales.

## Un ejemplo que lo resume todo

La integral de $x^2$ en el intervalo $[0,1]$:

$$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$$
`

export async function seed(knex: Knex): Promise<void> {
  const existing = await knex('subject').where({ slug: 'calculo' }).first()
  if (existing) {
    return
  }

  const admin = await knex('user').where({ email: process.env.ADMIN_EMAIL }).first()

  const [subjectId] = await knex('subject').insert({
    name: 'Cálculo',
    slug: 'calculo',
    description: 'Límites, derivadas e integrales.',
    status: 'ACTIVE',
    sort_order: 0,
  })

  const [topicId] = await knex('topic').insert({
    subject_id: subjectId,
    parent_id: null,
    name: 'Límites',
    slug: 'limites',
  })

  await knex('note').insert({
    subject_id: subjectId,
    topic_id: topicId,
    title: 'Límites laterales',
    slug: 'limites-laterales',
    excerpt: 'Cuándo un límite existe: los laterales coinciden.',
    content_md: demoContentMd,
    content_html: '<h2>Presentación</h2><p>Contenido de ejemplo del seed.</p>',
    search_text: 'Presentación cálculo cambio acumulación límites derivadas integrales',
    status: 'PUBLISHED',
    visibility: 'PUBLIC',
    created_by: admin?.id ?? null,
    published_at: knex.fn.now(),
  })
}
