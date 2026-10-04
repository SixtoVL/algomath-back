import type { Knex } from 'knex'

export async function seed(knex: Knex): Promise<void> {
  await knex('role')
    .insert([{ name: 'ADMIN' }, { name: 'USER' }])
    .onConflict('name')
    .ignore()
}
