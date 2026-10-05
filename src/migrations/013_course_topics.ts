import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('note', (table) => {
    table
      .enum('level', ['Principiante', 'Intermedio', 'Avanzado'])
      .nullable()
    table.string('duration', 50).nullable()
    table.string('cover_image', 500).nullable()
  })

  await knex.schema.createTable('topic', (table) => {
    table.increments('id').primary()
    table
      .integer('note_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('note')
      .onDelete('CASCADE')
    table.string('title', 255).notNullable()
    table.string('slug', 255).notNullable()
    table.text('excerpt').nullable()
    table.text('content_md', 'longtext').notNullable()
    table.text('content_html', 'longtext').notNullable()
    table.text('search_text', 'longtext').notNullable()
    table.integer('sort_order').notNullable().defaultTo(0)
    table.timestamps(true, true)
    table.unique(['note_id', 'slug'])
  })

  await knex.raw('ALTER TABLE topic ADD FULLTEXT(title, search_text)')
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('topic')
  await knex.schema.alterTable('note', (table) => {
    table.dropColumn('level')
    table.dropColumn('duration')
    table.dropColumn('cover_image')
  })
}
