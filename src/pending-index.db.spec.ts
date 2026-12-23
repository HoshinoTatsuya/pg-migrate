import type { Client } from 'pg';

import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { requiredIndexes } from './required-indexes';
import { runMigrations } from './run-migrations';
import { migrationNames } from './testing/migration-names';
import { migratorDatabase } from './testing/migrator-database';
import { writeMigrations } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const BASE = 1_700_000_000_000;
const TABLE = {
  tag: '0000_dup',
  when: BASE,
  statements: ['CREATE TABLE dup (k integer)', 'INSERT INTO dup VALUES (1), (1)'],
};
const step = (...statements: string[]) => ({
  tag: '0001_key',
  when: BASE + 1000,
  statements: [`${NO_TRANSACTION_MARKER}\n${statements[0] ?? ''}`, ...statements.slice(1)],
});

describe('requiredIndexes: the indexes that have to exist for the statement to pass', () => {
  const long = `long_${'x'.repeat(70)}`;
  it.each([
    ['DROP INDEX "dup_key";', ['dup_key']],
    [
      '-- a comment\nDROP INDEX CONCURRENTLY "my svc"."Odd ""q""" , Plain_Idx CASCADE;',
      ['my svc.Odd "q"', 'plain_idx'],
    ],
    ['drop index a.b.c, d', ['b.c', 'd']],
    ['/* changed /* twice */ */ DROP INDEX dup_key', ['dup_key']],
    ['ALTER TABLE dup ALTER COLUMN v DROP NOT NULL;\nDROP INDEX dup_key;', ['dup_key']],
    ['ALTER INDEX dup_key RENAME TO dup_key_old', ['dup_key']],
    ['REINDEX (VERBOSE) INDEX CONCURRENTLY dup_key', ['dup_key']],
    ["COMMENT ON INDEX dup_key IS 'x'", ['dup_key']],
    [`DROP INDEX "${long}"`, [long.slice(0, 63)]],
    // Passes without the index.
    ['DROP INDEX IF EXISTS dup_key', []],
    ['ALTER INDEX IF EXISTS dup_key RENAME TO dup_key_old', []],
    // Not code.
    ["SELECT 'DROP INDEX dup_key'", []],
    ['-- DROP INDEX dup_key\nSELECT 1', []],
    ['DROP TABLE dup', []],
    ['CREATE INDEX x ON dup (k)', []],
  ])('%s', (statement, names) => {
    expect(
      requiredIndexes(statement).map(({ schema, index }) => (schema === null ? index : `${schema}.${index}`)),
    ).toEqual(names);
  });
});

/**
 * An INVALID index left by a migration that is not recorded as applied. REINDEX makes it valid, and then a CREATE
 * INDEX without IF NOT EXISTS (what drizzle-kit writes) fails with 42P07 on every deploy.
 */
describeDb('the INVALID index of a migration that is not applied [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);
  const run = (client: Client) =>
    runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
  const refusal = async (client: Client): Promise<string> =>
    run(client).then(
      () => 'applied',
      (error: Error) => error.message,
    );
  /** The folder is deployed, the build fails on the duplicate and leaves the index INVALID; the duplicate is gone. */
  const failedDeploy = async (...statements: string[]): Promise<Client> => {
    state.folder = writeMigrations([TABLE, step(...statements)]);
    const client = await connect();
    expect(await refusal(client)).toMatch(/could not create unique index "dup_key"/);
    await client.query('DELETE FROM dup WHERE ctid = (SELECT min(ctid) FROM dup)');
    return client;
  };

  it('without IF NOT EXISTS: DROP, not REINDEX; after REINDEX the statement fails with 42P07, after DROP the deploy passes', async () => {
    const client = await failedDeploy('CREATE UNIQUE INDEX CONCURRENTLY "dup_key" ON "dup" ("k")');
    const message = await refusal(client);
    expect(message).toContain(`dup_key (migration ${migrationNames.of('0001_key')}): created by a migration`);
    expect(message).toContain('DROP INDEX CONCURRENTLY "public"."dup_key"');
    expect(message).not.toContain('REINDEX INDEX CONCURRENTLY "public"."dup_key"');
    expect(message).toContain('recorded without being run (a baseline)');
    expect(message).toContain('SET enable_indexscan = off');

    await client.query('REINDEX INDEX CONCURRENTLY dup_key');
    expect(await refusal(client)).toMatch(/relation "dup_key" already exists/);
    await client.query('DROP INDEX CONCURRENTLY dup_key');
    expect(await refusal(client)).toBe('applied');
  });

  it('with IF NOT EXISTS: REINDEX, and after it the deploy passes', async () => {
    const client = await failedDeploy(
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "dup_key" ON "dup" ("k")',
    );
    const message = await refusal(client);
    expect(message).toContain('REINDEX INDEX CONCURRENTLY "public"."dup_key"');
    expect(message).not.toContain('DROP INDEX');
    await client.query('REINDEX INDEX CONCURRENTLY dup_key');
    expect(await refusal(client)).toBe('applied');
  });

  it('DROP INDEX before CREATE INDEX (a changed index of drizzle-kit): REINDEX, and after it the deploy passes', async () => {
    state.folder = writeMigrations([TABLE]);
    const setup = await connect();
    await run(setup);
    await setup.query('CREATE INDEX dup_key ON dup (k)');
    const client = await failedDeploy(
      'DROP INDEX "dup_key";',
      'CREATE UNIQUE INDEX CONCURRENTLY "dup_key" ON "dup" ("k");',
    );
    const message = await refusal(client);
    expect(message).toContain('REINDEX INDEX CONCURRENTLY "public"."dup_key"');
    expect(message).not.toContain('DROP INDEX CONCURRENTLY "public"."dup_key"');
    await client.query('REINDEX INDEX CONCURRENTLY dup_key');
    expect(await refusal(client)).toBe('applied');
  });

  it('an index of the same name in another schema, and an index of an applied migration: REINDEX', async () => {
    state.folder = writeMigrations([TABLE, step('CREATE INDEX CONCURRENTLY "dup_key" ON "dup" ("k")')]);
    const client = await connect();
    await run(client);
    await client.query("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'dup_key'::regclass");
    expect(await refusal(client)).toContain('REINDEX INDEX CONCURRENTLY "public"."dup_key"');
    await client.query('DROP INDEX dup_key');

    await client.query('CREATE SCHEMA other');
    await client.query('CREATE TABLE other.dup (k integer)');
    await client.query('CREATE INDEX later ON other.dup (k)');
    await client.query("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'other.later'::regclass");
    state.folder = writeMigrations([
      TABLE,
      step('CREATE INDEX CONCURRENTLY "dup_key" ON "dup" ("k")'),
      { tag: '0002_later', when: BASE + 2000, statements: ['CREATE INDEX "later" ON "dup" ("k")'] },
    ]);
    const message = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      invalidIndexSchemas: ['other'],
    }).then(
      () => 'applied',
      (error: Error) => error.message,
    );
    expect(message).toContain('REINDEX INDEX CONCURRENTLY "other"."later"');
  });

  const DROP = 'DROP INDEX CONCURRENTLY "public"."dup_key"';
  const REINDEX = 'REINDEX INDEX CONCURRENTLY "public"."dup_key"';
  const CREATE = 'CREATE UNIQUE INDEX CONCURRENTLY "dup_key" ON "dup" ("k")';

  it.each([
    ['the second statement of a step', 'ALTER TABLE dup ALTER COLUMN k DROP NOT NULL;\nDROP INDEX dup_key;'],
    ['after a block comment', '/* changed */ DROP INDEX dup_key;'],
  ])('DROP INDEX before CREATE INDEX, %s: REINDEX, and after it the deploy passes', async (_name, drop) => {
    state.folder = writeMigrations([TABLE]);
    const setup = await connect();
    await run(setup);
    await setup.query('CREATE INDEX dup_key ON dup (k)');
    const client = await failedDeploy(drop, CREATE);
    const message = await refusal(client);
    expect(message).toContain(REINDEX);
    expect(message).not.toContain(DROP);
    await client.query('REINDEX INDEX CONCURRENTLY dup_key');
    expect(await refusal(client)).toBe('applied');
  });

  it('ALTER INDEX … RENAME of the INVALID index before CREATE INDEX: REINDEX, and after it the deploy passes', async () => {
    state.folder = writeMigrations([TABLE]);
    const client = await connect();
    await run(client);
    await client.query('CREATE INDEX dup_key ON dup (k)');
    await client.query("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'dup_key'::regclass");
    state.folder = writeMigrations([
      TABLE,
      {
        tag: '0001_key',
        when: BASE + 1000,
        statements: [
          'ALTER INDEX "dup_key" RENAME TO "dup_key_old"',
          'CREATE INDEX "dup_key" ON "dup" ("k")',
        ],
      },
    ]);
    const message = await refusal(client);
    expect(message).toContain(REINDEX);
    expect(message).not.toContain(DROP);
    await client.query('REINDEX INDEX CONCURRENTLY dup_key');
    expect(await refusal(client)).toBe('applied');
  });

  it('DROP INDEX of the same name in another schema: DROP, and after it the deploy passes', async () => {
    const setup = await connect();
    await setup.query('CREATE SCHEMA other');
    await setup.query('CREATE TABLE other.dup (k integer)');
    await setup.query('CREATE INDEX dup_key ON other.dup (k)');
    const client = await failedDeploy('DROP INDEX "other"."dup_key"', CREATE);
    // The step runs again from its first statement, which has nothing to drop any more.
    await client.query('CREATE INDEX dup_key ON other.dup (k)');
    const message = await refusal(client);
    expect(message).toContain(DROP);
    expect(message).not.toContain(REINDEX);
    await client.query('DROP INDEX CONCURRENTLY public.dup_key');
    expect(await refusal(client)).toBe('applied');
  });

  it('a name longer than 63 bytes, a block comment before CREATE INDEX: DROP, and after it the deploy passes', async () => {
    const long = `dup_key${'_long'.repeat(14)}`;
    const cut = long.slice(0, 63);
    state.folder = writeMigrations([
      TABLE,
      step(`/* one row per k */\nCREATE UNIQUE INDEX CONCURRENTLY "${long}" ON "dup" ("k")`),
    ]);
    const client = await connect();
    expect(await refusal(client)).toMatch(/could not create unique index/);
    await client.query('DELETE FROM dup WHERE ctid = (SELECT min(ctid) FROM dup)');
    expect(await refusal(client)).toContain(`DROP INDEX CONCURRENTLY "public"."${cut}"`);
    await client.query(`DROP INDEX CONCURRENTLY "${cut}"`);
    expect(await refusal(client)).toBe('applied');
  });

  it('an index the same file built before the failure is named too: without dropping it the next run fails', async () => {
    const client = await failedDeploy('CREATE INDEX CONCURRENTLY "dup_first" ON "dup" ("k")', CREATE);
    const message = await refusal(client);
    expect(message).toContain(DROP);
    expect(message).toContain('drop them too: DROP INDEX "public"."dup_first"');
    await client.query('DROP INDEX CONCURRENTLY dup_key');
    expect(await refusal(client)).toMatch(/relation "dup_first" already exists/);
    await client.query('DROP INDEX dup_first');
    expect(await refusal(client)).toBe('applied');
  });

  it('a file inside a transaction: the existing indexes of the file are not offered for dropping', async () => {
    const statements = [
      'CREATE TABLE dup (k integer)',
      'CREATE INDEX "dup_first" ON "dup" ("k")',
      'CREATE INDEX "dup_key" ON "dup" ("k")',
    ];
    const client = await connect();
    for (const statement of statements) {
      await client.query(statement);
    }
    await client.query("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'dup_key'::regclass");
    state.folder = writeMigrations([{ ...TABLE, statements }]);
    const message = await refusal(client);
    expect(message).toContain(DROP);
    expect(message).not.toContain('dup_first');
    expect(message).not.toContain('runs again from its first statement');
  });

  it('the index of a partitioned table: DROP INDEX without CONCURRENTLY, not ATTACH', async () => {
    const client = await connect();
    await client.query('CREATE TABLE ev (at integer) PARTITION BY RANGE (at)');
    await client.query('CREATE TABLE ev_1 PARTITION OF ev FOR VALUES FROM (0) TO (10)');
    await client.query('CREATE INDEX ev_at_idx ON ONLY ev (at)');
    state.folder = writeMigrations([TABLE, step('CREATE INDEX "ev_at_idx" ON ONLY "ev" ("at")', 'SELECT 1')]);
    const message = await refusal(client);
    expect(message).toContain('DROP INDEX "public"."ev_at_idx"');
    expect(message).not.toContain('ATTACH PARTITION');
    await client.query('DROP INDEX ev_at_idx');
  });
});
