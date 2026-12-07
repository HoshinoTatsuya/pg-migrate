// 1. A failed CREATE INDEX CONCURRENTLY leaves an INVALID index, and the next deploy says "success".
//
// The table has a duplicate email, so CREATE UNIQUE INDEX CONCURRENTLY fails (23505) and leaves the index
// behind, marked INVALID. It exists by name, enforces nothing, and Postgres refuses it as the ON CONFLICT
// arbiter. BEFORE: drizzle-orm's migrate() applies the next migration and returns as if all is well.
// AFTER: pg-migrate refuses the deploy before changing anything, with the command that fixes it.
import { runMigrations } from '@hoshinotatsuya/pg-migrate';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

import { describeError, freshDatabase, journalFolder, outcome, report } from './lib.mjs';

const USERS = { tag: '0000_users', when: 1_767_225_600_000, sql: ['CREATE TABLE users (id serial PRIMARY KEY, email text NOT NULL)'] };
const NAME = { tag: '0001_users_name', when: 1_767_225_660_000, sql: ['ALTER TABLE users ADD COLUMN name text'] };
const FAILED_INDEX = 'CREATE UNIQUE INDEX CONCURRENTLY users_email_key ON users (email)';

/** The users table with a duplicate email and the INVALID index a failed CREATE INDEX CONCURRENTLY leaves. */
async function invalidIndexState(client, applyFirst) {
  await applyFirst(journalFolder([USERS]));
  await client.query("INSERT INTO users (email) VALUES ('a@example.com'), ('a@example.com')");
  const failed = await outcome(client.query(FAILED_INDEX));
  const { rows } = await client.query(
    "SELECT indisvalid AS valid FROM pg_index WHERE indexrelid = 'users_email_key'::regclass",
  );
  return { failed, valid: rows[0]?.valid };
}

const r = report('1. A failed CREATE INDEX CONCURRENTLY leaves an INVALID index');

const before = await freshDatabase('invalid_before');
try {
  const client = await before.connect();
  const drizzleMigrate = (migrationsFolder) => migrate(drizzle({ client }), { migrationsFolder });
  const state = await invalidIndexState(client, drizzleMigrate);
  r.line(`setup: 2 rows with a@example.com; ${FAILED_INDEX}`);
  r.line(`       -> ${state.failed.ok ? 'succeeded' : describeError(state.failed.error)}; users_email_key valid: ${state.valid}`);
  r.expect(!state.failed.ok && state.valid === false, 'setup: the failed build left an INVALID index');
  const deploy = await outcome(drizzleMigrate(journalFolder([USERS, NAME])));
  r.line(`BEFORE (drizzle-orm 0.45.4 migrate()): next deploy (${NAME.tag}) -> ${deploy.ok ? 'success, no warning' : describeError(deploy.error)}`);
  const upsert = await outcome(
    client.query("INSERT INTO users (email) VALUES ('a@example.com') ON CONFLICT (email) DO NOTHING"),
  );
  r.line(`  then INSERT ... ON CONFLICT (email) DO NOTHING -> ${upsert.ok ? 'ok' : describeError(upsert.error)}`);
  await client.query("INSERT INTO users (email) VALUES ('a@example.com')");
  const { rows } = await client.query("SELECT count(*)::int AS n FROM users WHERE email = 'a@example.com'");
  r.line(`  then a plain duplicate INSERT is accepted: rows with a@example.com = ${rows[0].n}`);
  r.expect(deploy.ok && !upsert.ok && rows[0].n === 3, 'BEFORE: deploy reported success over the INVALID unique index');
} finally {
  await before.drop();
}

const after = await freshDatabase('invalid_after');
try {
  const client = await after.connect();
  const log = () => undefined;
  const pgMigrate = (migrationsFolder) => runMigrations(client, { lockKey: 'repro', migrationsFolder, log });
  const state = await invalidIndexState(client, pgMigrate);
  r.expect(!state.failed.ok && state.valid === false, 'setup (AFTER): the same INVALID index');
  const deploy = await outcome(pgMigrate(journalFolder([USERS, NAME])));
  const message = deploy.ok ? '' : String(deploy.error.message);
  const command = message.match(/REINDEX INDEX CONCURRENTLY "public"\."users_email_key"/)?.[0];
  r.line(`AFTER (pg-migrate runMigrations): next deploy -> ${deploy.ok ? 'applied' : 'refused'}`);
  if (!deploy.ok) {
    r.line(`  "${message.split('. ')[0]}."`);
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
