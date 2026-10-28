import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.raw(
    "ALTER TABLE topic_section MODIFY kind ENUM('TEXT','IMAGE','VIDEO','PDF','QUIZ','CAROUSEL') NOT NULL",
  )
}

export async function down(knex: Knex): Promise<void> {
  await knex('topic_section').where({ kind: 'CAROUSEL' }).del()
  await knex.raw(
    "ALTER TABLE topic_section MODIFY kind ENUM('TEXT','IMAGE','VIDEO','PDF','QUIZ') NOT NULL",
  )
}
