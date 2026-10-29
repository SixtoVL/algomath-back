import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.raw(
    "ALTER TABLE pdf_overlay MODIFY kind ENUM('HIGHLIGHT','UNDERLINE','STRIKE','COMMENT','DRAW') NOT NULL",
  )
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(
    "ALTER TABLE pdf_overlay MODIFY kind ENUM('HIGHLIGHT','UNDERLINE','STRIKE','COMMENT') NOT NULL",
  )
}
