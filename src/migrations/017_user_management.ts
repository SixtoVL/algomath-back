import type { Knex } from 'knex'

// Registro directo por admin: se elimina la tabla invitation (ya no hay
// flujo de invitación). El admin crea usuarios desde el panel, se les
// genera una contraseña temporal y deben cambiarla en el primer login
// (must_change_password). El campo plan permite estimar ingresos en el
// dashboard (MONTHLY=$150, SEMESTRAL=$750, ANUAL=$1250).
export async function up(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('invitation')
  await knex.schema.alterTable('user', (table) => {
    table.enum('plan', ['MONTHLY', 'SEMESTRAL', 'ANNUAL']).nullable()
    table.boolean('must_change_password').notNullable().defaultTo(false)
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('user', (table) => {
    table.dropColumn('plan')
    table.dropColumn('must_change_password')
  })
  await knex.schema.createTable('invitation', (table) => {
    table.increments('id').primary()
    table.string('email', 255).notNullable()
    table.string('token_hash', 255).notNullable().unique()
    table
      .integer('role_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('role')
    table.dateTime('expires_at').notNullable()
    table.dateTime('accepted_at').nullable()
    table
      .integer('invited_by')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('user')
    table.timestamp('created_at').defaultTo(knex.fn.now())
  })
}
