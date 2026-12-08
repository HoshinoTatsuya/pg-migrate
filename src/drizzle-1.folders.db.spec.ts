import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Client } from 'pg';

import { detectSchemaDrift } from './detect-schema-drift';
import { planMigrations } from './plan-migrations';
import { runMigrations } from './run-migrations';
import { migratorDatabase } from './testing/migrator-database';
import { createTestDatabase, removeFolder, writeMigrations } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

/**
 * A real drizzle-kit 1.0.0-rc.6 output: init, users.bio, users_bio_idx. The third was edited by hand into
 * `-- pg-migrate:no-transaction` + CREATE INDEX CONCURRENTLY (test-fixtures/drizzle-kit-1/app.schema.js).
 */
const FIXTURE = join(__dirname, '..', 'test-fixtures', 'drizzle-kit-1', 'app');
const NAMES = readdirSync(FIXTURE).sort();
const [INIT, BIO, BIO_IDX] = NAMES as [string, string, string];
const sha256 = (name: string): string =>
  createHash('sha256')
    .update(readFileSync(join(FIXTURE, name, 'migration.sql'), 'utf8'))
    .digest('hex');
const millisOf = (name: string): number =>
  Date.UTC(
    Number(name.slice(0, 4)),
    Number(name.slice(4, 6)) - 1,
    Number(name.slice(6, 8)),
    Number(name.slice(8, 10)),
    Number(name.slice(10, 12)),
    Number(name.slice(12, 14)),
  );
type Row = { id: number; hash: string; created_at: string; name: string | null; applied: boolean };
const LEGACY_TABLE =
  'CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)';

/**
 * drizzle-orm 1.x only (jest.drizzle-1.config.js): the drizzle-kit 1.x folder against drizzle's own
 * `migrate()`, in both directions, the in-place upgrade of a 0.45 migrations table, and the refusals that
 * exist only on this line.
 */
describeDb('drizzle-orm 1.x: folders, migrations table, agreement with drizzle [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);
  const extra: Array<{ drop(): Promise<void> }> = [];
  const temp: string[] = [];
  afterEach(async () => {
    for (const database of extra.splice(0)) {
      await database.drop();
    }
    for (const folder of temp.splice(0)) {
      removeFolder(folder);
    }
  });

  /** The fixture without its last `drop` migrations: what an older checkout of the application has. */
  const fixtureUpTo = (count: number): string => {
    const folder = mkdtempSync(join(tmpdir(), 'pg-migrate-fixture-'));
    temp.push(folder);
    cpSync(FIXTURE, folder, { recursive: true });
    for (const name of NAMES.slice(count)) {
      rmSync(join(folder, name), { recursive: true });
    }
    return folder;
  };
  const rows = async (client: Client): Promise<Row[]> =>
    (
      await client.query<Row>(
        'SELECT id, hash, created_at::text AS created_at, name, applied_at IS NOT NULL AS applied FROM drizzle.__drizzle_migrations ORDER BY id',
      )
    ).rows;
  const drizzleMigrate = async (client: Client, migrationsFolder: string): Promise<void> => {
    await migrate(drizzle({ client }), { migrationsFolder });
  };
  const second = async (): Promise<Client> => {
    const database = await createTestDatabase(adminUrl as string);
    extra.push(database);
    return connect(database.url);
  };

  it('a real drizzle-kit 1.x folder: steps by header, rows exactly as drizzle records them, drizzle then finds nothing to do', async () => {
    const client = await connect();
    const report = await runMigrations(client, { lockKey: 'k', migrationsFolder: FIXTURE, log });
    expect(report.steps.map((step) => [step.tags, step.kind])).toEqual([
      [[INIT, BIO], 'transaction'],
      [[BIO_IDX], 'no-transaction'],
    ]);
    expect(await rows(client)).toEqual(
      NAMES.map((name, index) => ({
        id: index + 1,
        hash: sha256(name),
        created_at: String(millisOf(name)),
        name,
        applied: true,
      })),
    );
    const index = await client.query(
      "SELECT indisvalid AS valid FROM pg_index WHERE indexrelid = 'public.users_bio_idx'::regclass",
    );
    expect(index.rows).toEqual([{ valid: true }]);
    // drizzle's own migrate() on the same folder: had it seen BIO_IDX as pending, CREATE INDEX CONCURRENTLY in
    // its transaction would fail (25001).
    await expect(drizzleMigrate(client, FIXTURE)).resolves.toBeUndefined();
    expect(await rows(client)).toHaveLength(3);
  });

  it('a database migrated by drizzle itself: pg-migrate applies only what drizzle did not, its plan agrees', async () => {
    const client = await connect();
    await drizzleMigrate(client, fixtureUpTo(2));
    const byDrizzle = await rows(client);
    expect(byDrizzle.map((row) => row.name)).toEqual([INIT, BIO]);
    const plan = await planMigrations(client, { migrationsFolder: FIXTURE });
    expect(plan.steps.map((step) => step.migrations.map((migration) => migration.tag))).toEqual([[BIO_IDX]]);
    expect(plan.outOfOrder).toEqual([]);
    const report = await runMigrations(client, { lockKey: 'k', migrationsFolder: FIXTURE, log });
    expect(report.steps.map((step) => step.tags)).toEqual([[BIO_IDX]]);
    expect((await rows(client)).slice(0, 2)).toEqual(byDrizzle);
    const again = await runMigrations(client, { lockKey: 'k', migrationsFolder: FIXTURE, log });
    expect(again.steps).toEqual([]);
  });

  it('a 0.45 migrations table is upgraded in place exactly as drizzle 1.x upgrades it, then the rest is applied', async () => {
    // Both databases: the first migration applied by drizzle-orm 0.45 (its `when` had milliseconds), the
    // migrations table in the 0.45 shape.
    const legacy = async (client: Client): Promise<void> => {
      await client.query('CREATE SCHEMA drizzle');
      await client.query(LEGACY_TABLE);
      await client.query('INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)', [
        sha256(INIT),
        millisOf(INIT) + 417,
      ]);
      for (const statement of readFileSync(join(FIXTURE, INIT, 'migration.sql'), 'utf8').split(
        '--> statement-breakpoint',
      )) {
        await client.query(statement);
      }
    };
    const ours = await connect();
    const theirs = await second();
    await legacy(ours);
    await legacy(theirs);
    const folder = fixtureUpTo(2);

    const report = await runMigrations(ours, { lockKey: 'k', migrationsFolder: folder, log });
    await drizzleMigrate(theirs, folder);
    // The upgrade is a change of its own: the report says so (a run with nothing pending would too).
    expect(report.journalUpgraded).toBe(true);
    expect((await runMigrations(ours, { lockKey: 'k', migrationsFolder: folder, log })).journalUpgraded).toBe(
      false,
    );

    const shape = async (client: Client) =>
      (
        await client.query(
          `SELECT column_name, data_type, column_default FROM information_schema.columns
            WHERE table_schema = 'drizzle' AND table_name = '__drizzle_migrations' ORDER BY ordinal_position`,
        )
      ).rows;
    expect(await shape(ours)).toEqual(await shape(theirs));
    expect((await shape(ours)).map((column) => column.column_name)).toEqual([
      'id',
      'hash',
      'created_at',
      'name',
      'applied_at',
    ]);
    expect(await rows(ours)).toEqual(await rows(theirs));
    expect(await rows(ours)).toEqual([
      // The upgraded row keeps its 0.45 created_at and gets applied_at NULL, as in drizzle's upgrade.
      { id: 1, hash: sha256(INIT), created_at: String(millisOf(INIT) + 417), name: INIT, applied: false },
      { id: 2, hash: sha256(BIO), created_at: String(millisOf(BIO)), name: BIO, applied: true },
    ]);
    expect(state.lines).toContain(
      'migrations table "drizzle"."__drizzle_migrations" upgraded to the drizzle-orm 1.x shape (name, applied_at): 1 row(s) named',
    );
  });

  it('a 0.45 table with a row no folder migration explains: a refusal, and nothing changed', async () => {
    const client = await connect();
    await client.query('CREATE SCHEMA drizzle');
    await client.query(LEGACY_TABLE);
    await client.query(
      "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('other-service', 1)",
    );
    await expect(runMigrations(client, { lockKey: 'k', migrationsFolder: FIXTURE, log })).rejects.toThrow(
      /0\.45 shape \(no name column\), and 1 of its rows \(ids: 1\) match no migration/,
    );
    // Control on drizzle: its own upgrade refuses the same table.
    const twin = await second();
    await twin.query('CREATE SCHEMA drizzle');
    await twin.query(LEGACY_TABLE);
    await twin.query(
      "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('other-service', 1)",
    );
    await expect(drizzleMigrate(twin, fixtureUpTo(2))).rejects.toThrow(/do not match any local migration/);
    const columns = await client.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'drizzle' ORDER BY ordinal_position",
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual(['id', 'hash', 'created_at']);
    expect((await client.query("SELECT to_regclass('public.users') AS t")).rows[0].t).toBeNull();
  });

  it('a row without a name whose hash is a pending migration (written by 0.45 after the upgrade): a refusal with the fix', async () => {
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: fixtureUpTo(2), log });
    // An older version of the application (drizzle-orm 0.45) applied the index and recorded it its own way.
    await client.query('CREATE INDEX users_bio_idx ON users (bio)');
    await client.query('INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)', [
      sha256(BIO_IDX),
      millisOf(BIO_IDX),
    ]);
    const failure = await runMigrations(client, { lockKey: 'k', migrationsFolder: FIXTURE, log }).then(
      () => new Error('a refusal was expected, but the call passed'),
      (error: unknown) => error as Error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toContain(`id 3 = ${BIO_IDX}`);
    const fix = /UPDATE .* WHERE id = 3/.exec(failure.message)?.[0];
    expect(fix).toBe(`UPDATE "drizzle"."__drizzle_migrations" SET name = '${BIO_IDX}' WHERE id = 3`);
    await client.query(fix as string);
    const report = await runMigrations(client, { lockKey: 'k', migrationsFolder: FIXTURE, log });
    expect(report.steps).toEqual([]);
  });

  it('a folder whose name has no 14-digit timestamp: a refusal before any query', async () => {
    const folder = writeMigrations([{ tag: '0000_a', statements: ['CREATE TABLE a (x integer)'] }]);
    temp.push(folder);
    const [name] = readdirSync(folder);
    cpSync(join(folder, name as string), join(folder, 'init'), { recursive: true });
    const client = await connect();
    await expect(runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log })).rejects.toThrow(
      /migration folder init .*must start with the 14-digit UTC timestamp/,
    );
    expect(
      (await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') AS t")).rows[0].t,
    ).toBeNull();
  });

  it('detectSchemaDrift on a drizzle-kit 1.x folder: the schema rebuilt from the base and the diffs, no drift', async () => {
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: FIXTURE, log });
    const snapshot = JSON.parse(readFileSync(join(FIXTURE, BIO_IDX, 'snapshot.json'), 'utf8')) as {
      type: string;
    };
    // Fixture control: the snapshot of a later migration really is a diff, not the schema.
    expect(snapshot.type).toBe('diff');
    expect(await detectSchemaDrift(client, { migrationsFolder: FIXTURE })).toEqual([]);
    // users_bio_idx exists only in the third snapshot's diff: a check against the base alone would miss it.
    await client.query('DROP INDEX users_bio_idx');
    expect(await detectSchemaDrift(client, { migrationsFolder: FIXTURE })).toEqual([
      { kind: 'missing-index', object: 'public.users_bio_idx' },
    ]);
  });
});
