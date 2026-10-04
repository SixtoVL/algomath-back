import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('note_tag', (table) => {
    table
      .integer('note_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('note')
      .onDelete('CASCADE')
    table
      .integer('tag_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('tag')
      .onDelete('CASCADE')
    table.primary(['note_id', 'tag_id'])
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('note_tag')
}
