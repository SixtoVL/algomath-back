import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('note_revision', (table) => {
    table.increments('id').primary()
    table
      .integer('note_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('note')
      .onDelete('CASCADE')
    table.string('title', 255).notNullable()
    table.text('content_md', 'longtext').notNullable()
    table.integer('created_by').unsigned().nullable().references('id').inTable('user')
    table.timestamp('created_at').defaultTo(knex.fn.now())
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('note_revision')
}
