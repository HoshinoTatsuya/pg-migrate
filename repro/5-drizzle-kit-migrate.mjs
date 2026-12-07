// 5. Scenarios 2 and 4 through the drizzle-kit CLI: `drizzle-kit migrate`, the command most drizzle-kit projects
// apply their migrations with, instead of drizzle-orm's `migrate()` called from code.
//
// drizzle-kit migrate calls the same migrator (`drizzle-orm/node-postgres/migrator` with the `pg` driver), so the
// expectation is the same outcome as scripts 2 and 4: two CLI runs started together apply a non-idempotent
// migration twice and both exit 0; a migration merged after a newer one is skipped by drizzle-kit 0.31.11 with
// drizzle-orm 0.45.4, and applied after the newer one by drizzle-kit 1.0.0-rc.6 with drizzle-orm 1.0.0-rc.6.
// Both exit 0 without a warning. Each CLI is run from its own install (repro/ and repro/drizzle-1/), with a
// drizzle.config.mjs that points at a fresh database and a migrations folder in the layout of its line.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { freshDatabase, journalFolder, migrationFolders, report, waitFor } from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const KITS = {
  '0.31.11': { cwd: HERE, layout: 'journal' },
  '1.0.0-rc.6': { cwd: join(HERE, 'drizzle-1'), layout: 'folders' },
};

/** Runs `drizzle-kit migrate` of `kit` against `url` and `folder`; resolves with its exit code and output. */
function kitMigrate(kit, url, folder) {
  const configDir = mkdtempSync(join(tmpdir(), 'pg-migrate-repro-kit-'));
  const config = join(configDir, 'drizzle.config.mjs');
  writeFileSync(
    config,
    `export default ${JSON.stringify({ dialect: 'postgresql', out: folder, dbCredentials: { url } })};\n`,
  );
  return new Promise((resolve, reject) => {
    const child = spawn(join(KITS[kit].cwd, 'node_modules', '.bin', 'drizzle-kit'), ['migrate', '--config', config], {
      cwd: KITS[kit].cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      rmSync(configDir, { recursive: true, force: true });
      resolve({ code, output });
    });
  });
}

/** The last line drizzle-kit printed, without its spinner and colour codes. */
const lastLine = (output) =>
  output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\[[^\]]*\] applying migrations\.\.\./g, '').trim().split('\n').at(-1);

const r = report('5. Scenarios 2 and 4 through drizzle-kit migrate (the CLI)');

// Scenario 2: the migration adds 1 to a counter and sleeps; the second CLI run starts while the first is inside it.
const INIT_SQL = ['CREATE TABLE counters (id integer PRIMARY KEY, value integer NOT NULL)', 'INSERT INTO counters VALUES (1, 0)'];
const BUMP_SQL = ['UPDATE counters SET value = value + 1 WHERE id = 1', 'SELECT pg_sleep(2)'];
const twoFolders = {
  journal: () => [
    journalFolder([{ tag: '0000_counters', when: 1_767_225_600_000, sql: INIT_SQL }]),
    journalFolder([
      { tag: '0000_counters', when: 1_767_225_600_000, sql: INIT_SQL },
      { tag: '0001_bump', when: 1_767_225_660_000, sql: BUMP_SQL },
    ]),
  ],
  folders: () => [
    migrationFolders([{ name: '20260101000000_counters', sql: INIT_SQL }]),
    migrationFolders([
      { name: '20260101000000_counters', sql: INIT_SQL },
      { name: '20260101000100_bump', sql: BUMP_SQL },
    ]),
  ],
};

for (const kit of Object.keys(KITS)) {
  const database = await freshDatabase(`kit_two_${kit.replace(/\W/g, '_')}`);
  try {
    const setup = await database.connect();
    const [deployed, folder] = twoFolders[KITS[kit].layout]();
    await kitMigrate(kit, database.url, deployed);
    const runA = kitMigrate(kit, database.url, folder);
    await waitFor(
      setup,
      "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND query LIKE '%pg_sleep(2)%' AND state = 'active' AND pid <> pg_backend_pid()",
      (rows) => rows.length === 1,
      'the first drizzle-kit migrate inside 0001',
    );
    const runB = kitMigrate(kit, database.url, folder);
    const [a, b] = await Promise.all([runA, runB]);
    const counter = (await setup.query('SELECT value FROM counters WHERE id = 1')).rows[0].value;
    const rows = (await setup.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n;
    r.line(`BEFORE (drizzle-kit ${kit} migrate, two runs at once): run A exit ${a.code}, run B exit ${b.code} ("${lastLine(b.output)}")`);
    r.line(`  counter after one deploy of "value + 1": ${counter}; migrations table rows: ${rows} for 2 migrations`);
    r.expect(a.code === 0 && b.code === 0 && counter === 2 && rows === 3, `BEFORE (drizzle-kit ${kit}): 0001 applied twice, both runs exited 0`);
  } finally {
    await database.drop();
  }
}

// Scenario 4: a branch's migration (day 2) merged after a newer one (day 3) was deployed.
const DAY = 86_400_000;
const T0 = 1_767_225_600_000;
const USERS = ['CREATE TABLE users (id serial PRIMARY KEY, email text NOT NULL)'];
const ORDERS = ['CREATE TABLE orders (id serial PRIMARY KEY, user_id integer NOT NULL REFERENCES users (id))'];
const PHONE = ['ALTER TABLE users ADD COLUMN phone text'];
const lateFolders = {
  journal: () => {
    const deployed = [
      { tag: '0000_users', when: T0, sql: USERS },
      { tag: '0001_orders', when: T0 + 2 * DAY, sql: ORDERS },
    ];
    return [journalFolder(deployed), journalFolder([...deployed, { tag: '0002_users_phone', when: T0 + DAY, sql: PHONE }])];
  },
  folders: () => {
    const deployed = [
      { name: '20260101000000_users', sql: USERS },
      { name: '20260103000000_orders', sql: ORDERS },
    ];
    return [migrationFolders(deployed), migrationFolders([...deployed, { name: '20260102000000_users_phone', sql: PHONE }])];
  },
};

for (const kit of Object.keys(KITS)) {
  const database = await freshDatabase(`kit_late_${kit.replace(/\W/g, '_')}`);
  try {
    const client = await database.connect();
    const [deployed, merged] = lateFolders[KITS[kit].layout]();
    await kitMigrate(kit, database.url, deployed);
    const deploy = await kitMigrate(kit, database.url, merged);
    const phone =
      (
        await client.query(
          "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'phone'",
        )
      ).rows[0].n === 1;
    const rows = (await client.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n;
    const warned = /warn|skip|out of order/i.test(deploy.output);
    r.line(`BEFORE (drizzle-kit ${kit} migrate): deploy with the late migration -> exit ${deploy.code} ("${lastLine(deploy.output)}"), a warning in the output: ${warned}`);
    if (KITS[kit].layout === 'journal') {
      r.line(`  users.phone exists: ${phone}; migrations table rows: ${rows} of 3 -> skipped`);
      r.expect(deploy.code === 0 && !warned && !phone && rows === 2, `BEFORE (drizzle-kit ${kit}): the older migration skipped, exit 0, no warning`);
    } else {
      const order = (await client.query('SELECT name FROM drizzle.__drizzle_migrations ORDER BY id')).rows.map((row) => row.name);
      r.line(`  applied in this order: ${order.join(' -> ')}`);
      r.expect(
        deploy.code === 0 && !warned && phone && order.at(-1) === '20260102000000_users_phone',
        `BEFORE (drizzle-kit ${kit}): applied after the newer migration, exit 0, no warning`,
      );
    }
  } finally {
    await database.drop();
  }
}
r.finish();
