import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { formatMigrationPlan } from './format-migration-plan';
import { MultiSchemaMigrationError } from './multi-schema-migration.error';
import { planMigrations } from './plan-migrations';
import { runMigrations } from './run-migrations';
import { runMigrationsForSchemas } from './run-migrations-for-schemas';
import { migrationNames } from './testing/migration-names';
import { migratorDatabase } from './testing/migrator-database';
import { writeMigrations } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const BASE = 1_700_000_000_000;
const TABLE = {
  tag: '0000_items',
  when: BASE,
  statements: [
    "CREATE TABLE items (id serial PRIMARY KEY, name varchar(128) NOT NULL, status text DEFAULT 'new' NOT NULL, added_at timestamp (0) with time zone DEFAULT now() NOT NULL, note text)",
    'CREATE INDEX items_name_idx ON items (name)',
  ],
};
const CIC = {
  tag: '0001_idx',
  when: BASE + 1000,
  statements: [
    `${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS items_status_idx ON items (status)`,
  ],
};
const COLUMN = {
  tag: '0002_col',
  when: BASE + 2000,
  statements: ['ALTER TABLE items ADD COLUMN extra integer'],
};

describeDb('plan, multi-schema run [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);

  it('plan: steps, kind, statement locks, and nothing applied', async () => {
    state.folder = writeMigrations([TABLE, CIC, COLUMN]);
    const client = await connect();
    const plan = await planMigrations(client, { migrationsFolder: state.folder });
    expect(plan.steps.map((step) => [step.kind, step.migrations.map((migration) => migration.tag)])).toEqual([
      ['transaction', [migrationNames.of('0000_items')]],
      ['no-transaction', [migrationNames.of('0001_idx')]],
      ['transaction', [migrationNames.of('0002_col')]],
    ]);
    expect(plan.outOfOrder).toEqual([]);
    expect(
      plan.steps.flatMap((step) => step.migrations.flatMap((m) => m.statements.map((s) => s.lock.mode))),
    ).toEqual(['—', 'SHARE', 'SHARE UPDATE EXCLUSIVE', 'ACCESS EXCLUSIVE']);
    const lines = formatMigrationPlan(plan);
    expect(lines[0]).toBe(`step 1 (transaction): ${migrationNames.of('0000_items')}`);
    expect(
      lines.some((line) => line.includes('CREATE INDEX items_name_idx') && line.includes('blocks writes')),
    ).toBe(true);
    expect((await client.query("SELECT to_regclass('items') AS t")).rows[0].t).toBeNull();
    expect(
      (await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') AS t")).rows[0].t,
    ).toBeNull();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    expect(formatMigrationPlan(await planMigrations(client, { migrationsFolder: state.folder }))).toEqual([
      'nothing to apply',
    ]);
  });

  it('multi-schema: the same migrations in every schema with its own journal; a failure gives a report for each', async () => {
    state.folder = writeMigrations([
      { tag: '0000_t', when: BASE, statements: ['CREATE TABLE notes (id integer)'] },
      {
        tag: '0001_idx',
        when: BASE + 1000,
        statements: [
          `${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS notes_id_idx ON notes (id)`,
        ],
      },
    ]);
    const client = await connect();
    const reports = await runMigrationsForSchemas(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      schemas: ['tenant_a', 'tenant_b'],
    });
    expect(reports.map((report) => [report.schema, report.status])).toEqual([
      ['tenant_a', 'applied'],
      ['tenant_b', 'applied'],
    ]);
    for (const schema of ['tenant_a', 'tenant_b']) {
      expect(
        (await client.query('SELECT to_regclass($1) AS t', [`${schema}.notes`])).rows[0].t,
      ).not.toBeNull();
      expect(
        (await client.query('SELECT to_regclass($1) AS t', [`${schema}.notes_id_idx`])).rows[0].t,
      ).not.toBeNull();
      const journal = await client.query(`SELECT count(*)::int AS n FROM ${schema}.__drizzle_migrations`);
      expect(journal.rows[0].n).toBe(2);
    }
    expect((await client.query("SELECT to_regclass('public.notes') AS t")).rows[0].t).toBeNull();
    expect((await client.query('SHOW search_path')).rows[0].search_path).toBe('"$user", public');
    // The table already exists in tenant_c: the first migration fails, tenant_d does not start.
    await client.query('CREATE SCHEMA tenant_c');
    await client.query('CREATE TABLE tenant_c.notes (id integer)');
    const failure = await runMigrationsForSchemas(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      schemas: ['tenant_a', 'tenant_c', 'tenant_d'],
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MultiSchemaMigrationError);
    expect(
      (failure as MultiSchemaMigrationError).reports.map((report) => [report.schema, report.status]),
    ).toEqual([
      ['tenant_a', 'applied'],
      ['tenant_c', 'failed'],
      ['tenant_d', 'not-started'],
    ]);
    const all = await runMigrationsForSchemas(client, {
      lockKey: 'k',
      migrationsFolder: state.folder,
      log,
      schemas: ['tenant_c', 'tenant_d'],
      continueOnError: true,
    }).catch((error: unknown) => error as MultiSchemaMigrationError);
    expect(
      (all as MultiSchemaMigrationError).reports.map((report) => [report.schema, report.status]),
    ).toEqual([
      ['tenant_c', 'failed'],
      ['tenant_d', 'applied'],
    ]);
  });
});
