// 3. A migration waits behind a long transaction, and every query on the table queues behind the migration.
//
// A long transaction has read `accounts` (a report, a stuck worker) and stays open. The deploy runs
// ALTER TABLE accounts ADD COLUMN, which needs an ACCESS EXCLUSIVE lock and waits for that transaction. Every
// later query on `accounts`, even a plain SELECT, queues behind the waiting ALTER. BEFORE: drizzle-orm's
// migrate() (0.45.4 and 1.0.0-rc.6) sets no lock_timeout, so the application's queries wait for as long as the
// long transaction lives.
// AFTER: pg-migrate sets lock_timeout (1 s here, 5 s by default) after taking its advisory lock: the ALTER gives
// up with 55P03, the queue drains, the deploy fails loudly and can be retried.
import { runMigrations } from '@hoshinotatsuya/pg-migrate';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

import * as v1 from './drizzle-1/api.mjs';
import { describeError, freshDatabase, journalFolder, migrationFolders, outcome, report, waitFor } from './lib.mjs';

const INIT = {
  tag: '0000_accounts',
  when: 1_767_225_600_000,
  sql: [
    'CREATE TABLE accounts (id integer PRIMARY KEY, balance integer NOT NULL)',
    'INSERT INTO accounts SELECT g, 100 FROM generate_series(1, 1000) g',
  ],
};
const ALTER = { tag: '0001_accounts_note', when: 1_767_225_660_000, sql: ['ALTER TABLE accounts ADD COLUMN note text'] };
/** The same two migrations in each drizzle-kit layout: `[deployed, next deploy]`. */
const LAYOUT_045 = () => [journalFolder([INIT]), journalFolder([INIT, ALTER])];
const LAYOUT_1 = () => [
  migrationFolders([{ name: '20260101000000_accounts', sql: INIT.sql }]),
  migrationFolders([
    { name: '20260101000000_accounts', sql: INIT.sql },
    { name: '20260101000100_accounts_note', sql: ALTER.sql },
  ]),
];
const APP_QUERIES = 3;
const QUEUE = `SELECT a.pid, l.mode, l.granted, a.state, left(regexp_replace(a.query, '\\s+', ' ', 'g'), 60) AS query
                 FROM pg_locks l JOIN pg_stat_activity a USING (pid)
                WHERE l.relation = 'accounts'::regclass AND l.locktype = 'relation'
                ORDER BY l.granted DESC, a.query_start`;

/** Long transaction, the migration waiting behind it, the application's queries waiting behind the migration. */
async function queueBehindMigration(database, migrateWith, layout = LAYOUT_045) {
  const setup = await database.connect();
  const [deployed, next] = layout();
  await migrateWith(setup, deployed);
  const long = await database.connect();
  await long.query('BEGIN');
  await long.query('SELECT count(*) FROM accounts');
  const migrator = await database.connect();
  const migratorPid = (await migrator.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  const migration = outcome(migrateWith(migrator, next));
  await waitFor(
    setup,
    `SELECT 1 FROM pg_stat_activity WHERE pid = ${migratorPid} AND wait_event_type = 'Lock'`,
    (rows) => rows.length === 1,
    'the migration waiting for its lock',
  );
  const app = await Promise.all(Array.from({ length: APP_QUERIES }, () => database.connect()));
  const started = Date.now();
  const queries = app.map((client) =>
    outcome(client.query('SELECT count(*) FROM accounts')).then((result) => ({ ...result, ms: Date.now() - started })),
  );
  return { setup, long, migration, queries };
}

const r = report('3. A migration behind a long transaction blocks every query queued behind it');

/** BEFORE on one drizzle line: the queue, three seconds of it, then the long transaction ends. */
async function before(name, title, layout, drizzleMigrate, printQueue) {
  const database = await freshDatabase(name);
  try {
    const run = await queueBehindMigration(database, drizzleMigrate, layout);
    const queue = await waitFor(
      run.setup,
      QUEUE,
      (rows) => rows.filter((row) => !row.granted).length === APP_QUERIES + 1,
      'the application queries queued behind the migration',
    );
    r.line(`BEFORE (${title}, no lock_timeout)${printQueue ? ': the lock queue on accounts' : ''}`);
    if (printQueue) {
      for (const row of queue) {
        r.line(`  pid ${row.pid} ${row.granted ? 'holds  ' : 'waits  '} ${row.mode.padEnd(19)} ${row.state.padEnd(19)} ${row.query}`);
      }
    }
    // Give the application queries time to finish if anything let them through; nothing does.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const stillWaiting = (await run.setup.query(QUEUE)).rows.filter((row) => !row.granted).length;
    r.line(`  3 s later: ${stillWaiting} sessions still waiting (the migration + ${stillWaiting - 1} application queries)`);
    await run.long.query('ROLLBACK');
    const results = await Promise.all(run.queries);
    const migration = await run.migration;
    r.line(`  the long transaction ends -> migration ${migration.ok ? 'success' : describeError(migration.error)}; application queries waited ${Math.min(...results.map((x) => x.ms))}-${Math.max(...results.map((x) => x.ms))} ms`);
    r.expect(stillWaiting === APP_QUERIES + 1 && migration.ok, `BEFORE (${title}): the application waited as long as the long transaction lived`);
  } finally {
    await database.drop();
  }
}

await before(
  'queue_before_045',
  'drizzle-orm 0.45.4 migrate()',
  LAYOUT_045,
  (client, migrationsFolder) => migrate(drizzle({ client }), { migrationsFolder }),
  true,
);
await before(
  'queue_before_1',
  'drizzle-orm 1.0.0-rc.6 migrate()',
  LAYOUT_1,
  (client, migrationsFolder) => v1.migrate(v1.drizzle({ client }), { migrationsFolder }),
  false,
);

const after = await freshDatabase('queue_after');
try {
  const pgMigrate = (client, migrationsFolder) =>
    runMigrations(client, { lockKey: 'repro', migrationsFolder, lockTimeoutMs: 1000, log: () => undefined });
  const run = await queueBehindMigration(after, pgMigrate);
  // Guards, not measurements (generous: lock_timeout is 1 s): without lock_timeout the migration and the
  // queries would wait for the long transaction forever, so the script ends that wait itself and fails.
  const guard = (promise) =>
    Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(undefined), 15_000))]);
  const migration = (await guard(run.migration)) ?? { ok: true, hung: true };
  const results = await guard(Promise.all(run.queries));
  const longOpen = (await run.setup.query(QUEUE)).rows.some((row) => row.granted && row.state === 'idle in transaction');
  r.line('AFTER (pg-migrate runMigrations, lockTimeoutMs: 1000):');
  r.line(`  migration -> ${migration.hung ? 'still waiting after 15 s' : migration.ok ? 'applied' : describeError(migration.error)}`);
  if (results !== undefined) {
    r.line(`  application queries finished after ${Math.min(...results.map((x) => x.ms))}-${Math.max(...results.map((x) => x.ms))} ms, with the long transaction still open: ${longOpen}`);
  }
  await run.long.query('ROLLBACK');
  await Promise.all([run.migration, ...run.queries]);
  const columns = (
    await run.setup.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'accounts' AND column_name = 'note'")
  ).rows[0].n;
  r.expect(
    !migration.ok &&
      describeError(migration.error).startsWith('55P03') &&
      results !== undefined &&
      results.every((x) => x.ok) && longOpen && columns === 0,
    'AFTER: lock_timeout ended the wait, the queue drained, the deploy failed loudly with nothing changed',
  );
} finally {
  await after.drop();
}
r.finish();
