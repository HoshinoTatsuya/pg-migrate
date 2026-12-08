import { Client } from 'pg';

import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { MultiSchemaMigrationError } from './multi-schema-migration.error';
import { runMigrations } from './run-migrations';
import { runMigrationsForSchemas } from './run-migrations-for-schemas';
import { migrationNames } from './testing/migration-names';
import { migratorDatabase } from './testing/migrator-database';
import { createTestDatabase, writeMigrations } from './testing/test-database';
import { waitUntil } from './testing/wait-until';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

jest.setTimeout(30_000);

const BASE = 1_700_000_000_000;
/** The call passed where a refusal was expected: the check below fails on the text of this error. */
const passed = (): Error => new Error('a refusal was expected, but the call passed');
const TABLE = {
  tag: '0000_big',
  when: BASE,
  statements: ['CREATE TABLE big (id integer, name text, done boolean NOT NULL DEFAULT false)'],
};
const CIC = {
  tag: '0001_idx',
  when: BASE + 1000,
  statements: [
    `${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS big_name_idx ON big (name)`,
  ],
};

/**
 * The migrator on edge cases: a schema creation race, `$1` in
 * a comment of a batched migration, a failure of the journal write and of the INVALID cleanup,
 * a transaction left by a hook, a lock holder in another database, the ceiling hint
 * of a step outside a transaction, the holder query of the 55P03 hint, cancelling the schema walk, two migrations
 * with one timestamp.
 */
describeDb('runMigrations: edge cases [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);

  const exists = async (client: Client, name: string): Promise<boolean> =>
    (await client.query<{ t: string | null }>('SELECT to_regclass($1)::text AS t', [name])).rows[0]?.t !==
    null;
  const waitingOn = (client: Client, prefix: string) => async (): Promise<boolean> =>
    (
      await client.query(
        "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND query LIKE $1 AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()",
        [`%${prefix}%`],
      )
    ).rows.length > 0;

  it('two migrators create a new schema at the same time: the second does not fail with 23505, migrations applied', async () => {
    state.folder = writeMigrations([
      { tag: '0000_t', when: BASE, statements: ['CREATE TABLE notes (id integer)'] },
    ]);
    const first = await connect();
    const second = await connect();
    const watcher = await connect();
    await first.query('BEGIN');
    await first.query('CREATE SCHEMA IF NOT EXISTS tenant_race');
    const running = runMigrationsForSchemas(second, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      schemas: ['tenant_race'],
    }).catch((error: unknown) => error);
    await waitUntil('the second waits for the schema', waitingOn(watcher, 'CREATE SCHEMA'), 5_000);
    await first.query('COMMIT');
    const outcome = await running;
    const reports = (
      outcome instanceof MultiSchemaMigrationError ? outcome.reports : outcome
    ) as ReadonlyArray<{
      status: string;
      error?: unknown;
    }>;
    // Before: [['failed', '23505']], a unique_violation of the pg_namespace catalog index.
    expect(
      reports.map((report) => [report.status, (report.error as { code?: unknown } | undefined)?.code]),
    ).toEqual([['applied', undefined]]);
    expect(await exists(second, 'tenant_race.notes')).toBe(true);
  });

  it('batched migration: $1 in a comment and a string is not a parameter (no 08P01), the backfill is done', async () => {
    state.folder = writeMigrations([TABLE]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    await client.query('INSERT INTO big (id) SELECT g FROM generate_series(1, 7) g');
    state.folder = writeMigrations([
      TABLE,
      {
        tag: '0001_fill',
        when: BASE + 1000,
        statements: [
          "-- pg-migrate:batched pause=0\nUPDATE big SET done = true, name = 'price $1' WHERE id IN (SELECT id FROM big WHERE NOT done LIMIT 3) -- batch size is hardcoded, not $1",
        ],
      },
    ]);
    const report = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    expect(report.steps.map((step) => [step.tags, step.batches])).toEqual([
      [[migrationNames.of('0001_fill')], 4],
    ]);
    expect((await client.query('SELECT count(*)::int AS n FROM big WHERE NOT done')).rows[0].n).toBe(0);
  });

  it('a journal write failure after a step outside a transaction and after a batched one: a step failure with the tag, not a raw error', async () => {
    state.folder = writeMigrations([TABLE]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    await client.query(
      "CREATE FUNCTION drizzle.refuse() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'journal unavailable'; END$$",
    );
    await client.query(
      'CREATE TRIGGER refuse BEFORE INSERT ON drizzle.__drizzle_migrations FOR EACH ROW EXECUTE FUNCTION drizzle.refuse()',
    );
    state.folder = writeMigrations([TABLE, CIC]);
    const outside = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).then(
      passed,
      (error: unknown) => error as Error,
    );
    expect(outside.message).toContain('journal unavailable');
    expect(outside.message).toContain(`migration: ${migrationNames.of('0001_idx')} (outside a transaction)`);
    state.folder = writeMigrations([
      TABLE,
      {
        tag: '0001_fill',
        when: BASE + 1000,
        statements: ['-- pg-migrate:batched\nUPDATE big SET done = true WHERE false'],
      },
    ]);
    const batched = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).then(
      passed,
      (error: unknown) => error as Error,
    );
    expect(batched.message).toContain(`migration: ${migrationNames.of('0001_fill')} (outside a transaction)`);
  });

  it('cleanupInvalidIndexes: DROP INDEX CONCURRENTLY refused: a step failure with the tag and the INVALID index left, no repeat', async () => {
    state.folder = writeMigrations([TABLE]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    state.folder = writeMigrations([TABLE, CIC]);
    const holder = await connect();
    await holder.query('BEGIN');
    await holder.query("INSERT INTO big VALUES (0, 'holder')");
    try {
      const failure = await runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: state.folder,
        log,
        noTransactionLockTimeoutMs: 300,
        lockTimeoutRetry: { attempts: 3, backoffMs: 10 },
        cleanupInvalidIndexes: true,
      }).then(passed, (error: unknown) => error as Error);
      expect(failure.message).toContain(
        `migration: ${migrationNames.of('0001_idx')} (outside a transaction)`,
      );
      expect(failure.message).toContain('INVALID indexes left: public.big_name_idx');
      expect(
        state.lines.some((line) => line.includes('INVALID index "public"."big_name_idx" not removed')),
      ).toBe(true);
      expect(state.lines.some((line) => line.includes('attempt 1 of 3'))).toBe(false);
    } finally {
      await holder.query('ROLLBACK');
    }
  });

  it('beforeMigrate left a transaction open: refusal before the migrations, the hook work rolled back', async () => {
    state.folder = writeMigrations([TABLE]);
    const client = await connect();
    await client.query('CREATE TABLE hook_log (x integer)');
    const failure = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      beforeMigrate: async (session) => {
        await session.query('BEGIN');
        await session.query('INSERT INTO hook_log VALUES (1)');
      },
    }).then(passed, (error: unknown) => error as Error);
    expect(failure.message).toContain('beforeMigrate left an unfinished transaction');
    expect(await exists(client, 'public.big')).toBe(false);
    expect((await client.query('SELECT count(*)::int AS n FROM hook_log')).rows[0].n).toBe(0);
  });

  it('a lock holder with the same key in ANOTHER database does not get into the refusal: an advisory lock is per database', async () => {
    state.folder = writeMigrations([TABLE]);
    const other = await createTestDatabase(adminUrl as string);
    const foreign = new Client({ connectionString: other.url });
    await foreign.connect();
    try {
      await foreign.query("SELECT pg_advisory_lock(hashtext('k'))");
      const foreignPid = (await foreign.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
        ?.pid;
      const local = await connect();
      await local.query("SELECT pg_advisory_lock(hashtext('k'))");
      const localPid = (await local.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      const client = await connect();
      const failure = await runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: state.folder,
        log,
        lockWaitMs: 300,
        lockPollMs: 50,
      }).then(passed, (error: unknown) => error as Error);
      expect(failure.message).toContain(`held by pid ${localPid} `);
      expect(failure.message).not.toContain(`pid ${foreignPid} `);
    } finally {
      await foreign.end();
      await other.drop();
    }
  });

  it('the 55P03 hint of a step outside a transaction names its own ceiling, not the common lockTimeoutMs', async () => {
    state.folder = writeMigrations([TABLE]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    state.folder = writeMigrations([TABLE, CIC]);
    const holder = await connect();
    await holder.query('BEGIN');
    await holder.query("INSERT INTO big VALUES (0, 'holder')");
    try {
      const failure = await runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: state.folder,
        log,
        lockTimeoutMs: 7_000,
        noTransactionLockTimeoutMs: 400,
        cleanupInvalidIndexes: true,
      }).then(passed, (error: unknown) => error as Error);
      expect(failure.message).toContain('waited for a lock longer than 400 ms');
      expect(failure.message).not.toContain('7000 ms');
    } finally {
      await holder.query('ROLLBACK');
    }
  });

  // The hint's query is what the operator runs to choose whom to terminate: it is run here as printed, against a
  // holder in this database, an open transaction in another database and the session running the query itself.
  it('the 55P03 holder query of the hint lists the holder in this database, not other databases, not itself', async () => {
    state.folder = writeMigrations([TABLE]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    state.folder = writeMigrations([
      TABLE,
      { tag: '0001_col', when: BASE + 1000, statements: ['ALTER TABLE big ADD COLUMN note text'] },
    ]);
    const other = await createTestDatabase(adminUrl as string);
    const foreign = new Client({ connectionString: other.url });
    await foreign.connect();
    const holder = await connect();
    const operator = await connect();
    try {
      await foreign.query('BEGIN');
      await foreign.query('SELECT 1');
      const foreignPid = (await foreign.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
        ?.pid;
      await holder.query('BEGIN');
      await holder.query("INSERT INTO big VALUES (0, 'holder')");
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      const operatorPid = (await operator.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
        ?.pid;
      const failure = await runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: state.folder,
        log,
        lockTimeoutMs: 300,
      }).then(passed, (error: unknown) => error as Error);
      const query = /Who holds it \(run in the migrated database\): (SELECT [^;]+);/.exec(
        failure.message,
      )?.[1];
      expect(query).toBeDefined();

      const pids = (await operator.query<{ pid: number }>(query as string)).rows.map((row) => row.pid);

      // The fixtures differ: three sessions, three pids, the foreign one really in another database.
      expect(new Set([foreignPid, holderPid, operatorPid]).size).toBe(3);
      expect((await foreign.query<{ db: string }>('SELECT current_database() AS db')).rows[0]?.db).not.toBe(
        (await operator.query<{ db: string }>('SELECT current_database() AS db')).rows[0]?.db,
      );
      expect(pids).toContain(holderPid);
      expect(pids).not.toContain(foreignPid);
      expect(pids).not.toContain(operatorPid);
    } finally {
      await holder.query('ROLLBACK');
      await foreign.query('ROLLBACK');
      await foreign.end();
      await other.drop();
    }
  });

  it('cancellation with continueOnError stops the schema walk: the rest are neither started nor created', async () => {
    state.folder = writeMigrations([
      { tag: '0000_t', when: BASE, statements: ['CREATE TABLE notes (id integer)'] },
    ]);
    const client = await connect();
    const controller = new AbortController();
    const failure = await runMigrationsForSchemas(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      schemas: ['tenant_x', 'tenant_y', 'tenant_z'],
      continueOnError: true,
      signal: controller.signal,
      beforeMigrate: async () => {
        controller.abort(new Error('deploy cancelled'));
      },
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MultiSchemaMigrationError);
    expect((failure as MultiSchemaMigrationError).reports.map((report) => report.status)).toEqual([
      'failed',
      'not-started',
      'not-started',
    ]);
    const schemas = await client.query<{ name: string }>(
      "SELECT nspname AS name FROM pg_namespace WHERE nspname LIKE 'tenant\\_%' ORDER BY 1",
    );
    expect(schemas.rows.map((row) => row.name)).toEqual(['tenant_x']);
  });
});
