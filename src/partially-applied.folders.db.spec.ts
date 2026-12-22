import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Client } from 'pg';

import { formatMigrationPlan } from './format-migration-plan';
import type { MigrationRunError } from './migration-run.error';
import { MigrationStepError } from './migration-step.error';
import { planMigrations } from './plan-migrations';
import { runMigrations } from './run-migrations';
import { drizzleRc7 } from './testing/drizzle-rc7';
import { migrationNames } from './testing/migration-names';
import { migratorDatabase } from './testing/migrator-database';
import { createTestDatabase, removeFolder, writeMigrations } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const USERS = { tag: 'users', statements: ['CREATE TABLE users (id integer)'] };
/** As drizzle-kit writes it: nothing is repeatable, and the second statement needs a table that is not there yet. */
const NAME = {
  tag: 'name',
  statements: [
    '-- drizzle:no-transaction\nALTER TABLE users ADD COLUMN name text',
    'CREATE INDEX CONCURRENTLY later_id_idx ON later (id)',
    'CREATE INDEX CONCURRENTLY users_name_idx ON users (name)',
  ],
};

/**
 * drizzle-orm 1.0.0-rc.7 records a `-- drizzle:no-transaction` migration statement by statement. A row that stopped
 * halfway must be continued, never read as applied, and the two migrators must be able to finish each other's.
 * The other side here is `drizzleRc7`, written from drizzle's source: rc.7 itself is not published yet.
 */
describeDb('drizzle-orm 1.x: a migration that stopped halfway [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);
  const extra: Array<{ drop(): Promise<void> }> = [];
  afterEach(async () => {
    for (const database of extra.splice(0)) {
      await database.drop();
    }
  });
  const second = async (): Promise<Client> => {
    const database = await createTestDatabase(adminUrl as string);
    extra.push(database);
    return connect(database.url);
  };
  const run = (client: Client, options: object = {}) =>
    runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log, ...options });
  const failure = async (promise: Promise<unknown>): Promise<MigrationRunError> =>
    promise.then(
      () => {
        throw new Error('a failure was expected, but the call passed');
      },
      (error: unknown) => error as MigrationRunError,
    );
  const rows = async (client: Client) =>
    (
      await client.query(
        `SELECT id, name, hash, created_at::text AS created_at, applied_at IS NOT NULL AS applied, error_statement, error,
                applied_statements FROM drizzle.__drizzle_migrations ORDER BY id`,
      )
    ).rows;
  const has = async (client: Client, relation: string): Promise<boolean> =>
    (await client.query('SELECT to_regclass($1) IS NOT NULL AS found', [relation])).rows[0].found;
  const file = (tag: string): string =>
    join(state.folder, migrationNames.byTag.get(tag) as string, 'migration.sql');
  const rewrite = (tag: string, from: string, to: string): void => {
    const text = readFileSync(file(tag), 'utf8');
    expect(text).toContain(from);
    writeFileSync(
      file(tag),
      text.replace(from, () => to),
    );
  };
  /** The table rc.7 creates and a run that stopped after the first statement of `name`. */
  const halfway = async (): Promise<Client> => {
    state.folder = writeMigrations([USERS, NAME]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    await expect(drizzleRc7.migrate(client, state.folder)).rejects.toThrow('relation "later" does not exist');
    const [, row] = await rows(client);
    expect(row).toMatchObject({ applied: false, error: 'relation "later" does not exist' });
    expect(JSON.parse(row.applied_statements)).toHaveLength(1);
    return client;
  };

  it("drizzle stopped halfway: the run continues after the applied statement and leaves drizzle's own row", async () => {
    const client = await halfway();
    await client.query('CREATE TABLE later (id integer)');
    const report = await run(client);
    expect(report.steps.map((step) => [step.tags, step.kind])).toEqual([
      [[migrationNames.byTag.get('name')], 'no-transaction'],
    ]);
    expect(await has(client, 'later_id_idx')).toBe(true);
    expect(await has(client, 'users_name_idx')).toBe(true);
    expect(state.lines).toContainEqual(expect.stringMatching(/to be continued after statement 1 of 3/));
    const twin = await second();
    await drizzleRc7.createTable(twin);
    await twin.query('CREATE TABLE later (id integer)');
    await drizzleRc7.migrate(twin, state.folder);
    expect(await rows(client)).toEqual(await rows(twin));
    expect((await run(client)).steps).toEqual([]);
  });

  it('pg-migrate stopped halfway: the same row as drizzle leaves, and drizzle finishes it', async () => {
    const byDrizzle = await rows(await halfway());
    const client = await second();
    await drizzleRc7.createTable(client);
    const error = await failure(run(client));
    expect(error.outcome).toBe('failed');
    expect(await rows(client)).toEqual(byDrizzle);
    await client.query('CREATE TABLE later (id integer)');
    await drizzleRc7.migrate(client, state.folder);
    expect(await has(client, 'users_name_idx')).toBe(true);
    expect((await run(client)).steps).toEqual([]);
  });

  it('the failed statement may be fixed in the file; an applied one may not: a refusal, nothing changed', async () => {
    const client = await halfway();
    const before = await rows(client);
    rewrite('name', 'ADD COLUMN name text', 'ADD COLUMN name varchar');
    const error = await failure(run(client));
    expect(error).toMatchObject({ outcome: 'refused', reason: 'partially-applied' });
    expect(error.message).toMatch(/statement 1 is not the one that was applied/);
    await expect(planMigrations(client, { migrationsFolder: state.folder })).rejects.toThrow(
      /statement 1 is not/,
    );
    expect(await rows(client)).toEqual(before);
    rewrite('name', 'ADD COLUMN name varchar', 'ADD COLUMN name text');
    rewrite('name', 'later_id_idx ON later (id)', 'later_id_idx ON users (id)');
    await run(client);
    expect(await has(client, 'later_id_idx')).toBe(true);
    expect((await rows(client)).every((row) => row.applied && row.applied_statements === null)).toBe(true);
  });

  it('statements removed from the file after they were applied: a refusal', async () => {
    const client = await halfway();
    writeFileSync(file('name'), '-- drizzle:no-transaction');
    expect((await failure(run(client))).reason).toBe('partially-applied');
  });

  it('the first line removed: a refusal; the row may be deleted only when no statement is applied', async () => {
    const client = await halfway();
    rewrite('name', '-- drizzle:no-transaction\n', '');
    const error = await failure(run(client));
    expect(error).toMatchObject({ outcome: 'refused', reason: 'partially-applied' });
    expect(error.message).toContain('put the line back');
    expect(error.message).not.toContain('DELETE');
    await client.query("UPDATE drizzle.__drizzle_migrations SET applied_statements = '[]' WHERE id = 2");
    expect((await failure(run(client))).message).toContain(
      'DELETE FROM "drizzle"."__drizzle_migrations" WHERE id = 2',
    );
  });

  it('the plan lists only the remaining statements and says so', async () => {
    const client = await halfway();
    const plan = await planMigrations(client, { migrationsFolder: state.folder });
    const [migration] = plan.steps.flatMap((step) => step.migrations);
    expect(migration?.appliedStatements).toBe(1);
    expect(migration?.statements.map((statement) => statement.text)).toEqual(NAME.statements.slice(1));
    expect(formatMigrationPlan(plan)).toContain(
      `  ${migrationNames.byTag.get('name')}: partially applied, continues after statement 1`,
    );
  });

  it('a full row next to a halfway row of the same name is applied; a halfway row not in the folder is a log line', async () => {
    const client = await halfway();
    await client.query(
      'INSERT INTO drizzle.__drizzle_migrations (hash, created_at, name) SELECT hash, created_at, name FROM drizzle.__drizzle_migrations WHERE id = 2',
    );
    await client.query(
      "INSERT INTO drizzle.__drizzle_migrations (hash, created_at, name, applied_at, applied_statements) VALUES ('h', 1, 'gone', NULL, '[]')",
    );
    // The statement recorded in the halfway row was edited since: a refusal, if that row still counted.
    rewrite('name', 'ADD COLUMN name text', 'ADD COLUMN name varchar');
    expect((await run(client)).steps).toEqual([]);
    expect(state.lines).not.toContainEqual(expect.stringMatching(/_name is partially applied/));
    expect(state.lines).toContainEqual(
      expect.stringMatching(/migration gone is partially applied .* not in the folder/),
    );
  });

  it('applied_statements that is not a list of hashes: a refusal, not a guess', async () => {
    const client = await halfway();
    for (const value of ['not json', '{}', '[1]']) {
      await client.query('UPDATE drizzle.__drizzle_migrations SET applied_statements = $1 WHERE id = 2', [
        value,
      ]);
      const error = await failure(run(client));
      expect(error).toMatchObject({ outcome: 'refused', reason: 'journal-rows' });
    }
  });

  it('a table without the rc.7 columns: the directive is honoured, a failure leaves no row', async () => {
    state.folder = writeMigrations([USERS, NAME]);
    const client = await connect();
    await failure(run(client));
    const names = async () =>
      (await client.query('SELECT name FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
    expect(await names()).toEqual([{ name: migrationNames.byTag.get('users') }]);
    await client.query('CREATE TABLE later (id integer)');
    await client.query('ALTER TABLE users DROP COLUMN name');
    await run(client);
    expect(await names()).toHaveLength(2);
  });

  it('a lock_timeout repeat in the same run continues after the applied statements', async () => {
    const client = await halfway();
    await client.query('CREATE TABLE later (id integer)');
    const holder = await connect();
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE users IN ACCESS EXCLUSIVE MODE');
    let released = false;
    const report = await run(client, {
      noTransactionLockTimeoutMs: 200,
      lockTimeoutRetry: { attempts: 2, backoffMs: 300 },
      cleanupInvalidIndexes: true,
      log: (line: string) => {
        log(line);
        if (line.includes('the repeat continues after them')) {
          released = true;
          void holder.query('COMMIT');
        }
      },
    });
    expect(released).toBe(true);
    expect(report.steps).toHaveLength(1);
    expect(await has(client, 'users_name_idx')).toBe(true);
  });

  it('the failed statement left an INVALID index: the refusal says DROP, not REINDEX, and after it the run finishes', async () => {
    state.folder = writeMigrations([
      { tag: 'users', statements: ['CREATE TABLE users (id integer)', 'INSERT INTO users VALUES (1), (1)'] },
      {
        tag: 'key',
        statements: [
          '-- drizzle:no-transaction\nALTER TABLE users ADD COLUMN name text',
          '-- the key\nCREATE UNIQUE INDEX CONCURRENTLY "users_key" ON "users" ("id")',
        ],
      },
    ]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    await expect(drizzleRc7.migrate(client, state.folder)).rejects.toThrow(/could not create unique index/);
    await client.query('CREATE INDEX other_idx ON users (id)');
    await client.query("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'other_idx'::regclass");
    const { message } = await failure(run(client));
    expect(message).toContain('DROP INDEX CONCURRENTLY "public"."users_key"');
    expect(message).not.toContain('REINDEX INDEX CONCURRENTLY "public"."users_key"');
    expect(message).toContain('REINDEX INDEX CONCURRENTLY "public"."other_idx"');
    await client.query('DROP INDEX other_idx');
    await client.query('DROP INDEX CONCURRENTLY users_key');
    await client.query('DELETE FROM users WHERE ctid = (SELECT min(ctid) FROM users)');
    await run(client);
    expect(await has(client, 'users_key')).toBe(true);
  });

  it('applied and not recorded (the migrations table is locked): no repeat, and the error has the command that records it', async () => {
    const client = await halfway();
    await client.query('CREATE TABLE later (id integer)');
    const holder = await connect();
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE drizzle.__drizzle_migrations IN SHARE MODE');
    const error = await failure(
      run(client, { noTransactionLockTimeoutMs: 200, lockTimeoutRetry: { attempts: 3, backoffMs: 1 } }),
    );
    await holder.query('COMMIT');
    expect(await has(client, 'later_id_idx')).toBe(true);
    expect(state.lines).not.toContainEqual(expect.stringMatching(/repeating in/));
    expect(error.message).toMatch(/lock timeout/);
    expect(error.message).not.toMatch(/continues after them/);
    let step: unknown = error;
    while (step instanceof Error && !(step instanceof MigrationStepError)) {
      step = step.cause;
    }
    expect(step).toMatchObject({ continues: false, recordSql: expect.stringMatching(/^UPDATE /) });
    const record = /Record it before repeating: (UPDATE .*)$/m.exec(error.message)?.[1];
    // Without the record the statement would run again.
    expect((await failure(run(client))).message).toMatch(/relation "later_id_idx" already exists/);
    await client.query(record as string);
    await run(client);
    expect(await has(client, 'users_name_idx')).toBe(true);
    expect((await run(client)).steps).toEqual([]);
  });

  it('every statement recorded and the row not completed: the error says so, and the next run only completes it', async () => {
    const client = await halfway();
    await client.query('CREATE TABLE later (id integer)');
    const holder = await connect();
    const query = client.query.bind(client);
    let locked = false;
    jest.spyOn(client, 'query').mockImplementation((async (...args: Parameters<Client['query']>) => {
      if (!locked && typeof args[0] === 'string' && args[0].includes('"applied_at" = now()')) {
        locked = true;
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE drizzle.__drizzle_migrations IN SHARE MODE');
      }
      return query(...args);
    }) as never);
    const error = await failure(
      run(client, { lockTimeoutMs: 200, lockTimeoutRetry: { attempts: 1, backoffMs: 1 } }),
    );
    await holder.query('COMMIT');
    jest.restoreAllMocks();
    expect(error.message).toMatch(/lock timeout/);
    expect(locked).toBe(true);
    expect(error.message).toMatch(/repeating continues after them/);
    expect((await run(client)).steps).toHaveLength(1);
    expect((await rows(client)).every((row) => row.applied && row.applied_statements === null)).toBe(true);
  });

  it('the index of a partitioned table waits for its partitions: not to be dropped, and the next run attaches them', async () => {
    state.folder = writeMigrations([
      {
        tag: 'parts',
        statements: [
          'CREATE TABLE p (id integer) PARTITION BY RANGE (id)',
          'CREATE TABLE p1 PARTITION OF p FOR VALUES FROM (0) TO (10)',
        ],
      },
      {
        tag: 'idx',
        statements: [
          '-- drizzle:no-transaction\nCREATE INDEX p_idx ON ONLY p (id)',
          'CREATE INDEX CONCURRENTLY p1_idx ON p1 (id)',
          'SELECT count(*) FROM later',
          'ALTER INDEX p_idx ATTACH PARTITION p1_idx',
        ],
      },
    ]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    const { message } = await failure(run(client, { cleanupInvalidIndexes: true }));
    expect(message).toMatch(/relation "later" does not exist/);
    expect(message).not.toMatch(/INVALID/);
    await client.query('CREATE TABLE later (id integer)');
    await run(client);
    expect(state.lines).toContainEqual(expect.stringMatching(/p_idx \(p\) is INVALID until its partitions/));
    const { rows: valid } = await client.query(
      "SELECT indisvalid FROM pg_index WHERE indexrelid = 'p_idx'::regclass",
    );
    expect(valid).toEqual([{ indisvalid: true }]);
  });

  it('every statement recorded and a partition still without an index: ATTACH, never DROP, and then the row is completed', async () => {
    state.folder = writeMigrations([
      {
        tag: 'parts',
        statements: [
          'CREATE TABLE p (id integer) PARTITION BY RANGE (id)',
          'CREATE TABLE p1 PARTITION OF p FOR VALUES FROM (0) TO (10)',
          'CREATE TABLE p2 PARTITION OF p FOR VALUES FROM (10) TO (20)',
        ],
      },
      {
        tag: 'idx',
        statements: [
          '-- drizzle:no-transaction\nCREATE UNIQUE INDEX p_idx ON ONLY p (id)',
          'CREATE UNIQUE INDEX CONCURRENTLY p1_idx ON p1 (id)',
          'ALTER INDEX p_idx ATTACH PARTITION p1_idx',
        ],
      },
    ]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    for (const attempt of [1, 2]) {
      const { message } = await failure(run(client));
      expect([attempt, message]).toEqual([attempt, expect.stringMatching(/Partitions without one: p2/)]);
      expect(message).toMatch(/ALTER INDEX "public"."p_idx" ATTACH PARTITION/);
      expect(message).not.toMatch(/DROP|IF NOT EXISTS skipped/);
    }
    await client.query('CREATE UNIQUE INDEX p2_idx ON p2 (id)');
    await client.query('ALTER INDEX p_idx ATTACH PARTITION p2_idx');
    await run(client);
    expect((await rows(client)).every((row) => row.applied && row.applied_statements === null)).toBe(true);
  });

  it('every statement recorded and a plain index INVALID: REINDEX, not DROP', async () => {
    const client = await halfway();
    await client.query('CREATE TABLE later (id integer)');
    const query = client.query.bind(client);
    jest.spyOn(client, 'query').mockImplementation((async (...args: Parameters<Client['query']>) => {
      const result = await query(...args);
      if (typeof args[0] === 'string' && args[0].includes('users_name_idx ON')) {
        await query("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'users_name_idx'::regclass");
      }
      return result;
    }) as never);
    const { message } = await failure(run(client));
    jest.restoreAllMocks();
    expect(message).toContain('REINDEX INDEX CONCURRENTLY "public"."users_name_idx"');
    expect(message).not.toMatch(/DROP INDEX/);
    await client.query('REINDEX INDEX CONCURRENTLY users_name_idx');
    await run(client);
    expect((await rows(client)).every((row) => row.applied)).toBe(true);
  });

  it('an INVALID index of the same name in another schema is not the one to drop', async () => {
    state.folder = writeMigrations([
      {
        tag: 'users',
        statements: [
          'CREATE SCHEMA archive',
          'CREATE TABLE users (id integer)',
          'CREATE TABLE archive.users (id integer)',
          'CREATE UNIQUE INDEX users_id_idx ON archive.users (id)',
          'INSERT INTO users VALUES (1), (1)',
        ],
      },
      {
        tag: 'key',
        statements: [
          '-- drizzle:no-transaction\nCREATE UNIQUE INDEX CONCURRENTLY "users_id_idx" ON "public"."users" ("id")',
        ],
      },
    ]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    await failure(run(client, { cleanupInvalidIndexes: true }));
    await client.query(
      "UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'archive.users_id_idx'::regclass",
    );
    const { message } = await failure(run(client));
    expect(message).toContain('REINDEX INDEX CONCURRENTLY "archive"."users_id_idx"');
    expect(message).not.toContain('DROP INDEX');
  });

  it('the index of a partitioned table built and never recorded (a killed process): DROP without CONCURRENTLY', async () => {
    state.folder = writeMigrations([
      { tag: 'parts', statements: ['CREATE TABLE p (id integer) PARTITION BY RANGE (id)'] },
      {
        tag: 'idx',
        statements: [
          '-- drizzle:no-transaction\nSELECT count(*) FROM later',
          'CREATE INDEX p_idx ON ONLY p (id)',
        ],
      },
      { tag: 'last', statements: ['CREATE TABLE p1 PARTITION OF p FOR VALUES FROM (0) TO (10)'] },
    ]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    await failure(run(client));
    await client.query('CREATE TABLE later (id integer)');
    await client.query('CREATE TABLE p0 PARTITION OF p FOR VALUES FROM (10) TO (20)');
    await client.query('CREATE INDEX p_idx ON ONLY p (id)');
    const { message } = await failure(run(client));
    expect(message).toContain('DROP INDEX "public"."p_idx"');
    expect(message).not.toMatch(/ATTACH PARTITION|DROP INDEX CONCURRENTLY/);
  });

  it('a halfway migration older than an applied one: the refusal does not say to rename it, allowOutOfOrder continues it', async () => {
    const client = await halfway();
    await client.query('CREATE TABLE later (id integer)');
    const folder = state.folder;
    state.folder = writeMigrations([USERS, NAME, { tag: 'newer', statements: ['CREATE TABLE newer ()'] }]);
    removeFolder(folder);
    await client.query(
      "INSERT INTO drizzle.__drizzle_migrations (hash, created_at, name) VALUES ('h', 1700000002000, $1)",
      [migrationNames.of('newer')],
    );
    const error = await failure(run(client));
    expect(error).toMatchObject({ outcome: 'refused', reason: 'out-of-order' });
    expect(error.message).toContain(`Do not rename ${migrationNames.of('name')}`);
    await run(client, { allowOutOfOrder: true });
    expect(await has(client, 'users_name_idx')).toBe(true);
  });

  it('a migration older than the halfway one: out of order, in the run and in the plan', async () => {
    const client = await halfway();
    await client.query('CREATE TABLE later (id integer)');
    const folder = state.folder;
    const at = 1_700_000_000_000;
    state.folder = writeMigrations([
      { ...USERS, when: at },
      { ...NAME, when: at + 1000 },
      { tag: 'a_branch', statements: ['CREATE TABLE branch ()'], when: at + 1000 },
    ]);
    removeFolder(folder);
    const branch = migrationNames.of('a_branch');
    expect(branch < migrationNames.of('name')).toBe(true);
    const error = await failure(run(client));
    expect(error).toMatchObject({ outcome: 'refused', reason: 'out-of-order' });
    expect(error.message).not.toContain('Do not rename');
    expect((await planMigrations(client, { migrationsFolder: state.folder })).outOfOrder).toEqual([branch]);
    expect(await has(client, 'branch')).toBe(false);
  });

  it('the directive and the breakpoint on one line, as drizzle reads it', async () => {
    state.folder = writeMigrations([
      USERS,
      {
        tag: 'idx',
        statements: [
          '-- drizzle:no-transaction --> statement-breakpoint\nCREATE INDEX CONCURRENTLY users_idx ON users (id)',
        ],
      },
    ]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    await run(client);
    expect(await has(client, 'users_idx')).toBe(true);
  });

  it('IF NOT EXISTS skipped another index: the statement is not recorded, and the next run does not pass over it', async () => {
    state.folder = writeMigrations([
      USERS,
      {
        tag: 'idx',
        statements: [
          '-- drizzle:no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS users_idx ON users (id)',
        ],
      },
    ]);
    const client = await connect();
    await drizzleRc7.createTable(client);
    const beforeMigrate = async (): Promise<void> => {
      await client.query('CREATE TABLE IF NOT EXISTS users_shadow (id integer)');
    };
    await client.query('CREATE TABLE users (id integer)');
    await client.query('CREATE INDEX users_idx ON users ((id + 1))');
    writeFileSync(file('users'), 'SELECT 1');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const error = await failure(run(client, { beforeMigrate }));
      expect(error.message).toMatch(/IF NOT EXISTS skipped the existing users_idx/);
      expect((await rows(client))[1]).toMatchObject({ applied: false, applied_statements: '[]' });
    }
    await client.query('DROP INDEX users_idx');
    await run(client);
    expect((await rows(client))[1]).toMatchObject({ applied: true, applied_statements: null });
  });
});
