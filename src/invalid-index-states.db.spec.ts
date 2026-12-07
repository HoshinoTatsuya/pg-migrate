import { randomUUID } from 'node:crypto';

import type { Client } from 'pg';

import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { MigrationStepError } from './migration-step.error';
import { runMigrations } from './run-migrations';
import { migratorDatabase } from './testing/migrator-database';
import { createTestDatabase, writeMigrations } from './testing/test-database';
import { waitUntil } from './testing/wait-until';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const BASE = 1_700_000_000_000;
const ITEMS = { tag: '0000_items', when: BASE, statements: ['CREATE TABLE items (id integer PRIMARY KEY)'] };
const OUTSIDE = {
  tag: '0001_extra',
  when: BASE + 1000,
  statements: [`${NO_TRANSACTION_MARKER}\nCREATE TABLE IF NOT EXISTS extra (id integer)`],
};

/**
 * INVALID states that are not a failed build, on a real Postgres: a CREATE INDEX CONCURRENTLY another
 * session is running right now, and the index of a partitioned table created ON ONLY. Before 0.10.0
 * both refused the deploy, the second with a REINDEX that does not validate it.
 */
describeDb('INVALID indexes that are not a failed build [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);
  const valid = async (client: Client, index: string): Promise<boolean | undefined> =>
    (
      await client.query<{ valid: boolean }>(
        'SELECT indisvalid AS valid FROM pg_index WHERE indexrelid = to_regclass($1)',
        [index],
      )
    ).rows[0]?.valid;

  /**
   * Session `builder` runs CREATE INDEX CONCURRENTLY big_id_idx and stays in its first wait (for the
   * open writer transaction), with the index already in the catalog as INVALID. `finish` commits the
   * writer and waits for the build.
   */
  const buildInProgress = async (
    url: string = state.url,
  ): Promise<{ builderPid: number; finish: () => Promise<void> }> => {
    const setup = await connect(url);
    await setup.query('CREATE TABLE big (id integer)');
    const writer = await connect(url);
    await writer.query('BEGIN');
    await writer.query('INSERT INTO big VALUES (1)');
    const builder = await connect(url);
    const builderPid = (await builder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
      ?.pid as number;
    const build = builder.query('CREATE INDEX CONCURRENTLY big_id_idx ON big (id)');
    await waitUntil('the concurrent build waiting for the writer, its index INVALID', async () => {
      const { rows } = await setup.query(
        `SELECT 1 FROM pg_stat_progress_create_index p JOIN pg_index i ON i.indexrelid = p.index_relid
          WHERE p.pid = $1 AND NOT i.indisvalid`,
        [builderPid],
      );
      return rows.length === 1;
    });
    return {
      builderPid,
      finish: async () => {
        await writer.query('COMMIT');
        await build;
      },
    };
  };

  it('an index another session is building right now: a line, not a refusal; the migrations are applied', async () => {
    const { builderPid, finish } = await buildInProgress();
    const client = await connect();
    expect(await valid(client, 'big_id_idx')).toBe(false);
    state.folder = writeMigrations([ITEMS]);
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }),
    ).resolves.toHaveProperty('deferred', []);
    expect(state.lines).toContain(
      `index big_id_idx (big) is INVALID because session ${builderPid} is building it right now ` +
        '(CREATE INDEX CONCURRENTLY or REINDEX CONCURRENTLY in progress): not refused; if that build fails, the next run refuses it',
    );
    expect((await client.query("SELECT to_regclass('items') AS t")).rows[0].t).toBe('items');
    await finish();
    expect(await valid(client, 'big_id_idx')).toBe(true);
  });

  it('the same build during a step outside a transaction: the step is recorded, cleanup does not touch the index', async () => {
    const { finish } = await buildInProgress();
    const client = await connect();
    state.folder = writeMigrations([ITEMS, OUTSIDE]);
    const report = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      cleanupInvalidIndexes: true,
    });
    expect(report.steps.map((step) => step.kind)).toEqual(['transaction', 'no-transaction']);
    expect(
      Number((await client.query('SELECT count(*) AS n FROM drizzle.__drizzle_migrations')).rows[0].n),
    ).toBe(2);
    expect(await valid(client, 'big_id_idx')).toBe(false);
    await finish();
    expect(await valid(client, 'big_id_idx')).toBe(true);
  });

  it('a build another session starts during a failing step outside a transaction is not counted as left by it, nor dropped', async () => {
    const client = await connect();
    state.folder = writeMigrations([
      ITEMS,
      {
        tag: '0001_fails',
        when: BASE + 1000,
        statements: [
          // Waits inside the step until another session's index build has started in THIS database (the view
          // lists the whole cluster, and a parallel spec file builds indexes in its own database; the stats
          // snapshot is per transaction: cleared on every pass), then fails.
          `${NO_TRANSACTION_MARKER}\nDO $$ BEGIN WHILE NOT EXISTS (SELECT 1 FROM pg_stat_progress_create_index WHERE pid <> pg_backend_pid() AND datid = (SELECT oid FROM pg_database WHERE datname = current_database())) LOOP PERFORM pg_stat_clear_snapshot(); PERFORM pg_sleep(0.02); END LOOP; END $$`,
          'SELECT 1 / 0',
        ],
      },
    ]);
    const migratorPid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
    const run = runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      cleanupInvalidIndexes: true,
      noTransactionLockTimeoutMs: 500,
    }).catch((error: unknown) => error);
    const watcher = await connect();
    await waitUntil('the step waiting inside its DO block', async () => {
      const { rows } = await watcher.query(
        // The statement arrives with the header comment in front of it.
        "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND state = 'active' AND strpos(query, 'DO $$') > 0",
        [migratorPid],
      );
      return rows.length === 1;
    });
    const { finish } = await buildInProgress();
    const failure = (await run) as Error;
    expect(failure.message).toContain('division by zero');
    expect(failure.cause).toBeInstanceOf(MigrationStepError);
    expect((failure.cause as MigrationStepError).leftInvalidIndexes).toEqual([]);
    expect(state.lines.filter((line) => line.includes('big_id_idx'))).toEqual([]);
    expect(await valid(client, 'big_id_idx')).toBe(false);
    await finish();
    expect(await valid(client, 'big_id_idx')).toBe(true);
  });

  it('a failed concurrent build is still refused once its session is gone', async () => {
    const client = await connect();
    await client.query('CREATE TABLE dup (k integer)');
    await client.query('INSERT INTO dup VALUES (1), (1)');
    await client.query('CREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx ON dup (k)').catch(() => undefined);
    state.folder = writeMigrations([ITEMS]);
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }),
    ).rejects.toThrow(
      /INVALID indexes in schema public: dup_k_uidx \(table dup\)[\s\S]*REINDEX INDEX CONCURRENTLY "public"\."dup_k_uidx"/,
    );
  });

  it('a role without pg_read_all_stats: a build it cannot see is named in the refusal, a build in another database is not', async () => {
    const role = `mig_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const admin = await connect(adminUrl);
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'mig' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    const database = new URL(state.url).pathname.slice(1);
    await admin.query(`ALTER DATABASE ${database} OWNER TO ${role}`);
    const owner = await connect();
    await owner.query(`ALTER SCHEMA public OWNER TO ${role}`);
    await owner.query('CREATE TABLE dup (k integer)');
    await owner.query('INSERT INTO dup VALUES (1), (1)');
    await owner.query('CREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx ON dup (k)').catch(() => undefined);
    const url = new URL(state.url);
    url.username = role;
    url.password = 'mig';
    const migrator = await connect(url.toString());
    const other = await createTestDatabase(adminUrl as string);
    state.folder = writeMigrations([ITEMS]);
    const refusal = async (): Promise<string> =>
      (
        (await runMigrations(migrator, { lockKey: 'k', migrationsFolder: state.folder, log }).catch(
          (error: unknown) => error,
        )) as Error
      ).message;
    try {
      // The superuser's build in ANOTHER database: the view lists it with index_relid hidden from this
      // role, and it cannot be one of the refused indexes.
      const elsewhere = await buildInProgress(other.url);
      const first = await refusal();
      expect(first).toContain('INVALID indexes in schema public: dup_k_uidx (table dup).');
      expect(first).not.toContain('this role cannot see');
      await elsewhere.finish();

      // The superuser's build in THIS database is hidden from the role too: not recognised as a build,
      // so its index is refused, and the refusal names the session.
      const here = await buildInProgress();
      const second = await refusal();
      expect(second).toContain(
        'INVALID indexes in schema public: big_id_idx (table big), dup_k_uidx (table dup).',
      );
      expect(second).toContain(
        `Sessions ${here.builderPid} are building indexes this role cannot see (pg_stat_progress_create_index needs pg_read_all_stats)`,
      );
      await here.finish();
    } finally {
      await migrator.end().catch(() => undefined);
      await other.drop();
      await owner.query(`REASSIGN OWNED BY ${role} TO CURRENT_USER`);
      await owner.query(`DROP OWNED BY ${role}`);
      await admin.query(`ALTER DATABASE ${database} OWNER TO CURRENT_USER`);
      await admin.query(`DROP ROLE ${role}`);
    }
  }, 30_000);

  describe('the index of a partitioned table created ON ONLY', () => {
    const partitioned = async (client: Client): Promise<void> => {
      await client.query('CREATE TABLE ev (at date NOT NULL) PARTITION BY RANGE (at)');
      await client.query(
        "CREATE TABLE ev_a PARTITION OF ev FOR VALUES FROM ('2026-01-01') TO ('2026-07-01')",
      );
      await client.query(
        "CREATE TABLE ev_b PARTITION OF ev FOR VALUES FROM ('2026-07-01') TO ('2027-01-01')",
      );
      await client.query('CREATE INDEX ev_at_idx ON ONLY ev (at)');
    };

    it('refused with the partitions still missing an attached index and ATTACH, not REINDEX; valid once all are attached', async () => {
      const client = await connect();
      await partitioned(client);
      expect(await valid(client, 'ev_at_idx')).toBe(false);
      state.folder = writeMigrations([ITEMS]);
      const refusal = (await runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: state.folder,
        log,
      }).catch((error: unknown) => error)) as Error;
      expect(refusal).toBeInstanceOf(Error);
      expect(refusal.message).toContain('INVALID indexes in schema public: ev_at_idx (table ev).');
      expect(refusal.message).toContain('Partitions without one: ev_a, ev_b;');
      expect(refusal.message).toContain('ALTER INDEX "public"."ev_at_idx" ATTACH PARTITION <that index>');
      expect(refusal.message).not.toContain('REINDEX INDEX CONCURRENTLY "public"."ev_at_idx"');
      expect((await client.query("SELECT to_regclass('items') AS t")).rows[0].t).toBeNull();

      await client.query('CREATE INDEX CONCURRENTLY ev_a_at_idx ON ev_a (at)');
      await client.query('ALTER INDEX ev_at_idx ATTACH PARTITION ev_a_at_idx');
      await expect(
        runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }),
      ).rejects.toThrow(/Partitions without one: ev_b;/);
      await client.query('CREATE INDEX CONCURRENTLY ev_b_at_idx ON ev_b (at)');
      await client.query('ALTER INDEX ev_at_idx ATTACH PARTITION ev_b_at_idx');
      expect(await valid(client, 'ev_at_idx')).toBe(true);
      await expect(
        runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }),
      ).resolves.toHaveProperty('deferred', []);
    });

    it('ignoreInvalidIndexes: the listed index is a line on every run, another INVALID index still refuses', async () => {
      const client = await connect();
      await partitioned(client);
      state.folder = writeMigrations([ITEMS, OUTSIDE]);
      const options = {
        lockKey: 'k',
        migrationsFolder: state.folder,
        log,
        ignoreInvalidIndexes: ['public.ev_at_idx'],
      };
      await expect(runMigrations(client, options)).resolves.toHaveProperty('deferred', []);
      expect(state.lines).toContain(
        'index ev_at_idx (ev) is INVALID and listed in ignoreInvalidIndexes: not refused',
      );
      expect(
        Number((await client.query('SELECT count(*) AS n FROM drizzle.__drizzle_migrations')).rows[0].n),
      ).toBe(2);

      await client.query('CREATE TABLE dup (k integer)');
      await client.query('INSERT INTO dup VALUES (1), (1)');
      await client.query('CREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx ON dup (k)').catch(() => undefined);
      const refusal = (await runMigrations(client, options).catch((error: unknown) => error)) as Error;
      expect(refusal.message).toContain('INVALID indexes in schema public: dup_k_uidx (table dup).');
      expect(refusal.message).not.toContain('ev_at_idx');
    });
  });

  it('batched max=N: a statement still changing rows on its N-th run fails the step, the batches done stay', async () => {
    const ROWS = {
      tag: '0000_rows',
      when: BASE,
      statements: [
        'CREATE TABLE rows (id integer PRIMARY KEY, note text)',
        'INSERT INTO rows SELECT g FROM generate_series(1, 30) g',
      ],
    };
    const backfill = (max: number) => ({
      tag: '0001_backfill',
      when: BASE + 1000,
      statements: [
        `-- pg-migrate:batched batch=10 pause=0 max=${max}\n` +
          "UPDATE rows SET note = 'x' WHERE id IN (SELECT id FROM rows WHERE note IS NULL ORDER BY id LIMIT $1)",
      ],
    });
    const client = await connect();
    state.folder = writeMigrations([ROWS, backfill(3)]);
    const failure = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain(
      'the statement still changed 10 row(s) on run 3 of max=3 (30 rows in 3 batches so far, kept)',
    );
    // The boundary: the last, empty run counts, so max=3 covers 20 rows of batch=10, not 30.
    expect((failure as Error).message).toContain('max=3 covers at most 20 rows with batch=10');
    expect((failure as Error).cause).toBeInstanceOf(MigrationStepError);
    expect(
      (await client.query<{ n: number }>("SELECT count(*)::int AS n FROM rows WHERE note = 'x'")).rows[0]?.n,
    ).toBe(30);
    expect(
      Number((await client.query('SELECT count(*) AS n FROM drizzle.__drizzle_migrations')).rows[0].n),
    ).toBe(1);

    // Three full batches and the empty run that shows nothing is left: max=4 is enough.
    await client.query('UPDATE rows SET note = NULL');
    state.folder = writeMigrations([ROWS, backfill(4)]);
    const report = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    expect(report.steps[0]).toMatchObject({ kind: 'batched', rows: 30, batches: 4 });
  });
});
