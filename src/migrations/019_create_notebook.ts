import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('notebook', (table) => {
    table.string('id', 64).primary()
    table
      .integer('user_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('user')
      .onDelete('CASCADE')
    table.string('title', 191).notNullable()
    table.string('course_slug', 191).nullable()
    table.string('course_title', 191).nullable()
    table.boolean('pinned').notNullable().defaultTo(false)
    table.integer('sort_order').notNullable().defaultTo(0)
    table.timestamp('deleted_at').nullable()
    table.timestamps(true, true)
    table.unique(['user_id', 'course_slug'])
  })

  await knex.schema.createTable('notebook_page', (table) => {
    table.string('id', 64).primary()
    table
      .string('notebook_id', 64)
      .notNullable()
      .references('id')
      .inTable('notebook')
      .onDelete('CASCADE')
    table.string('topic_slug', 191).nullable()
    table.string('topic_title', 191).nullable()
    table.json('body').notNullable()
    table.integer('version').notNullable().defaultTo(0)
    table.json('deleted_ink_ids').notNullable()
    table.timestamp('deleted_at').nullable()
    table.timestamps(true, true)
    table.index(['notebook_id', 'deleted_at'])
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('notebook_page')
  await knex.schema.dropTableIfExists('notebook')
}
