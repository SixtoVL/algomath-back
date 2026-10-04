import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('refresh_token', (table) => {
    table.increments('id').primary()
    table
      .integer('user_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('user')
      .onDelete('CASCADE')
    table.string('token_hash', 255).notNullable().unique()
    table.dateTime('expires_at').notNullable()
    table.dateTime('revoked_at').nullable()
    table.string('user_agent', 255).nullable()
    table.string('ip', 45).nullable()
    table.timestamp('created_at').defaultTo(knex.fn.now())
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('refresh_token')
}
