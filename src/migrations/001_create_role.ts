import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('role', (table) => {
    table.increments('id').primary()
    table.string('name', 20).notNullable().unique()
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('role')
}
