// 4. A migration merged after a newer one.
//
// main has deployed users (day 1) and orders (day 3). A branch that wrote users_phone on day 2 is merged
// afterwards, so its migration is older than the last applied one. BEFORE: drizzle-orm 0.45 compares
// timestamps and skips it, silently, on every 0.45 deploy; drizzle-orm 1.0 compares names and applies it after
// the newer one, silently. The skipped one comes back when the project moves to 1.x: the first 1.x deploy
// upgrades the migrations table, finds no row named after it and applies it, months later and out of order.
// AFTER: pg-migrate refuses on both lines, naming the migration, with nothing changed (on 1.x,
// `allowOutOfOrder: true` applies it with a log line), and on the first 1.x deploy over such a database too.
import { runMigrations } from '@hoshinotatsuya/pg-migrate';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

import * as v1 from './drizzle-1/api.mjs';
import { describeError, freshDatabase, journalFolder, migrationFolders, outcome, report } from './lib.mjs';

const DAY = 86_400_000;
const T0 = 1_767_225_600_000;
const USERS = ['CREATE TABLE users (id serial PRIMARY KEY, email text NOT NULL)'];
const ORDERS = ['CREATE TABLE orders (id serial PRIMARY KEY, user_id integer NOT NULL REFERENCES users (id))'];
const PHONE = ['ALTER TABLE users ADD COLUMN phone text'];
const deployed045 = [
  { tag: '0000_users', when: T0, sql: USERS },
  { tag: '0001_orders', when: T0 + 2 * DAY, sql: ORDERS },
];
const merged045 = [...deployed045, { tag: '0002_users_phone', when: T0 + DAY, sql: PHONE }];
const deployed1 = [
  { name: '20260101000000_users', sql: USERS },
  { name: '20260103000000_orders', sql: ORDERS },
];
const merged1 = [...deployed1, { name: '20260102000000_users_phone', sql: PHONE }];

const hasPhone = async (client) =>
  (
    await client.query(
      "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'phone'",
    )
  ).rows[0].n === 1;
/** The message up to the colon before its explanation, marked as cut: the rest says why and what to do. */
const firstSentence = (error) => `${String(error.message).split(': drizzle')[0].split('. ')[0]}: …`;

const r = report('4. A migration merged after a newer one');

{
  const database = await freshDatabase('order_before_045');
  try {
    const client = await database.connect();
    const drizzleMigrate = (folder) => outcome(migrate(drizzle({ client }), { migrationsFolder: folder }));
    await drizzleMigrate(journalFolder(deployed045));
    const first = await drizzleMigrate(journalFolder(merged045));
    const second = await drizzleMigrate(journalFolder(merged045));
    const rows = (await client.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n;
    const phone = await hasPhone(client);
    r.line(`BEFORE (drizzle-orm 0.45.4 migrate()): deploy with 0002_users_phone -> ${first.ok ? 'success' : describeError(first.error)}, again -> ${second.ok ? 'success' : describeError(second.error)}`);
    r.line(`  users.phone exists: ${phone}; migrations table rows: ${rows} of 3 -> skipped, silently, on every 0.45 deploy`);
    r.expect(first.ok && second.ok && !phone && rows === 2, 'BEFORE (0.45): the older migration was skipped without a word');
  } finally {
    await database.drop();
  }
}

{
  const database = await freshDatabase('order_before_1');
  try {
    const client = await database.connect();
    const drizzleMigrate = (folder) => outcome(v1.migrate(v1.drizzle({ client }), { migrationsFolder: folder }));
    await drizzleMigrate(migrationFolders(deployed1));
    const deploy = await drizzleMigrate(migrationFolders(merged1));
    const order = (await client.query('SELECT name FROM drizzle.__drizzle_migrations ORDER BY id')).rows.map((row) => row.name);
    r.line(`BEFORE (drizzle-orm 1.0.0-rc.6 migrate()): deploy with 20260102000000_users_phone -> ${deploy.ok ? 'success, no warning' : describeError(deploy.error)}`);
    r.line(`  applied in this order: ${order.join(' -> ')}`);
    r.expect(deploy.ok && order.at(-1) === '20260102000000_users_phone', 'BEFORE (1.0): applied after the newer migration without a word');
  } finally {
    await database.drop();
  }
}

/** A database where drizzle-orm 0.45.4 skipped 0002_users_phone, as in the first block. */
const skippedOn045 = async (client) => {
  const drizzleMigrate = (folder) => outcome(migrate(drizzle({ client }), { migrationsFolder: folder }));
  await drizzleMigrate(journalFolder(deployed045));
  await drizzleMigrate(journalFolder(merged045));
};

{
  const database = await freshDatabase('order_upgrade_before');
  try {
    const client = await database.connect();
    await skippedOn045(client);
    // The same three migrations in the 1.x layout (what `drizzle-kit up` writes): one folder per migration,
    // named by the timestamp of its journal entry.
    const deploy = await outcome(v1.migrate(v1.drizzle({ client }), { migrationsFolder: migrationFolders(merged1) }));
    const order = (await client.query('SELECT name FROM drizzle.__drizzle_migrations ORDER BY id')).rows.map((row) => row.name);
    const phone = await hasPhone(client);
    r.line(`BEFORE (that database, first deploy after upgrading to drizzle-orm 1.0.0-rc.6): ${deploy.ok ? 'success, no warning' : describeError(deploy.error)}; users.phone exists: ${phone}`);
    r.line(`  applied in this order: ${order.join(' -> ')}`);
    r.expect(deploy.ok && phone && order.at(-1) === '20260102000000_users_phone', 'BEFORE (upgrade): the skipped migration applied by the first 1.x deploy, out of order');
  } finally {
    await database.drop();
  }
}

{
  const database = await freshDatabase('order_after_045');
  try {
    const client = await database.connect();
    const pgMigrate = (folder) => outcome(runMigrations(client, { lockKey: 'repro', migrationsFolder: folder, log: () => undefined }));
    await pgMigrate(journalFolder(deployed045));
    const deploy = await pgMigrate(journalFolder(merged045));
    r.line(`AFTER (pg-migrate with drizzle-orm 0.45.4): ${deploy.ok ? 'applied' : `refused: "${firstSentence(deploy.error)}"`}`);
    r.expect(!deploy.ok && /0002_users_phone/.test(deploy.error.message) && !(await hasPhone(client)), 'AFTER (0.45): refused, naming the migration');
  } finally {
    await database.drop();
  }
}

{
  const database = await freshDatabase('order_after_1');
  try {
    const client = await database.connect();
    const pgMigrate = (folder) => outcome(v1.runMigrations(client, { lockKey: 'repro', migrationsFolder: folder, log: () => undefined }));
    await pgMigrate(migrationFolders(deployed1));
    const deploy = await pgMigrate(migrationFolders(merged1));
    r.line(`AFTER (pg-migrate with drizzle-orm 1.0.0-rc.6): ${deploy.ok ? 'applied' : `refused: "${firstSentence(deploy.error)}"`}`);
    r.expect(!deploy.ok && /20260102000000_users_phone/.test(deploy.error.message) && !(await hasPhone(client)), 'AFTER (1.0): refused, naming the migration');
  } finally {
    await database.drop();
  }
}
{
  const database = await freshDatabase('order_upgrade_after');
  try {
    const client = await database.connect();
    await skippedOn045(client);
    const deploy = await outcome(
      v1.runMigrations(client, { lockKey: 'repro', migrationsFolder: migrationFolders(merged1), log: () => undefined }),
    );
    r.line(`AFTER (pg-migrate, first deploy with drizzle-orm 1.0.0-rc.6 over that database): ${deploy.ok ? 'applied' : `refused: "${firstSentence(deploy.error)}"`}`);
    r.expect(!deploy.ok && /20260102000000_users_phone/.test(deploy.error.message) && !(await hasPhone(client)), 'AFTER (upgrade): refused, naming the migration');
  } finally {
    await database.drop();
  }
}
r.finish();
