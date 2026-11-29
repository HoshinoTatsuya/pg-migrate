import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from 'pg';

import { DRIZZLE_LINE } from '../constants/drizzle-line.constant';
import { TEST_DRIZZLE_LINE } from './drizzle-line';
import { dropDatabase } from './drop-database';
import { migrationNames } from './migration-names';

/** A separate database per test: migrations and locks of one test are not visible to another. */
export const createTestDatabase = async (
  adminUrl: string,
): Promise<{ url: string; drop(): Promise<void> }> => {
  const name = `t_${randomUUID().replaceAll('-', '')}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      const cleanup = new Client({ connectionString: adminUrl });
      await cleanup.connect();
      await dropDatabase(cleanup, name);
      await cleanup.end();
    },
  };
};

/**
 * A migrations folder in the drizzle-kit layout of this run's line (`TEST_DRIZZLE_LINE`), statements
 * separated by `--> statement-breakpoint`. 0.x: `meta/_journal.json` and `<tag>.sql`, `when` as given
 * (default: one millisecond apart). 1.x: `<UTC timestamp of when>_<tag>/migration.sql`, `when` in whole
 * seconds (default: one second apart, so that the folder order is the list order); the name is recorded
 * in `migrationNames`.
 */
export const writeMigrations = (
  migrations: ReadonlyArray<{ tag: string; statements: readonly string[]; when?: number }>,
): string => {
  const folder = mkdtempSync(join(tmpdir(), 'pg-migrate-spec-'));
  if (TEST_DRIZZLE_LINE === DRIZZLE_LINE.v1) {
    migrations.forEach(({ tag, statements, when }, idx) => {
      const at = new Date(when ?? 1_700_000_000_000 + idx * 1000);
      const stamp = at.toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const name = `${stamp}_${tag}`;
      migrationNames.byTag.set(tag, name);
      mkdirSync(join(folder, name));
      writeFileSync(join(folder, name, 'migration.sql'), statements.join('\n--> statement-breakpoint\n'));
    });
    return folder;
  }
  mkdirSync(join(folder, 'meta'));
  writeFileSync(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({
      version: '7',
      dialect: 'postgresql',
      entries: migrations.map(({ tag, when }, idx) => ({
        idx,
        version: '7',
        when: when ?? 1_700_000_000_000 + idx,
        tag,
        breakpoints: true,
      })),
    }),
  );
  for (const { tag, statements } of migrations) {
    writeFileSync(join(folder, `${tag}.sql`), statements.join('\n--> statement-breakpoint\n'));
  }
  return folder;
};

export const removeFolder = (folder: string): void => {
  rmSync(folder, { recursive: true, force: true });
};
