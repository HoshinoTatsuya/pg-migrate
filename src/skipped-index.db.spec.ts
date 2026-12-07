import type { Client } from 'pg';

import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { parseCreateIndexIfNotExists } from './parse-create-index-if-not-exists';
import { runMigrations } from './run-migrations';
import { schemasCreatedIn } from './schemas-created-in';
import { migratorDatabase } from './testing/migrator-database';
import { writeMigrations } from './testing/test-database';
import type { MigrationsFolder } from './types/migrations-folder.type';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const BASE = 1_700_000_000_000;
const TABLE = {
  tag: '0000_people',
  when: BASE,
  statements: [
    'CREATE TABLE people (id integer PRIMARY KEY, email text, status text)',
    "INSERT INTO people SELECT g, 'p' || g || '@example.com', NULL FROM generate_series(1, 50) g",
  ],
};
const step = (statement: string) => ({
  tag: '0001_idx',
  when: BASE + 1000,
  statements: [`${NO_TRANSACTION_MARKER}\n${statement}`],
});

/** A folder in this run's layout that holds only the given statements (no database needed). */
const folderOf = (...statements: string[]): MigrationsFolder =>
  ({
    path: '',
    line: '0.45',
    migrations: statements.map((sql, index) => ({
      index,
      tag: `000${index}_x`,
      file: { sql: [sql], folderMillis: BASE + index, hash: String(index), bps: true, name: `000${index}_x` },
    })),
  }) as unknown as MigrationsFolder;

describe('parseCreateIndexIfNotExists', () => {
  it('reads the name as the catalog spells it, the table as written, UNIQUE and the rest', () => {
    expect(
      parseCreateIndexIfNotExists(
        '-- pg-migrate:no-transaction\nCREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS People_Email_Key ON "app"."People" (lower(email));',
      ),
    ).toEqual({ name: 'people_email_key', table: '"app"."People"', unique: true, rest: '(lower(email))' });
    expect(
      parseCreateIndexIfNotExists(
        'create index if not exists "Odd ""name""" on only items using btree (id) where status is null',
      ),
    ).toEqual({
      name: 'Odd "name"',
      table: 'items',
      unique: false,
      rest: 'using btree (id) where status is null',
    });
  });

  it('anything else is undefined: without IF NOT EXISTS, a comment inside the head, not an index', () => {
    expect(parseCreateIndexIfNotExists('CREATE INDEX CONCURRENTLY x ON t (a)')).toBeUndefined();
    expect(parseCreateIndexIfNotExists('CREATE INDEX /* c */ IF NOT EXISTS x ON t (a)')).toBeUndefined();
    expect(parseCreateIndexIfNotExists('CREATE TABLE IF NOT EXISTS x (a integer)')).toBeUndefined();
  });
});

describe('schemasCreatedIn', () => {
  it('the schemas the folder creates or renames to, as the catalog spells them; not comments, not AUTHORIZATION', () => {
    expect(
      schemasCreatedIn(
        folderOf(
          'CREATE SCHEMA "billing";',
          'create schema if not exists Audit',
          'ALTER SCHEMA "audit" RENAME TO "Audit Log"',
          '-- CREATE SCHEMA commented_out\nCREATE TABLE t (a integer)',
          'CREATE SCHEMA AUTHORIZATION someone',
        ),
      ),
    ).toEqual(['billing', 'audit', 'Audit Log']);
  });
});

/**
 * `IF NOT EXISTS` compares names only. A step outside a transaction is recorded as applied only if the
 * relation Postgres skipped to is the valid index the statement describes, in whichever schema it lives.
 */
describeDb('a CREATE INDEX … IF NOT EXISTS that Postgres skipped [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);

  const recorded = async (client: Client): Promise<number> =>
    Number((await client.query('SELECT count(*) AS n FROM drizzle.__drizzle_migrations')).rows[0].n);
  /** The table in one run, then `before` by hand, then the step in a second run. */
  const deployOver = async (before: string, statement: string, schemaSetup: string[] = []) => {
    const client = await connect();
    for (const sql of schemaSetup) {
      await client.query(sql);
    }
    state.folder = writeMigrations([TABLE]);
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    await client.query(before).catch(() => undefined);
    state.folder = writeMigrations([TABLE, step(statement)]);
    const result = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    return { client, failure: result };
  };

  it('a valid NON-unique index with the name of a UNIQUE one: refused, not recorded, both definitions named', async () => {
    const { client, failure } = await deployOver(
      'CREATE INDEX people_email_key ON people (email)',
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS people_email_key ON people (email)',
    );
    expect(failure?.message).toContain('not recorded in the journal');
    expect(failure?.message).toContain('IF NOT EXISTS skipped the existing people_email_key');
    expect(failure?.message).toContain(
      'it is btree (email), and the statement describes UNIQUE btree (email)',
    );
    expect(await recorded(client)).toBe(1);
  });

  it('a valid index with that name on another column: refused', async () => {
    const { client, failure } = await deployOver(
      'CREATE INDEX people_todo_idx ON people (email)',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS people_todo_idx ON people (id) WHERE status IS NULL',
    );
    expect(failure?.message).toContain(
      'it is btree (email), and the statement describes btree (id) WHERE (status IS NULL)',
    );
    expect(await recorded(client)).toBe(1);
  });

  it('the same index built by hand before the deploy (expression, predicate, INCLUDE): recorded, no refusal', async () => {
    const { client, failure } = await deployOver(
      'CREATE UNIQUE INDEX people_lower_email_key ON people USING btree (lower(email)) INCLUDE (id) WHERE status IS NULL',
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS people_lower_email_key ON people (LOWER( email )) INCLUDE (id) WHERE (status is null);',
    );
    expect(failure).toBeUndefined();
    expect(await recorded(client)).toBe(2);
  });

  it('an INVALID index of the same definition in a schema the INVALID-index check does not cover: refused with REINDEX', async () => {
    const client = await connect();
    await client.query('CREATE SCHEMA billing');
    await client.query('CREATE TABLE billing.invoices (id integer, number text)');
    await client.query("INSERT INTO billing.invoices VALUES (1, 'a'), (2, 'a')");
    // A failed build (the duplicate) leaves the index INVALID, outside `public` and the migrations schema.
    await client
      .query('CREATE UNIQUE INDEX CONCURRENTLY invoices_number_key ON billing.invoices (number)')
      .catch(() => undefined);
    state.folder = writeMigrations([
      step('CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS invoices_number_key ON billing.invoices (number)'),
    ]);
    const failure = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(failure?.message).toContain('it is the index the statement describes, and it is INVALID');
    expect(failure?.message).toContain('REINDEX INDEX CONCURRENTLY "billing"."invoices_number_key"');
    expect(await recorded(client)).toBe(0);
  });

  it('a relation with that name that is not an index: refused', async () => {
    const { client, failure } = await deployOver(
      'CREATE TABLE people_email_idx (x integer)',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS people_email_idx ON people (email)',
    );
    expect(failure?.message).toContain('"public"."people_email_idx" exists and is not an index');
    expect(await recorded(client)).toBe(1);
  });

  it('a skip of a statement the check cannot read is a refusal, not a pass', async () => {
    const { client, failure } = await deployOver(
      'CREATE INDEX people_email_idx ON people (email)',
      'CREATE INDEX /* why */ CONCURRENTLY IF NOT EXISTS people_email_idx ON people (email)',
    );
    expect(failure?.message).toContain('could not read the statement');
    expect(await recorded(client)).toBe(1);
  });

  it('a schema the folder creates is checked for INVALID indexes before any change, without listing it', async () => {
    const client = await connect();
    const schemaTable = {
      tag: '0000_billing',
      when: BASE,
      statements: ['CREATE SCHEMA "billing"', 'CREATE TABLE "billing"."invoices" (id integer, number text)'],
    };
    state.folder = writeMigrations([schemaTable]);
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    await client.query("INSERT INTO billing.invoices VALUES (1, 'a'), (2, 'a')");
    await client
      .query('CREATE UNIQUE INDEX CONCURRENTLY invoices_number_key ON billing.invoices (number)')
      .catch(() => undefined);
    state.folder = writeMigrations([
      schemaTable,
      {
        tag: '0001_note',
        when: BASE + 1000,
        statements: ['ALTER TABLE billing.invoices ADD COLUMN note text'],
      },
    ]);
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }),
    ).rejects.toThrow('INVALID indexes in schema billing: invoices_number_key (table invoices)');
    expect(await recorded(client)).toBe(1);
  });

  it('the refusal explains 42P10 for a unique index only; a non-unique one gets its own reason', async () => {
    const client = await connect();
    state.folder = writeMigrations([TABLE]);
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    await client.query("UPDATE people SET email = 'same' WHERE id <= 2");
    await client
      .query('CREATE UNIQUE INDEX CONCURRENTLY people_email_key ON people (email)')
      .catch(() => undefined);
    const unique = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(unique?.message).toContain('conflict target on people_email_key answers 42P10');
    expect(unique?.message).toContain('will not rebuild while the table has duplicates');
    expect(unique?.message).toContain('Every deploy stops here');
    await client.query('DROP INDEX people_email_key');
    // A non-unique build that fails in its first pass (division by zero) stays INVALID just the same.
    await client
      .query('CREATE INDEX CONCURRENTLY people_status_idx ON people ((1 / (id - id)))')
      .catch(() => undefined);
    const plain = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log }).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(plain?.message).toContain('INVALID indexes in schema public: people_status_idx');
    expect(plain?.message).toContain('No query uses an INVALID index');
    expect(plain?.message).not.toContain('42P10');
    expect(plain?.message).not.toContain('duplicates of its key');
  });

  it('an INVALID index found only by the check after the run: the refusal says the migrations are applied', async () => {
    const client = await connect();
    state.folder = writeMigrations([TABLE]);
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    await client.query("UPDATE people SET email = 'same' WHERE id <= 2");
    state.folder = writeMigrations([
      TABLE,
      { tag: '0001_note', when: BASE + 1000, statements: ['ALTER TABLE people ADD COLUMN note text'] },
    ]);
    const failure = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      // Another session's build fails while the run goes on: after the check before, before the check after.
      beforeMigrate: async (session) => {
        await session
          .query('CREATE UNIQUE INDEX CONCURRENTLY people_email_key ON people (email)')
          .catch(() => undefined);
      },
    }).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(failure?.message).toContain('the migrations of this run are applied and recorded');
    expect(await recorded(client)).toBe(2);
  });
});
