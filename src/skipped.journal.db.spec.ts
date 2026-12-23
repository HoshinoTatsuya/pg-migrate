import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { Client } from 'pg';
import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { runMigrations } from './run-migrations';
import { migratorDatabase } from './testing/migrator-database';
import { removeFolder, writeMigrations } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const BASE = 1_700_000_000_000;
const TABLE = { tag: '0000_t', when: BASE, statements: ['CREATE TABLE big (id integer, name text)'] };
const CIC = {
  tag: '0001_idx',
  when: BASE + 1000,
  statements: [
    `${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS big_name_idx ON big (name)`,
  ],
};
const A = { tag: '0000_a', when: BASE, statements: ['CREATE TABLE a (id integer)'] };
const B = { tag: '0001_b', when: BASE + 1000, statements: ['CREATE TABLE b (id integer)'] };
const C = { tag: '0002_c', when: BASE + 2000, statements: ['CREATE TABLE c (id integer)'] };
/** The call passed where a refusal was expected: the check below fails on the text of this error. */
const passed = (): Error => new Error('a refusal was expected, but the call passed');

/**
 * drizzle-orm 0.45 only (a drizzle-kit 0.x folder; the run of jest.config.js): drizzle applies a
 * migration only if its `when` is newer than the last journal entry, so a migration from a branch merged
 * after a newer one is skipped silently on every 0.45 deploy, and steps that slice the journal must keep the
 * timestamps ordered. The drizzle-orm 1.x counterparts (applied out of order instead) are in
 * out-of-order.folders.db.spec.ts.
 */
describeDb('drizzle-orm 0.45: migrations drizzle would skip [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);

  const exists = async (client: Client, name: string): Promise<boolean> =>
    (await client.query('SELECT to_regclass($1) AS t', [name])).rows[0].t !== null;
  const tables = async (client: Client): Promise<string[]> =>
    (
      await client.query(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('a','b','c') ORDER BY 1",
      )
    ).rows.map((row) => row.tablename);
  const advisoryLocks = async (client: Client): Promise<number> =>
    Number(
      (
        await client.query(
          "SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        )
      ).rows[0].n,
    );

  it('timestamps out of order when splitting into steps: a refusal before any changes', async () => {
    state.folder = writeMigrations([
      TABLE,
      CIC,
      // Newer than the marked one in journal order, but with an older timestamp: the drizzle step would skip it.
      { tag: '0002_col', when: BASE + 500, statements: ['ALTER TABLE big ADD COLUMN note text'] },
    ]);
    const client = await connect();
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }),
    ).rejects.toThrow('migration timestamps out of order: 0002_col');
    expect(await exists(client, 'big')).toBe(false);
  });

  it('beforeMigrate wrote the journal so that a migration became skipped: refused by the check AFTER the hook', async () => {
    const first = { tag: '0000_a', when: BASE, statements: ['CREATE TABLE a (x integer)'] };
    const second = { tag: '0001_b', when: BASE + 1000, statements: ['CREATE TABLE b (x integer)'] };
    state.folder = writeMigrations([first, second]);
    const files = readMigrationFiles({ migrationsFolder: state.folder });
    const client = await connect();
    const failure = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      // A baseline adoption that wrongly marked the second one as applied and not the first.
      beforeMigrate: async (session) => {
        await session.query('CREATE SCHEMA IF NOT EXISTS drizzle');
        await session.query(
          'CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)',
        );
        await session.query('INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)', [
          files[1]?.hash,
          BASE + 1000,
        ]);
      },
    }).catch((error: unknown) => error as Error);
    expect((failure as Error).message).toContain('migrations 0000_a');
    expect(await exists(client, 'a')).toBe(false);
  });

  it('an edited applied one and a skipped one together: the refusal names only the skipped one, the line only the edited one', async () => {
    const first = { tag: '0000_a', when: BASE, statements: ['CREATE TABLE a (x integer)'] };
    const third = { tag: '0002_c', when: BASE + 2000, statements: ['CREATE TABLE c (x integer)'] };
    state.folder = writeMigrations([first, third]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    // Nothing was edited: not a single line about edited ones.
    expect(state.lines.some((line) => line.includes('were edited'))).toBe(false);
    state.folder = writeMigrations([
      { ...first, statements: ['CREATE TABLE a (x integer, y integer)'] },
      { tag: '0001_b', when: BASE + 1000, statements: ['CREATE TABLE b (x integer)'] },
      third,
    ]);
    const failure = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).catch(
      (error: unknown) => error as Error,
    );
    expect((failure as Error).message).toMatch(/^migrations 0001_b \(when \d+\) are older than the last/);
    expect((failure as Error).message).not.toContain('0000_a');
    const edited = state.lines.filter((line) => line.includes('were edited'));
    expect(edited).toHaveLength(1);
    expect(edited[0]).toContain('0000_a');
    expect(edited[0]).not.toContain('0001_b');
  });

  it('a new migration with the same when timestamp as an applied one is refused as skipped, not as "edited"', async () => {
    const FIRST = { tag: '0000_a', when: BASE, statements: ['CREATE TABLE a (x integer)'] };
    state.folder = writeMigrations([FIRST]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    state.folder = writeMigrations([
      FIRST,
      { tag: '0001_b', when: BASE, statements: ['CREATE TABLE b (x integer)'] },
    ]);
    const failure = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).then(
      passed,
      (error: unknown) => error as Error,
    );
    expect(failure.message).toContain('0001_b');
    expect(failure.message).toContain('drizzle-orm 0.45 would skip them silently on every deploy');
    // Not "forever": the first deploy after an upgrade to 1.x applies such a migration, out of order.
    expect(failure.message).toContain(
      'the first deploy after an upgrade to drizzle-orm 1.x would apply them out of order',
    );
    // Twin: the same file with an edited text is a log line, not a refusal.
    state.folder = writeMigrations([{ ...FIRST, statements: ['CREATE TABLE a (x integer, y text)'] }]);
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    expect(state.lines.some((line) => line.includes('edited after being applied: 0000_a'))).toBe(true);
  });

  it('a timestamp older than the applied one and absent from the journal: refusal before changes, the lock released', async () => {
    state.folder = writeMigrations([A, C]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    removeFolder(state.folder);
    // The branch with B was merged after C: B's timestamp is older than the last applied one (C).
    state.folder = writeMigrations([A, B, C]);
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }),
    ).rejects.toThrow(/0001_b \(when 1700000001000\).*would skip/);
    expect(await tables(client)).toEqual(['a', 'c']);
    expect(await advisoryLocks(client)).toBe(0);
  });

  it('the INVALID index of a skipped migration is dropped, not rebuilt: under a newer timestamp it is built again', async () => {
    const index = {
      tag: '0001_idx',
      when: BASE + 500,
      statements: [`${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY "a_id_idx" ON "a" ("id")`],
    };
    const client = await connect();
    const deploy = async (): Promise<string> =>
      runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).then(
        () => 'applied',
        (error: Error) => error.message,
      );
    state.folder = writeMigrations([A, B]);
    expect(await deploy()).toBe('applied');
    // Built by hand after drizzle skipped the migration, and the build failed.
    await client.query('CREATE INDEX a_id_idx ON a (id)');
    await client.query("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'a_id_idx'::regclass");
    removeFolder(state.folder);
    state.folder = writeMigrations([A, index, B]);
    expect(await deploy()).toContain('DROP INDEX CONCURRENTLY "public"."a_id_idx"');
    await client.query('DROP INDEX a_id_idx');
    expect(await deploy()).toMatch(/0001_idx .*older than the last applied one/s);
    removeFolder(state.folder);
    state.folder = writeMigrations([A, B, { ...index, tag: '0002_idx', when: BASE + 2000 }]);
    expect(await deploy()).toBe('applied');
  });

  it('the journal in its own schema and table: the skip is visible there too', async () => {
    const journal = { migrationsSchema: 'svc_meta', migrationsTable: 'applied' };
    state.folder = writeMigrations([A, C]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log, ...journal });
    removeFolder(state.folder);
    state.folder = writeMigrations([A, B, C]);
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log, ...journal }),
    ).rejects.toThrow(/0001_b.*"svc_meta"\."applied"/);
  });
});
