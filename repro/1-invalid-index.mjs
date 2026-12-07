// 1. A failed CREATE INDEX CONCURRENTLY, retried with IF NOT EXISTS, leaves an INVALID index, and the next
// deploy says "success".
//
// The table has a duplicate email, so CREATE UNIQUE INDEX CONCURRENTLY fails (23505), loudly, and leaves the
// index behind, marked INVALID. The usual retry of a non-transactional step says IF NOT EXISTS: Postgres finds
// the name, prints a NOTICE and succeeds without building anything. The index exists by name, enforces nothing
// here (the build failed in its first pass), and Postgres refuses it as the ON CONFLICT arbiter.
// BEFORE: drizzle-orm's migrate() (0.45.4 and 1.0.0-rc.6) applies the next migration and returns as if all is
// well. AFTER: pg-migrate refuses the deploy before changing anything, with the command that fixes it.
import { runMigrations } from '@hoshinotatsuya/pg-migrate';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

import * as v1 from './drizzle-1/api.mjs';
import { describeError, freshDatabase, journalFolder, migrationFolders, outcome, report } from './lib.mjs';

const USERS_SQL = ['CREATE TABLE users (id serial PRIMARY KEY, email text NOT NULL)'];
const NAME_SQL = ['ALTER TABLE users ADD COLUMN name text'];
/** The two migrations in the layout of each drizzle line: `first` is the deployed one, `both` the next deploy. */
const LAYOUT_045 = {
  first: () => journalFolder([{ tag: '0000_users', when: 1_767_225_600_000, sql: USERS_SQL }]),
  both: () =>
    journalFolder([
      { tag: '0000_users', when: 1_767_225_600_000, sql: USERS_SQL },
      { tag: '0001_users_name', when: 1_767_225_660_000, sql: NAME_SQL },
    ]),
  next: '0001_users_name',
};
const LAYOUT_1 = {
  first: () => migrationFolders([{ name: '20260101000000_users', sql: USERS_SQL }]),
  both: () =>
    migrationFolders([
      { name: '20260101000000_users', sql: USERS_SQL },
      { name: '20260101000100_users_name', sql: NAME_SQL },
    ]),
  next: '20260101000100_users_name',
};
const BUILD = 'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS users_email_key ON users (email)';

/**
 * The users table with a duplicate email, the build that fails, and its retry, which succeeds without
 * building: the INVALID index it leaves, with its notice.
 */
async function invalidIndexState(client, applyFirst, layout) {
  await applyFirst(layout.first());
  await client.query("INSERT INTO users (email) VALUES ('a@example.com'), ('a@example.com')");
  const failed = await outcome(client.query(BUILD));
  const notices = [];
  const onNotice = (notice) => notices.push(notice.message);
  client.on('notice', onNotice);
  const retried = await outcome(client.query(BUILD));
  client.off('notice', onNotice);
  const { rows } = await client.query(
    "SELECT indisvalid AS valid, indisready AS ready FROM pg_index WHERE indexrelid = 'users_email_key'::regclass",
  );
  return { failed, retried, notices, valid: rows[0]?.valid, ready: rows[0]?.ready };
}

const r = report('1. A failed CREATE INDEX CONCURRENTLY leaves an INVALID index');
const ok = (state) => !state.failed.ok && state.retried.ok && state.valid === false && state.ready === false;

/** BEFORE on one drizzle line: the state, the next deploy, then what the application sees. */
async function before(name, title, layout, drizzleMigrate) {
  const database = await freshDatabase(name);
  try {
    const client = await database.connect();
    const apply = (migrationsFolder) => drizzleMigrate(client, migrationsFolder);
    const state = await invalidIndexState(client, apply, layout);
    if (layout === LAYOUT_045) {
      r.line(`setup: 2 rows with a@example.com; ${BUILD}`);
      r.line(`       -> ${state.failed.ok ? 'succeeded' : describeError(state.failed.error)}`);
      r.line(`       retried -> ${state.retried.ok ? 'success' : describeError(state.retried.error)}, NOTICE: ${state.notices.join('; ')}`);
      r.line(`       users_email_key valid: ${state.valid}, ready: ${state.ready}`);
    }
    r.expect(ok(state), `setup (${title}): the build failed, the retry succeeded without building, the index is INVALID`);
    const deploy = await outcome(apply(layout.both()));
    r.line(`BEFORE (${title}): next deploy (${layout.next}) -> ${deploy.ok ? 'success, no warning' : describeError(deploy.error)}`);
    const upsert = await outcome(
      client.query("INSERT INTO users (email) VALUES ('a@example.com') ON CONFLICT (email) DO NOTHING"),
    );
    r.line(`  then INSERT ... ON CONFLICT (email) DO NOTHING -> ${upsert.ok ? 'ok' : describeError(upsert.error)}`);
    await client.query("INSERT INTO users (email) VALUES ('a@example.com')");
    const { rows } = await client.query("SELECT count(*)::int AS n FROM users WHERE email = 'a@example.com'");
    r.line(`  then a plain duplicate INSERT is accepted: rows with a@example.com = ${rows[0].n}`);
    r.expect(deploy.ok && !upsert.ok && rows[0].n === 3, `BEFORE (${title}): deploy reported success over the INVALID unique index`);
  } finally {
    await database.drop();
  }
}

await before('invalid_before_045', 'drizzle-orm 0.45.4 migrate()', LAYOUT_045, (client, migrationsFolder) =>
  migrate(drizzle({ client }), { migrationsFolder }),
);
await before('invalid_before_1', 'drizzle-orm 1.0.0-rc.6 migrate()', LAYOUT_1, (client, migrationsFolder) =>
  v1.migrate(v1.drizzle({ client }), { migrationsFolder }),
);

const after = await freshDatabase('invalid_after');
try {
  const client = await after.connect();
  const log = () => undefined;
  const pgMigrate = (migrationsFolder) => runMigrations(client, { lockKey: 'repro', migrationsFolder, log });
  const state = await invalidIndexState(client, pgMigrate, LAYOUT_045);
  r.expect(ok(state), 'setup (AFTER): the same INVALID index');
  const deploy = await outcome(pgMigrate(LAYOUT_045.both()));
  const message = deploy.ok ? '' : String(deploy.error.message);
  const command = message.match(/REINDEX INDEX CONCURRENTLY "public"\."users_email_key"/)?.[0];
  r.line(`AFTER (pg-migrate runMigrations): next deploy -> ${deploy.ok ? 'applied' : 'refused'}`);
  if (!deploy.ok) {
    r.line(`  "${message.split('. ')[0]}. …"`);
    r.line(`  fix command in the message: ${command ?? '(none)'}`);
  }
  const { rows } = await client.query(
    "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'name'",
  );
  r.line(`  column users.name added: ${rows[0].n === 1 ? 'yes' : 'no (nothing changed)'}`);
  r.expect(!deploy.ok && command !== undefined && rows[0].n === 0, 'AFTER: refused before any change, with the REINDEX command');
} finally {
  await after.drop();
}
r.finish();
