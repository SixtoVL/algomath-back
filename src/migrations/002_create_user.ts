import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('user', (table) => {
    table.increments('id').primary()
    table.string('email', 255).notNullable().unique()
    table.string('password_hash', 255).notNullable()
    table.string('name', 120).notNullable()
    table.string('avatar', 255).nullable()
    table.integer('role_id').unsigned().notNullable().references('id').inTable('role')
    table.enum('status', ['ACTIVE', 'DISABLED']).notNullable().defaultTo('ACTIVE')
    table.timestamps(true, true)
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('user')
}
