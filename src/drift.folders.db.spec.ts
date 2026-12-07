import { cpSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Client } from 'pg';

import { detectSchemaDrift } from './detect-schema-drift';
import { runMigrationsForSchemas } from './run-migrations-for-schemas';
import { migratorDatabase } from './testing/migrator-database';
import { removeFolder } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

/**
 * A real drizzle-kit 1.0.0-rc.6 folder through renames of a table, a column, an enum and a schema, drops,
 * an ALTER TYPE, two branches and their merge, and a custom migration (test-fixtures/drizzle-kit-1/evolve;
 * its rebuild against drizzle-kit's own is src/kit-v1-state.spec.ts). Here: the rebuilt schema against
 * the database drizzle's own `migrate()` produced from the same folder.
 */
const FIXTURES = join(__dirname, '..', 'test-fixtures', 'drizzle-kit-1');
const EVOLVE = join(FIXTURES, 'evolve');
const NAMES = readdirSync(EVOLVE).sort();
const APP = join(FIXTURES, 'app');

/** drizzle-orm 1.x only (jest.drizzle-1.config.js): `detectSchemaDrift` on drizzle-kit 1.x folders. */
describeDb('detectSchemaDrift on drizzle-kit 1.x folders [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);
  const temp: string[] = [];
  afterEach(() => {
    for (const folder of temp.splice(0)) {
      removeFolder(folder);
    }
  });
  const upTo = (count: number): string => {
    const folder = mkdtempSync(join(tmpdir(), 'pg-migrate-evolve-'));
    temp.push(folder);
    for (const name of NAMES.slice(0, count)) {
      cpSync(join(EVOLVE, name), join(folder, name), { recursive: true });
    }
    return folder;
  };
  const drizzleMigrate = async (client: Client, migrationsFolder: string): Promise<void> => {
    await migrate(drizzle({ client }), { migrationsFolder });
  };

  it('migrated by drizzle itself, one migration at a time: no drift at any step, against that folder and the whole one', async () => {
    const client = await connect();
    for (let count = 1; count <= NAMES.length; count += 1) {
      const folder = upTo(count);
      await drizzleMigrate(client, folder);
      // Control: drizzle really applied this step.
      const applied = await client.query<{ name: string }>('SELECT name FROM drizzle.__drizzle_migrations');
      expect(applied.rows.map((row) => row.name).sort()).toEqual(NAMES.slice(0, count));
      expect({
        step: NAMES[count - 1],
        drift: await detectSchemaDrift(client, { migrationsFolder: folder }),
      }).toEqual({ step: NAMES[count - 1], drift: [] });
      // The whole folder: the schema of the APPLIED migrations, not of the last one in the folder.
      expect({
        step: NAMES[count - 1],
        drift: await detectSchemaDrift(client, { migrationsFolder: EVOLVE }),
      }).toEqual({ step: NAMES[count - 1], drift: [] });
    }
  });

  it('manual changes after the last migration are each named, by their names after every rename', async () => {
    const client = await connect();
    await drizzleMigrate(client, EVOLVE);
    expect(await detectSchemaDrift(client, { migrationsFolder: EVOLVE })).toEqual([]);
    await client.query('ALTER TABLE articles DROP CONSTRAINT posts_author_id_users_id_fkey');
    await client.query('ALTER TABLE users ALTER COLUMN full_name DROP NOT NULL');
    await client.query('DROP INDEX users_avatar_idx');
    await client.query('ALTER TABLE accounting.invoices ADD COLUMN note text');
    await client.query('ALTER TABLE articles ALTER COLUMN title TYPE text');
    await client.query('ALTER TABLE counters ALTER COLUMN value DROP DEFAULT');
    await client.query('CREATE TABLE accounting.manual (x integer)');
    const drift = await detectSchemaDrift(client, { migrationsFolder: EVOLVE });
    expect(new Set(drift.map((item) => JSON.stringify(item)))).toEqual(
      new Set(
        [
          {
            kind: 'missing-constraint',
            object: 'public.articles.posts_author_id_users_id_fkey',
            expected: 'FOREIGN KEY',
          },
          {
            kind: 'column-nullability',
            object: 'public.users.full_name',
            expected: 'NOT NULL',
            actual: 'NULL',
          },
          { kind: 'missing-index', object: 'public.users_avatar_idx' },
          { kind: 'extra-column', object: 'accounting.invoices.note' },
          {
            kind: 'column-type',
            object: 'public.articles.title',
            expected: 'character varying(500)',
            actual: 'text',
          },
          {
            kind: 'column-default',
            object: 'public.counters.value',
            expected: 'DEFAULT',
            actual: 'no DEFAULT',
          },
          { kind: 'extra-table', object: 'accounting.manual' },
        ].map((item) => JSON.stringify(item)),
      ),
    );
    expect(drift).toHaveLength(7);
  });

  it('a migration applied while its parent is not: a refusal, not a comparison with a schema the database never had', async () => {
    const client = await connect();
    await drizzleMigrate(client, EVOLVE);
    await client.query('DELETE FROM drizzle.__drizzle_migrations WHERE name = $1', [NAMES[2]]);
    await expect(detectSchemaDrift(client, { migrationsFolder: EVOLVE })).rejects.toThrow(
      new RegExp(`migration ${NAMES[3]} is applied, but its parent ${NAMES[2]} is not`),
    );
  });

  it('a migrations table with none of the folder migrations: a refusal, as on 0.x', async () => {
    const client = await connect();
    await drizzleMigrate(client, EVOLVE);
    await client.query('DELETE FROM drizzle.__drizzle_migrations');
    await expect(detectSchemaDrift(client, { migrationsFolder: EVOLVE })).rejects.toThrow(
      /has none of the folder migrations/,
    );
  });

  it('a schema per tenant: tables drizzle-kit 1.x writes unqualified are checked in the tenant schema', async () => {
    const client = await connect();
    await runMigrationsForSchemas(client, {
      schemas: ['tenant_a'],
      lockKey: 'k',
      migrationsFolder: APP,
      log,
    });
    const options = { migrationsFolder: APP, schema: 'tenant_a', migrationsSchema: 'tenant_a' };
    expect(await detectSchemaDrift(client, options)).toEqual([]);
    await client.query('ALTER TABLE tenant_a.users DROP COLUMN bio');
    expect(await detectSchemaDrift(client, options)).toEqual([
      { kind: 'missing-column', object: 'tenant_a.users.bio' },
      { kind: 'missing-index', object: 'tenant_a.users_bio_idx' },
    ]);
    expect(state.lines.some((line) => line.includes('tenant_a'))).toBe(true);
  });
});
