import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('user', (table) => {
    table.string('service_token_hash', 64).nullable().unique()
    table.timestamp('service_token_created_at').nullable()
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('user', (table) => {
    table.dropColumn('service_token_hash')
    table.dropColumn('service_token_created_at')
  })
}
