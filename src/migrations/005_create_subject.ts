import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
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
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('subject')
}
