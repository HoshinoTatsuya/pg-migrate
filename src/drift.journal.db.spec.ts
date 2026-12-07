import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { detectSchemaDrift } from './detect-schema-drift';
import { runMigrations } from './run-migrations';
import { migratorDatabase } from './testing/migrator-database';
import { writeMigrations } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const BASE = 1_700_000_000_000;
const TABLE = {
  tag: '0000_items',
  when: BASE,
  statements: [
    "CREATE TABLE items (id serial PRIMARY KEY, name varchar(128) NOT NULL, status text DEFAULT 'new' NOT NULL, added_at timestamp (0) with time zone DEFAULT now() NOT NULL, note text, name_length integer GENERATED ALWAYS AS (length(name)) STORED)",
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

/** drizzle-kit snapshot (version 7) of the last migration, as drizzle-kit writes it. */
const SNAPSHOT = {
  id: 'x',
  prevId: 'y',
  version: '7',
  dialect: 'postgresql',
  tables: {
    'public.items': {
      name: 'items',
      schema: '',
      columns: {
        id: { name: 'id', type: 'serial', primaryKey: true, notNull: true },
        name: { name: 'name', type: 'varchar(128)', primaryKey: false, notNull: true },
        status: { name: 'status', type: 'text', primaryKey: false, notNull: true, default: "'new'" },
        added_at: {
          name: 'added_at',
          type: 'timestamp (0) with time zone',
          primaryKey: false,
          notNull: true,
          default: 'now()',
        },
        note: { name: 'note', type: 'text', primaryKey: false, notNull: false },
        // A generated column: the catalog keeps its expression where a DEFAULT would be (atthasdef).
        name_length: {
          name: 'name_length',
          type: 'integer',
          primaryKey: false,
          notNull: false,
          generated: { as: 'length(name)', type: 'stored' },
        },
        extra: { name: 'extra', type: 'integer', primaryKey: false, notNull: false },
      },
      indexes: {
        items_name_idx: {
          name: 'items_name_idx',
          columns: [],
          isUnique: false,
          concurrently: false,
          method: 'btree',
          with: {},
        },
        items_status_idx: {
          name: 'items_status_idx',
          columns: [],
          isUnique: false,
          concurrently: true,
          method: 'btree',
          with: {},
        },
      },
      foreignKeys: {},
      compositePrimaryKeys: {},
      uniqueConstraints: {},
      policies: {},
      checkConstraints: {},
      isRLSEnabled: false,
    },
  },
  enums: {},
  schemas: {},
  sequences: {},
  roles: {},
  policies: {},
  views: {},
  _meta: { columns: {}, schemas: {}, tables: {} },
};

/**
 * drizzle-kit 0.x folders only (the run of jest.config.js); 1.x folders (a schema rebuilt from the base
 * snapshot and the diffs) are drift.folders.db.spec.ts.
 */
describeDb('schema drift [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);

  it('drift against the snapshot: no drift after migrations; manual changes are each named', async () => {
    state.folder = writeMigrations([TABLE, CIC, COLUMN]);
    writeFileSync(join(state.folder, 'meta', '0002_snapshot.json'), JSON.stringify(SNAPSHOT));
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
    expect(await detectSchemaDrift(client, { migrationsFolder: state.folder })).toEqual([]);
    // Manual changes in production bypassing migrations.
    await client.query('ALTER TABLE items ADD COLUMN hotfix text');
    await client.query('ALTER TABLE items ALTER COLUMN name DROP NOT NULL');
    await client.query('ALTER TABLE items ALTER COLUMN status DROP DEFAULT');
    await client.query('ALTER TABLE items ALTER COLUMN extra TYPE bigint');
    await client.query('DROP INDEX items_status_idx');
    await client.query('CREATE INDEX items_note_idx ON items (note)');
    await client.query('CREATE TABLE manual (x integer)');
    const drift = await detectSchemaDrift(client, { migrationsFolder: state.folder });
    expect(new Set(drift.map((item) => JSON.stringify(item)))).toEqual(
      new Set(
        [
          { kind: 'column-nullability', object: 'public.items.name', expected: 'NOT NULL', actual: 'NULL' },
          {
            kind: 'column-default',
            object: 'public.items.status',
            expected: 'DEFAULT',
            actual: 'no DEFAULT',
          },
          { kind: 'column-type', object: 'public.items.extra', expected: 'integer', actual: 'bigint' },
          { kind: 'extra-column', object: 'public.items.hotfix' },
          { kind: 'missing-index', object: 'public.items_status_idx' },
          { kind: 'extra-index', object: 'public.items_note_idx' },
          { kind: 'extra-table', object: 'public.manual' },
        ].map((item) => JSON.stringify(item)),
      ),
    );
    expect(drift).toHaveLength(7);
    expect(
      await detectSchemaDrift(client, { migrationsFolder: state.folder, ignoreTables: ['public.manual'] }),
    ).toHaveLength(6);
  });
});
