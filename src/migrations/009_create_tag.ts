import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('tag', (table) => {
    table.increments('id').primary()
    table.string('name', 80).notNullable().unique()
    table.string('slug', 100).notNullable().unique()
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('tag')
}
