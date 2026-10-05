import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('topic', (table) => {
    table.string('pdf_url', 500).nullable()
    table
      .enum('pdf_source', ['auto', 'manual'])
      .notNullable()
      .defaultTo('auto')
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('topic', (table) => {
    table.dropColumn('pdf_url')
    table.dropColumn('pdf_source')
  })
}
