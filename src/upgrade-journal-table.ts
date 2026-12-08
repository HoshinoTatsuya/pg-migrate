import type { Client } from 'pg';

import type { AppliedByName } from './types/applied-by-name.type';

/**
 * The in-place upgrade drizzle-orm 1.x makes of a 0.45 migrations table, with the same statements in one
 * transaction: the `name` and `applied_at` columns (`applied_at` is NULL for the rows written before the
 * upgrade) and the name of every row. Done by pg-migrate under its advisory lock before the first drizzle
 * call, because drizzle upgrades with the list it is given, and pg-migrate gives it one step at a time:
 * the rows of the earlier migrations would match nothing and drizzle would refuse.
 *
 * Returns whether the table was upgraded (a change even when no migration is pending).
 *
 * The change is additive: drizzle-orm 0.45 still reads and writes the upgraded table (it selects and
 * inserts only `id, hash, created_at`), so a rollback of the application keeps working.
 */
export async function upgradeJournalTable(
  client: Client,
  state: AppliedByName,
  log: (line: string) => void,
): Promise<boolean> {
  if (state.journal.state !== 'legacy') {
    return false;
  }
  const table = state.journal.qualified;
  await client.query('BEGIN');
  try {
    await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS "name" text`);
    await client.query(
      `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS "applied_at" timestamp with time zone DEFAULT now()`,
    );
    for (const { id, name } of state.upgrade) {
      await client.query(`UPDATE ${table} SET "name" = $1, "applied_at" = NULL WHERE "id" = $2`, [name, id]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
  log(
    `migrations table ${table} upgraded to the drizzle-orm 1.x shape (name, applied_at): ${state.upgrade.length} row(s) named`,
  );
  return true;
}
