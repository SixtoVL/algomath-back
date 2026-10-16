import type { Knex } from 'knex'

// Secciones ordenadas por tema (SEC): cada fila es un bloque con su tipo.
// TEXT guarda markdown + html derivado (mismo pipeline sanitizado);
// IMAGE/VIDEO/PDF guardan url (+ caption/título); QUIZ guarda preguntas.
// topic.content_html/search_text se mantienen como derivados del conjunto.
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('topic_section', (table) => {
    table.increments('id').primary()
    table
      .integer('topic_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('topic')
      .onDelete('CASCADE')
    table.enum('kind', ['TEXT', 'IMAGE', 'VIDEO', 'PDF', 'QUIZ']).notNullable()
    table.json('payload').notNullable()
    table.integer('sort_order').notNullable().defaultTo(0)
    table.timestamps(true, true)
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('topic_section')
}
