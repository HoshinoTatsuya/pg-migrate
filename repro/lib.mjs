// Shared helpers of the repro scripts: a throwaway database per scenario, migration folders in both
// drizzle-kit layouts, waiting on server state (never on the clock), and the BEFORE/AFTER report.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';

const ADMIN_URL = process.env.PG_URL ?? 'postgres://repro:repro@127.0.0.1:5432/postgres';

/** A new empty database; `drop()` closes every client opened through `connect()` and drops it. */
export async function freshDatabase(name) {
  const database = `repro_${name}_${process.pid}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  await admin.query(`CREATE DATABASE ${database}`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${database}`;
  const clients = [];
  return {
    url: url.toString(),
    async connect() {
      const client = new pg.Client({ connectionString: url.toString(), application_name: 'repro' });
      client.on('error', () => undefined);
      await client.connect();
      clients.push(client);
      return client;
    },
    async drop() {
      for (const client of clients) {
        await client.end().catch(() => undefined);
      }
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await admin.end();
    },
  };
}

const folders = [];
process.on('exit', () => {
  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A drizzle-kit 0.x folder: meta/_journal.json + NNNN_tag.sql. `migrations`: [{ tag, when, sql: [statements] }]. */
export function journalFolder(migrations) {
  const folder = mkdtempSync(join(tmpdir(), 'pg-migrate-repro-'));
  folders.push(folder);
  mkdirSync(join(folder, 'meta'));
  const entries = migrations.map((migration, idx) => ({
    idx,
    version: '7',
    when: migration.when,
    tag: migration.tag,
    breakpoints: true,
  }));
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries }));
  for (const migration of migrations) {
    writeFileSync(join(folder, `${migration.tag}.sql`), migration.sql.join('\n--> statement-breakpoint\n'));
  }
  return folder;
}

/** A drizzle-kit 1.x folder: <14-digit timestamp>_<name>/migration.sql. `migrations`: [{ name, sql: [statements] }]. */
export function migrationFolders(migrations) {
  const folder = mkdtempSync(join(tmpdir(), 'pg-migrate-repro-'));
  folders.push(folder);
  for (const migration of migrations) {
    mkdirSync(join(folder, migration.name));
    writeFileSync(join(folder, migration.name, 'migration.sql'), migration.sql.join('\n--> statement-breakpoint\n'));
  }
  return folder;
}

/** Polls a query until `done(rows)` holds; fails after `limitMs` (a guard against a hang, not a measurement). */
export async function waitFor(client, sql, done, what, limitMs = 30_000) {
  const started = Date.now();
  for (;;) {
    const { rows } = await client.query(sql);
    if (done(rows)) {
      return rows;
    }
    if (Date.now() - started > limitMs) {
      throw new Error(`timed out waiting for: ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The outcome of a promise without throwing: { ok, value } or { ok: false, error }. */
export async function outcome(promise) {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

/** The Postgres code and first line of an error, through drizzle's wrapping (`cause`). */
export function describeError(error) {
  for (let current = error; current; current = current.cause) {
    if (typeof current.code === 'string') {
      return `${current.code} ${String(current.message).split('\n')[0]}`;
    }
  }
  return String(error?.message ?? error).split('\n')[0];
}

/** Report lines and the exit code: a failed expectation of either side makes the script exit 1. */
export function report(title) {
  const failures = [];
  console.log(`\n=== ${title} ===`);
  return {
    line(text) {
      console.log(`  ${text}`);
    },
    expect(condition, text) {
      console.log(`  ${condition ? 'ok  ' : 'FAIL'} ${text}`);
      if (!condition) {
        failures.push(text);
      }
    },
    finish() {
      if (failures.length > 0) {
        console.log(`  RESULT: ${failures.length} expectation(s) failed`);
        process.exitCode = 1;
      } else {
        console.log('  RESULT: reproduced; pg-migrate behaved as documented');
      }
    },
  };
}
