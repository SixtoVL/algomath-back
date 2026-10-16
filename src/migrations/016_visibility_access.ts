import type { Knex } from 'knex'

// Nuevo modelo de visibilidad (2.13): PUBLIC (todo abierto), PRIVATE
// (invisible salvo admin), CUSTOM (página pública + temas con candado).
// PROTECTED/teaser desaparece para siempre. Los pases viven en
// note_access con el mismo shape que el futuro `access` de monetización
// (source='grant'; las compras usarán source='purchase' sin migrar).
export async function up(knex: Knex): Promise<void> {
  await knex.raw(
    "ALTER TABLE `note` MODIFY COLUMN `visibility` ENUM('PUBLIC','PRIVATE','CUSTOM') NOT NULL DEFAULT 'PRIVATE'",
  )
  await knex.schema.createTable('note_access', (table) => {
    table.increments('id').primary()
    table
      .integer('note_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('note')
      .onDelete('CASCADE')
    table
      .integer('user_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('user')
      .onDelete('CASCADE')
    table.string('source', 20).notNullable().defaultTo('grant')
    table.timestamps(true, true)
    table.unique(['note_id', 'user_id'])
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('note_access')
  await knex.raw(
    "ALTER TABLE `note` MODIFY COLUMN `visibility` ENUM('PUBLIC','PRIVATE','PROTECTED') NOT NULL DEFAULT 'PRIVATE'",
  )
}
