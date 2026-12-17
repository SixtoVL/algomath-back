import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('user_section_answer', (table) => {
    table.increments('id').primary()
    table
      .integer('user_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('user')
      .onDelete('CASCADE')
    table
      .integer('section_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('topic_section')
      .onDelete('CASCADE')
    table.json('payload').notNullable()
    table.timestamps(true, true)
    table.unique(['user_id', 'section_id'])
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('user_section_answer')
}
