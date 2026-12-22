import type { Client } from 'pg';

import { runMigrations } from './run-migrations';
import { migratorDatabase } from './testing/migrator-database';
import { writeMigrations } from './testing/test-database';

/**
 * drizzle-orm 1.0.0-rc.7 applies every migration in its own transaction, rc.6 all of them in one. rc.7 is not on
 * npm yet, so its `migrate` is stood in for by rc.6's own, called once per migration, after rc.7's upgrade of the
 * migrations table, which is a transaction of its own.
 */
jest.mock('drizzle-orm/pg-core', () => {
  const actual = jest.requireActual<Record<string, unknown>>('drizzle-orm/pg-core');
  const { sql } = jest.requireActual<typeof import('drizzle-orm')>('drizzle-orm');
  type Db = {
    execute(query: unknown): Promise<unknown>;
    transaction(body: (tx: Db) => Promise<unknown>): Promise<unknown>;
  };
  const migrate = actual.migrate as (list: unknown[], db: Db, config: unknown) => Promise<void>;
  return {
    ...actual,
    migrate: async (list: unknown[], db: Db, config: unknown): Promise<void> => {
      await migrate([], db, config);
      const found = (await db.execute(
        sql`SELECT 1 FROM pg_attribute WHERE attrelid = 'drizzle.__drizzle_migrations'::regclass AND attname = 'applied_statements'`,
      )) as { rows: unknown[] };
      if (found.rows.length === 0) {
        await db.transaction((tx) =>
          tx.execute(sql`ALTER TABLE drizzle.__drizzle_migrations ADD COLUMN applied_statements text`),
        );
      }
      for (const migration of list) {
        await migrate([migration], db, config);
      }
    },
  };
});

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

describeDb(
  'drizzle-orm 1.x with a transaction per migration: a step is still all or nothing [needs PG_TEST_URL]',
  () => {
    const { state, log, connect } = migratorDatabase(adminUrl);
    const found = async (client: Client, relation: string): Promise<boolean> =>
      (await client.query('SELECT to_regclass($1) IS NOT NULL AS found', [relation])).rows[0].found;

    it('the second migration of a step fails: the first is rolled back too, as the error says', async () => {
      state.folder = writeMigrations([
        { tag: 'a', statements: ['CREATE TABLE a (id integer)'] },
        { tag: 'b', statements: ['CREATE TABLE b (id integer)', 'SELECT 1 / 0'] },
      ]);
      const client = await connect();
      await expect(
        runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }),
      ).rejects.toThrow(/all of them rolled back/);
      expect(await found(client, 'public.a')).toBe(false);
    });

    it('nothing fails: both are applied and recorded', async () => {
      state.folder = writeMigrations([
        { tag: 'a', statements: ['CREATE TABLE a (id integer)'] },
        { tag: 'b', statements: ['CREATE TABLE b (id integer)'] },
      ]);
      const client = await connect();
      await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
      expect(await found(client, 'public.b')).toBe(true);
      expect((await client.query('SELECT 1 FROM drizzle.__drizzle_migrations')).rows).toHaveLength(2);
    });

    // SET TRANSACTION fails when the step's transaction is a savepoint, or when anything runs in it before the first
    // migration; so does the new enum value on Postgres 17 and later. Before 17 the server refuses a new value of an
    // enum in the transaction that added it even when the type was created there.
    it('SET TRANSACTION as the first statement, then a new value of an enum created in the same step', async () => {
      state.folder = writeMigrations([
        {
          tag: 'a',
          statements: [
            'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE',
            "CREATE TYPE mood AS ENUM ('a')",
            'CREATE TABLE t (m mood)',
          ],
        },
        { tag: 'b', statements: ["ALTER TYPE mood ADD VALUE 'b'"] },
        { tag: 'c', statements: ["ALTER TABLE t ALTER COLUMN m SET DEFAULT 'b'"] },
      ]);
      const client = await connect();
      const { rows } = await client.query('SHOW server_version_num');
      const run = runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
      if (Number(rows[0].server_version_num) < 170_000) {
        await expect(run).rejects.toThrow(/unsafe use of new value "b"/);
        expect(await found(client, 'public.t')).toBe(false);
        return;
      }
      expect((await run).steps.map((step) => step.tags.length)).toEqual([3]);
      expect((await client.query('INSERT INTO t DEFAULT VALUES RETURNING m')).rows).toEqual([{ m: 'b' }]);
    });

    it('a new value of an enum that already exists, used by a later migration: transactionPerMigration applies it', async () => {
      state.folder = writeMigrations([
        { tag: 'b', statements: ["ALTER TYPE mood ADD VALUE 'b'"] },
        { tag: 'c', statements: ["ALTER TABLE t ALTER COLUMN m SET DEFAULT 'b'"] },
      ]);
      const client = await connect();
      await client.query("CREATE TYPE mood AS ENUM ('a')");
      await client.query('CREATE TABLE t (m mood)');
      const options = { lockKey: 'k', migrationsFolder: state.folder, log };
      const labels = async () =>
        (await client.query('SELECT unnest(enum_range(NULL::mood))::text AS l')).rows;
      await expect(runMigrations(client, options)).rejects.toThrow(/unsafe use of new value "b"/);
      expect(await labels()).toEqual([{ l: 'a' }]);
      const report = await runMigrations(client, { ...options, transactionPerMigration: true });
      expect(report.steps.map((step) => step.tags.length)).toEqual([1, 1]);
      expect((await client.query('INSERT INTO t DEFAULT VALUES RETURNING m')).rows).toEqual([{ m: 'b' }]);
    });

    it('a file with its own COMMIT in the step: the migration that fails after it is still rolled back as a whole', async () => {
      state.folder = writeMigrations([
        { tag: 'a', statements: ['CREATE TABLE a (id integer)', 'COMMIT'] },
        { tag: 'b', statements: ['CREATE TABLE b (id integer)', 'SELECT 1 / 0'] },
      ]);
      const client = await connect();
      await expect(
        runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }),
      ).rejects.toThrow(/ends the transaction itself/);
      expect(await found(client, 'public.a')).toBe(true);
      expect(await found(client, 'public.b')).toBe(false);
    });

    it('a lock_timeout repeat of the step starts in a clean session', async () => {
      state.folder = writeMigrations([
        { tag: 'a', statements: ['CREATE TABLE a (id integer)'] },
        { tag: 'b', statements: ['ALTER TABLE busy ADD COLUMN n text'] },
      ]);
      const client = await connect();
      const holder = await connect();
      await holder.query('CREATE TABLE busy (id integer)');
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE busy');
      const report = await runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: state.folder,
        lockTimeoutMs: 200,
        lockTimeoutRetry: { attempts: 2, backoffMs: 300 },
        log: (line) => {
          log(line);
          if (line.includes('repeating in')) {
            void holder.query('COMMIT');
          }
        },
      });
      expect(state.lines).toContainEqual(expect.stringMatching(/rolled back entirely, repeating in/));
      expect(report.steps.map((step) => step.tags.length)).toEqual([2]);
      expect(await found(client, 'public.a')).toBe(true);
    });
  },
);
