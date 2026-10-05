import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('note', (table) => {
    table.dropForeign(['subject_id'])
    table.dropForeign(['topic_id'])
    table.dropColumn('subject_id')
    table.dropColumn('topic_id')
  })
  await knex.schema.dropTableIfExists('topic')
  await knex.schema.dropTableIfExists('subject')
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.createTable('subject', (table) => {
    table.increments('id').primary()
    table.string('name', 120).notNullable()
    table.string('slug', 140).notNullable().unique()
    table.text('description').nullable()
    table.string('cover_image', 255).nullable()
    table.enum('status', ['ACTIVE', 'INACTIVE']).notNullable().defaultTo('ACTIVE')
    table.integer('sort_order').notNullable().defaultTo(0)
    table.timestamps(true, true)
    table.dateTime('deleted_at').nullable()
  })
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
  await knex.schema.alterTable('note', (table) => {
    table.integer('subject_id').unsigned().nullable()
    table.integer('topic_id').unsigned().nullable()
  })
}
