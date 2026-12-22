import type { Client } from 'pg';

import { planMigrations } from './plan-migrations';
import { runMigrations } from './run-migrations';
import { drizzleRc7 } from './testing/drizzle-rc7';
import { migratorDatabase } from './testing/migrator-database';
import { writeMigrations } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

/**
 * The application went back to drizzle-orm 0.45 after 1.0.0-rc.7 had upgraded the migrations table. 0.45 compares
 * timestamps only: a row of a migration that stopped halfway means "applied" to it.
 */
describeDb('drizzle-orm 0.45 on a table with the rc.7 columns [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);
  const run = (client: Client) =>
    runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
  const recorded = async (client: Client): Promise<number> =>
    (await client.query('SELECT 1 FROM drizzle.__drizzle_migrations')).rows.length;

  it('a failed -- drizzle:no-transaction migration leaves no row, and the next run does not pass over it', async () => {
    state.folder = writeMigrations([
      { tag: '0000_a', statements: ['CREATE TABLE a (id integer)'] },
      {
        tag: '0001_b',
        statements: [
          '-- drizzle:no-transaction\nALTER TABLE a ADD COLUMN IF NOT EXISTS n integer',
          'CREATE INDEX CONCURRENTLY b_idx ON later (id)',
        ],
      },
    ]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    await expect(run(client)).rejects.toThrow(/relation "later" does not exist/);
    expect(await recorded(client)).toBe(1);
    await expect(run(client)).rejects.toThrow(/relation "later" does not exist/);
    await client.query('CREATE TABLE later (id integer)');
    await run(client);
    expect(await recorded(client)).toBe(2);
  });

  it('a halfway row left by 1.x: the run and the plan refuse, nothing is applied', async () => {
    state.folder = writeMigrations([{ tag: '0000_a', statements: ['CREATE TABLE a (id integer)'] }]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    await client.query(
      "INSERT INTO drizzle.__drizzle_migrations (hash, created_at, name, applied_at, applied_statements) VALUES ('h', 1, 'half', NULL, '[]')",
    );
    // The run refuses before the hook; the plan's own refusal comes only after it.
    const beforeMigrate = jest.fn();
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log, beforeMigrate }),
    ).rejects.toMatchObject({
      outcome: 'refused',
      reason: 'partially-applied',
      message: expect.stringMatching(/half \(id 1\)/),
    });
    expect(beforeMigrate).not.toHaveBeenCalled();
    await expect(planMigrations(client, { migrationsFolder: state.folder })).rejects.toThrow(
      /stopped halfway/,
    );
    expect((await client.query("SELECT to_regclass('a') AS a")).rows).toEqual([{ a: null }]);
  });

  it('a halfway row with a full row of the same name beside it: applied, not refused', async () => {
    state.folder = writeMigrations([{ tag: '0000_a', statements: ['CREATE TABLE a (id integer)'] }]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    await client.query(
      "INSERT INTO drizzle.__drizzle_migrations (hash, created_at, name, applied_at, applied_statements) VALUES ('h', 1, 'half', NULL, '[]'), ('h', 1, 'half', now(), NULL)",
    );
    await run(client);
    expect((await client.query("SELECT to_regclass('a') AS a")).rows).toEqual([{ a: 'a' }]);
  });
});
