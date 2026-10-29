import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('pdf_overlay', (table) => {
    table.increments('id').primary()
    table
      .integer('user_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('user')
      .onDelete('CASCADE')
    table
      .integer('topic_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('topic')
      .onDelete('CASCADE')
    table.enum('kind', ['HIGHLIGHT', 'UNDERLINE', 'STRIKE', 'COMMENT']).notNullable()
    table.integer('page').unsigned().notNullable()
    table.json('rects').notNullable()
    table.text('text').nullable()
    table.string('pdf_storage_key', 500).notNullable()
    table.boolean('outdated').notNullable().defaultTo(false)
    table.timestamps(true, true)
    table.index(['topic_id', 'user_id', 'pdf_storage_key'], 'pdf_overlay_owner_key')
    table.index(['topic_id', 'pdf_storage_key'], 'pdf_overlay_topic_key')
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('pdf_overlay')
}
