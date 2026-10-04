import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('invitation', (table) => {
    table.increments('id').primary()
    table.string('email', 255).notNullable()
    table.string('token_hash', 255).notNullable().unique()
    table.integer('role_id').unsigned().notNullable().references('id').inTable('role')
    table.dateTime('expires_at').notNullable()
    table.dateTime('accepted_at').nullable()
    table.integer('invited_by').unsigned().nullable().references('id').inTable('user')
    table.timestamp('created_at').defaultTo(knex.fn.now())
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('invitation')
}
