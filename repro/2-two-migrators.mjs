// 2. Two migrators at once: two replicas (or a job and a pod) start the same deploy.
//
// The database already has 0000; the deploy adds 0001, a migration that takes a moment (pg_sleep stands in
// for a backfill or an index build) and is not idempotent: it adds 1 to a counter. Replica B starts while
// replica A is still inside 0001. BEFORE: drizzle-orm's migrate() has no lock, so B reads the migrations
// table before A commits, decides 0001 is pending and runs it again; both report success. AFTER: pg-migrate
// takes a session advisory lock first, so B waits for A and then finds nothing to do.
import { runMigrations } from '@hoshinotatsuya/pg-migrate';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

import { describeError, freshDatabase, journalFolder, outcome, report, waitFor } from './lib.mjs';

const INIT = {
  tag: '0000_counters',
  when: 1_767_225_600_000,
  sql: ['CREATE TABLE counters (id integer PRIMARY KEY, value integer NOT NULL)', 'INSERT INTO counters VALUES (1, 0)'],
};
const BUMP = {
  tag: '0001_bump',
  when: 1_767_225_660_000,
  sql: ['UPDATE counters SET value = value + 1 WHERE id = 1', 'SELECT pg_sleep(2)'],
};

/** Runs `migrateWith` on two connections, the second one started while the first is inside 0001. */
async function twoReplicas(database, migrateWith) {
  const setup = await database.connect();
  await migrateWith(setup, journalFolder([INIT]), () => undefined);
  const folder = journalFolder([INIT, BUMP]);
  const a = await database.connect();
  const b = await database.connect();
  const pidA = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  const linesB = [];
  const runA = outcome(migrateWith(a, folder, () => undefined));
  await waitFor(
    setup,
    `SELECT 1 FROM pg_stat_activity WHERE pid = ${pidA} AND query LIKE '%pg_sleep%' AND state = 'active'`,
    (rows) => rows.length === 1,
    'replica A inside 0001',
  );
  const runB = outcome(migrateWith(b, folder, (line) => linesB.push(line)));
  const [resultA, resultB] = await Promise.all([runA, runB]);
  const counter = (await setup.query('SELECT value FROM counters WHERE id = 1')).rows[0].value;
  const journal = (await setup.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n;
  return { resultA, resultB, counter, journal, linesB };
}

const r = report('2. Two migrators at once');
const show = (result) => (result.ok ? 'success' : describeError(result.error));

const before = await freshDatabase('two_before');
try {
  const drizzleMigrate = (client, migrationsFolder) => migrate(drizzle({ client }), { migrationsFolder });
  const run = await twoReplicas(before, drizzleMigrate);
  r.line(`BEFORE (drizzle-orm 0.45.4 migrate() twice): replica A ${show(run.resultA)}, replica B ${show(run.resultB)}`);
  r.line(`  counter after one deploy of "value + 1": ${run.counter}; migrations table rows: ${run.journal} for 2 migrations`);
  r.expect(run.resultA.ok && run.resultB.ok && run.counter === 2 && run.journal === 3, 'BEFORE: 0001 applied twice, both replicas reported success');
} finally {
  await before.drop();
}

const after = await freshDatabase('two_after');
try {
  const pgMigrate = (client, migrationsFolder, log) => runMigrations(client, { lockKey: 'repro', migrationsFolder, log });
  const run = await twoReplicas(after, pgMigrate);
  r.line(`AFTER (pg-migrate runMigrations twice, same lockKey): replica A ${show(run.resultA)}, replica B ${show(run.resultB)}`);
  r.line(`  counter: ${run.counter}; migrations table rows: ${run.journal} for 2 migrations`);
  for (const line of run.linesB.slice(0, 3)) {
    r.line(`  replica B log: ${line}`);
  }
  r.expect(
    run.resultA.ok && run.resultB.ok && run.counter === 1 && run.journal === 2,
    'AFTER: replica B waited for the lock and applied nothing; 0001 ran once',
  );
} finally {
  await after.drop();
}
r.finish();
