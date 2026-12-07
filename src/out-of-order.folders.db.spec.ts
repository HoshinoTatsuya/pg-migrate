import type { Client } from 'pg';

import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { formatMigrationPlan } from './format-migration-plan';
import { planMigrations } from './plan-migrations';
import { refuseSkippedMigrations } from './refuse-skipped-migrations';
import { runMigrations } from './run-migrations';
import { migrationNames } from './testing/migration-names';
import { migratorDatabase } from './testing/migrator-database';
import { removeFolder, writeMigrations } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const BASE = 1_700_000_000_000;
const A = { tag: '0000_a', when: BASE, statements: ['CREATE TABLE a (id integer)'] };
const B = { tag: '0001_b', when: BASE + 1000, statements: ['CREATE TABLE b (id integer)'] };
const C = { tag: '0002_c', when: BASE + 2000, statements: ['CREATE TABLE c (id integer)'] };
/** The call passed where a refusal was expected: the check below fails on the text of this error. */
const passed = (): Error => new Error('a refusal was expected, but the call passed');

/**
 * drizzle-orm 1.x only (jest.drizzle-1.config.js): drizzle applies every migration whose name is not in
 * the table, so a migration from a branch merged after a newer one is applied out of order, silently.
 * pg-migrate refuses it by default and applies it with `allowOutOfOrder`. The 0.45 counterparts (skipped
 * on every 0.45 deploy) are in skipped.journal.db.spec.ts.
 */
describeDb('drizzle-orm 1.x: a migration drizzle would apply out of order [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);

  const tables = async (client: Client): Promise<string[]> =>
    (
      await client.query(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('a','b','c') ORDER BY 1",
      )
    ).rows.map((row) => row.tablename);
  const names = async (client: Client, table = 'drizzle.__drizzle_migrations'): Promise<string[]> =>
    (await client.query<{ name: string }>(`SELECT name FROM ${table} ORDER BY id`)).rows.map(
      (row) => row.name,
    );
  const advisoryLocks = async (client: Client): Promise<number> =>
    Number(
      (
        await client.query(
          "SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        )
      ).rows[0].n,
    );
  /** A and C applied; then the branch with B (older than C) is merged. */
  const mergedLate = async (journal: object = {}): Promise<Client> => {
    state.folder = writeMigrations([A, C]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log, ...journal });
    removeFolder(state.folder);
    state.folder = writeMigrations([A, B, C]);
    return client;
  };

  it('older than the last applied one and not in the table: a refusal naming it, before any change, the lock released', async () => {
    const client = await mergedLate();
    const failure = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).then(
      passed,
      (error: unknown) => error as Error,
    );
    expect(failure.message).toMatch(
      new RegExp(
        `^migrations ${migrationNames.of('0001_b')} are older than the last applied one \\(${migrationNames.of('0002_c')}\\).*out of order`,
      ),
    );
    expect(await tables(client)).toEqual(['a', 'c']);
    expect(await advisoryLocks(client)).toBe(0);
    // The public check says the same, and lets it through with the option.
    const journal = { schema: 'drizzle', table: '__drizzle_migrations' };
    await expect(refuseSkippedMigrations(client, log, state.folder, journal)).rejects.toThrow('out of order');
    await expect(
      refuseSkippedMigrations(client, log, state.folder, journal, { allowOutOfOrder: true }),
    ).resolves.toBeUndefined();
  });

  it('allowOutOfOrder: applied after the newer ones, with a log line; the plan names it beforehand', async () => {
    const client = await mergedLate();
    const plan = await planMigrations(client, { migrationsFolder: state.folder });
    expect(plan.outOfOrder).toEqual([migrationNames.of('0001_b')]);
    expect(plan.steps.flatMap((step) => step.migrations.map((migration) => migration.tag))).toEqual([
      migrationNames.of('0001_b'),
    ]);
    expect(formatMigrationPlan(plan).at(-1)).toBe(
      `out of order (older than the last applied one; runMigrations refuses them without allowOutOfOrder): ${migrationNames.of('0001_b')}`,
    );
    const report = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      allowOutOfOrder: true,
    });
    expect(report.steps.map((step) => step.tags)).toEqual([[migrationNames.of('0001_b')]]);
    expect(await tables(client)).toEqual(['a', 'b', 'c']);
    expect(await names(client)).toEqual(['0000_a', '0002_c', '0001_b'].map((tag) => migrationNames.of(tag)));
    expect(
      state.lines.filter((line) => line.startsWith('applying out of order (allowOutOfOrder): ')),
    ).toEqual([
      `applying out of order (allowOutOfOrder): ${migrationNames.of('0001_b')} — older than the last applied ${migrationNames.of('0002_c')}`,
    ]);
  });

  it('the migrations table in its own schema and table: the refusal names it', async () => {
    const journal = { migrationsSchema: 'svc_meta', migrationsTable: 'applied' };
    const client = await mergedLate(journal);
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log, ...journal }),
    ).rejects.toThrow(/0001_b.*"svc_meta"\."applied"/);
    expect(await names(client, 'svc_meta.applied')).toEqual(
      ['0000_a', '0002_c'].map((tag) => migrationNames.of(tag)),
    );
  });

  it('beforeMigrate recorded a later migration as applied: the first one became out of order, refused by the check AFTER the hook', async () => {
    state.folder = writeMigrations([A, B]);
    const client = await connect();
    const failure = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      // A baseline adoption that wrongly marked the second one as applied and not the first.
      beforeMigrate: async (session) => {
        await session.query('CREATE SCHEMA IF NOT EXISTS drizzle');
        await session.query(
          'CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint, name text, applied_at timestamp with time zone DEFAULT now())',
        );
        await session.query(
          "INSERT INTO drizzle.__drizzle_migrations (hash, created_at, name) VALUES ('baseline', $1, $2)",
          [BASE + 1000, migrationNames.of('0001_b')],
        );
      },
    }).then(passed, (error: unknown) => error as Error);
    expect(failure.message).toContain(`migrations ${migrationNames.of('0000_a')} are older`);
    expect(await tables(client)).toEqual([]);
  });

  it('an edited applied one and an out-of-order one together: the refusal names only the late one, the line only the edited one', async () => {
    state.folder = writeMigrations([A, C]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    expect(state.lines.some((line) => line.includes('were edited'))).toBe(false);
    removeFolder(state.folder);
    state.folder = writeMigrations([{ ...A, statements: ['CREATE TABLE a (id integer, y integer)'] }, B, C]);
    const failure = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).then(
      passed,
      (error: unknown) => error as Error,
    );
    expect(failure.message).toMatch(new RegExp(`^migrations ${migrationNames.of('0001_b')} are older`));
    expect(failure.message).not.toContain('0000_a');
    const edited = state.lines.filter((line) => line.includes('were edited'));
    expect(edited.length).toBeGreaterThan(0);
    expect(edited.every((line) => line.includes('0000_a') && !line.includes('0001_b'))).toBe(true);
  });

  it('the same second as an applied one but a later name: applied by name, not refused (0.45 would skip it)', async () => {
    state.folder = writeMigrations([A]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    removeFolder(state.folder);
    state.folder = writeMigrations([A, { ...B, when: BASE }]);
    expect(migrationNames.of('0001_b').slice(0, 14)).toBe(migrationNames.of('0000_a').slice(0, 14));
    const report = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    expect(report.steps.map((step) => step.tags)).toEqual([[migrationNames.of('0001_b')]]);
    expect(await tables(client)).toEqual(['a', 'b']);
  });

  it('steps over timestamps that are not increasing in list order: applied in folder order, by name, no refusal', async () => {
    // 0.45 refuses this split (drizzle would skip the third one inside a step); 1.x applies a step by name.
    state.folder = writeMigrations([
      { tag: '0000_t', when: BASE, statements: ['CREATE TABLE big (id integer, name text)'] },
      {
        tag: '0001_idx',
        when: BASE + 1000,
        statements: [
          `${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS big_name_idx ON big (name)`,
        ],
      },
      { tag: '0002_col', when: BASE, statements: ['ALTER TABLE big ADD COLUMN note text'] },
    ]);
    const client = await connect();
    const report = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    expect(report.steps.map((step) => [step.tags, step.kind])).toEqual([
      [[migrationNames.of('0000_t'), migrationNames.of('0002_col')], 'transaction'],
      [[migrationNames.of('0001_idx')], 'no-transaction'],
    ]);
  });
});
