import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('topic', (table) => {
    table.increments('id').primary()
    table
      .integer('subject_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('subject')
      .onDelete('CASCADE')
    table.integer('parent_id').unsigned().nullable().references('id').inTable('topic')
    table.string('name', 120).notNullable()
    table.string('slug', 140).notNullable()
    table.unique(['subject_id', 'slug'])
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('topic')
}
