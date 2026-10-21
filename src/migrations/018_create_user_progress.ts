import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('user_section_progress', (table) => {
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
    table.timestamps(true, true)
    table.unique(['user_id', 'section_id'])
  })

  await knex.schema.createTable('user_topic_progress', (table) => {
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
    table.timestamps(true, true)
    table.unique(['user_id', 'topic_id'])
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('user_topic_progress')
  await knex.schema.dropTableIfExists('user_section_progress')
}
