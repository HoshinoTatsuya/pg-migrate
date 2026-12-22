import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as pgCore from 'drizzle-orm/pg-core';

import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { endsTransaction } from './ends-transaction';
import { oneTransaction } from './one-transaction';
import { RefusalError } from './refusal.error';
import type { DrizzleAdapter } from './types/drizzle-adapter.type';

/**
 * The installed drizzle-orm behind one interface, on both supported lines. The line is recognised by
 * what the package exports, not by its version string (1.x has no `drizzle-orm/package.json` export):
 *
 *  - 1.x exports `migrate(migrations, db, config)` from `drizzle-orm/pg-core` (the shared Postgres
 *    migrator: table upgrade, "pending by name", one transaction up to rc.6, one per migration later);
 *  - 0.45 has `PgDialect#migrate(migrations, session, config)` ("newer than the last `created_at`").
 *
 * Both are called with the list of migrations of one step, exactly as drizzle's own `migrate` calls them
 * with the whole folder. The database object is built with `drizzle({ client })` on both lines: 1.x
 * removed the positional `drizzle(client)` form, and a client passed that way is read as a config object,
 * so drizzle silently creates a new pool from it instead of using the migrator's session (the one that
 * holds the advisory lock and `lock_timeout`).
 *
 * On 1.x a step of several migrations runs in one transaction of ours (`oneTransaction`): up to rc.6 drizzle applies
 * its list in one transaction, from rc.7 on every migration in its own, and a step promises that all its migrations
 * are applied or none. The migrations table is created or upgraded before it, by an empty run, as drizzle does it
 * outside its own transaction. Left to drizzle: a single migration, which is one transaction either way, and a step
 * with a file that ends the transaction itself (`endsTransaction`).
 *
 * The two migrate functions are reached through `Reflect`: each exists only in its line's types, and the
 * package is type-checked against both (`tsconfig.json` and `tsconfig.drizzle-1.json`) and tested against
 * both (`jest.config.js` and `jest.drizzle-1.config.js`).
 */
export function drizzleAdapter(): DrizzleAdapter {
  const migrateV1: unknown = Reflect.get(pgCore, 'migrate');
  const dialectMigrate: unknown = Reflect.get(pgCore.PgDialect.prototype, 'migrate');
  const read: DrizzleAdapter['readMigrationFiles'] = (migrationsFolder) =>
    readMigrationFiles({ migrationsFolder }).map((file) => ({
      sql: file.sql,
      folderMillis: file.folderMillis,
      hash: file.hash,
      bps: file.bps,
      name: 'name' in file && typeof file.name === 'string' ? file.name : undefined,
    }));
  if (typeof migrateV1 === 'function') {
    return {
      line: DRIZZLE_LINE.v1,
      readMigrationFiles: read,
      migrate: async (client, migrations, journal) => {
        const db = drizzle({ client });
        const apply = async (list: typeof migrations): Promise<void> => {
          await Reflect.apply(migrateV1, undefined, [
            [...list],
            db,
            { migrationsSchema: journal.schema, migrationsTable: journal.table },
          ]);
        };
        if (migrations.length < 2 || migrations.some((migration) => endsTransaction(migration.sql))) {
          await apply(migrations);
          return;
        }
        await apply([]);
        await oneTransaction(client, async (transaction) => {
          // The same session: a "transaction" of drizzle is its callback, run inside ours.
          Reflect.set(db, 'transaction', (body: (tx: unknown) => Promise<unknown>) =>
            transaction(() => body(db)),
          );
          await apply(migrations);
        });
      },
    };
  }
  if (typeof dialectMigrate === 'function') {
    return {
      line: DRIZZLE_LINE.v045,
      readMigrationFiles: read,
      migrate: async (client, migrations, journal) => {
        const db = drizzle({ client });
        await Reflect.apply(dialectMigrate, Reflect.get(db, 'dialect'), [
          [...migrations],
          db._.session,
          { migrationsSchema: journal.schema, migrationsTable: journal.table },
        ]);
      },
    };
  }
  throw new RefusalError(
    REFUSAL_REASON.folder,
    'the installed drizzle-orm has neither migrate() in drizzle-orm/pg-core (1.x) nor PgDialect#migrate (0.45); ' +
      'supported: drizzle-orm >=0.45.2 <0.46 or >=1.0.0-rc.6 <2',
  );
}
