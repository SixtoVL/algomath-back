import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('file', (table) => {
    table.increments('id').primary()
    table.integer('uploaded_by').unsigned().nullable().references('id').inTable('user')
    table.string('original_name', 255).notNullable()
    table.string('storage_key', 255).notNullable().unique()
    table.string('mime', 120).notNullable()
    table.integer('size').unsigned().notNullable()
    table.integer('width').unsigned().nullable()
    table.integer('height').unsigned().nullable()
    table.timestamp('created_at').defaultTo(knex.fn.now())
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('file')
}
