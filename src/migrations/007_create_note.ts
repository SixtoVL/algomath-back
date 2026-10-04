import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('note', (table) => {
    table.increments('id').primary()
    table
      .integer('subject_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('subject')
    table.integer('topic_id').unsigned().nullable().references('id').inTable('topic')
    table.string('title', 255).notNullable()
    table.string('slug', 255).notNullable().unique()
    table.text('excerpt').nullable()
    table.text('content_md', 'longtext').notNullable()
    table.text('content_html', 'longtext').notNullable()
    table.text('search_text', 'longtext').notNullable()
    table
      .enum('status', ['DRAFT', 'PUBLISHED', 'ARCHIVED'])
      .notNullable()
      .defaultTo('DRAFT')
    table
      .enum('visibility', ['PUBLIC', 'PRIVATE', 'PROTECTED'])
      .notNullable()
      .defaultTo('PRIVATE')
    table.integer('created_by').unsigned().nullable().references('id').inTable('user')
    table.dateTime('published_at').nullable()
    table.timestamps(true, true)
    table.dateTime('deleted_at').nullable()
  })

  await knex.raw('ALTER TABLE note ADD FULLTEXT(title, search_text)')
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('note')
}
