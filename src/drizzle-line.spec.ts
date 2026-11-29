import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readMigrationFiles } from 'drizzle-orm/migrator';

import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { drizzleAdapter } from './drizzle-adapter';
import { TEST_DRIZZLE_LINE } from './testing/drizzle-line';
import { removeFolder } from './testing/test-database';

/**
 * Each of the two runs really tests its line: a mapping of `drizzle-orm` that silently fell back to the
 * root copy would run the 1.x suite against 0.45, green and meaningless. The line is checked twice: by
 * the adapter's feature detection and by drizzle's own behaviour on a drizzle-kit 0.x folder.
 */
describe('the drizzle line of this run', () => {
  it('the installed drizzle-orm is the line the run writes folders for', () => {
    expect(drizzleAdapter().line).toBe(TEST_DRIZZLE_LINE);
  });

  it("drizzle's own readMigrationFiles behaves as that line: 1.x refuses a journal, 0.45 reads it", () => {
    const folder = mkdtempSync(join(tmpdir(), 'pg-migrate-line-'));
    try {
      mkdirSync(join(folder, 'meta'));
      writeFileSync(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ entries: [{ idx: 0, when: 1_700_000_000_000, tag: '0000_a', breakpoints: true }] }),
      );
      writeFileSync(join(folder, '0000_a.sql'), 'SELECT 1');
      const read = (): unknown => readMigrationFiles({ migrationsFolder: folder });
      if (TEST_DRIZZLE_LINE === DRIZZLE_LINE.v1) {
        expect(read).toThrow('drizzle-kit up');
      } else {
        expect(read()).toEqual([expect.objectContaining({ folderMillis: 1_700_000_000_000 })]);
      }
    } finally {
      removeFolder(folder);
    }
  });
});
