import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { matchLegacyRows } from './match-legacy-rows';
import { readMigrationsFolder } from './read-migrations-folder';
import { TEST_DRIZZLE_LINE } from './testing/drizzle-line';
import { removeFolder, writeMigrations } from './testing/test-database';
import type { LocalMigration } from './types/local-migration.type';

/** A real drizzle-kit 1.0.0-rc.6 output (test-fixtures/drizzle-kit-1/app.schema.js says how it was made). */
const FIXTURE = join(__dirname, '..', 'test-fixtures', 'drizzle-kit-1', 'app');

const local = (tag: string, folderMillis: number, hash: string, index = 0): LocalMigration => ({
  index,
  tag,
  file: { sql: [], bps: true, folderMillis, hash, name: tag },
});

describe('migrations folder layout (both runs)', () => {
  const folders: string[] = [];
  const scratch = (): string => {
    const folder = mkdtempSync(join(tmpdir(), 'pg-migrate-layout-'));
    folders.push(folder);
    return folder;
  };
  afterEach(() => {
    for (const folder of folders.splice(0)) {
      removeFolder(folder);
    }
  });

  it('both layouts in one folder: a refusal naming both, not a half-read folder', () => {
    const folder = scratch();
    mkdirSync(join(folder, 'meta'));
    writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ entries: [] }));
    mkdirSync(join(folder, '20231114221320_init'));
    writeFileSync(join(folder, '20231114221320_init', 'migration.sql'), 'SELECT 1');
    expect(() => readMigrationsFolder(folder)).toThrow(
      /has both layouts: meta\/_journal\.json \(drizzle-kit 0\.x\) and 1 migration folder\(s\) of drizzle-kit 1\.x \(20231114221320_init\)/,
    );
  });

  it('neither layout, or no folder at all: a refusal, not "nothing to apply"', () => {
    const folder = scratch();
    // A subfolder without migration.sql is not a migration for drizzle either.
    mkdirSync(join(folder, 'notes'));
    expect(() => readMigrationsFolder(folder)).toThrow(/has no migrations: neither meta\/_journal\.json/);
    expect(() => readMigrationsFolder(join(folder, 'missing'))).toThrow(/missing does not exist/);
  });

  it("the other line's layout: a refusal saying what to install or convert", () => {
    if (TEST_DRIZZLE_LINE === DRIZZLE_LINE.v045) {
      expect(() => readMigrationsFolder(FIXTURE)).toThrow(
        /drizzle-kit 1\.x layout .*installed drizzle-orm is 0\.45.*install drizzle-orm 1\.x/,
      );
    } else {
      const folder = scratch();
      mkdirSync(join(folder, 'meta'));
      writeFileSync(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ entries: [{ idx: 0, when: 1, tag: '0000_a', breakpoints: true }] }),
      );
      writeFileSync(join(folder, '0000_a.sql'), 'SELECT 1');
      expect(() => readMigrationsFolder(folder)).toThrow(
        /drizzle-kit 0\.x layout .*installed drizzle-orm is 1\.x.*drizzle-kit up/,
      );
    }
  });

  it("this run's own layout: tags, hashes and timestamps as drizzle computes them, in folder order", () => {
    const folder = writeMigrations([
      { tag: '0000_a', statements: ['CREATE TABLE a (x integer)', 'CREATE TABLE b (x integer)'] },
      { tag: '0001_c', statements: ['CREATE TABLE c (x integer)'] },
    ]);
    folders.push(folder);
    const read = readMigrationsFolder(folder);
    expect(read.line).toBe(TEST_DRIZZLE_LINE);
    const files =
      TEST_DRIZZLE_LINE === DRIZZLE_LINE.v045
        ? ['0000_a.sql', '0001_c.sql']
        : readdirSync(folder)
            .sort()
            .map((name) => join(name, 'migration.sql'));
    expect(
      read.migrations.map((migration) => ({
        index: migration.index,
        hash: migration.file.hash,
        text: migration.file.sql.join('--> statement-breakpoint'),
      })),
    ).toEqual(
      files.map((file, index) => {
        const text = readFileSync(join(folder, file), 'utf8');
        return { index, hash: createHash('sha256').update(text).digest('hex'), text };
      }),
    );
    expect(read.migrations.map((migration) => migration.tag)).toEqual(
      TEST_DRIZZLE_LINE === DRIZZLE_LINE.v045 ? ['0000_a', '0001_c'] : readdirSync(folder).sort(),
    );
  });
});

/**
 * The names drizzle-orm 1.x gives the rows of a 0.45 table on its in-place upgrade (`upToV1`). The same
 * rules are checked against drizzle's own upgrade on a real database in drizzle-1.folders.db.spec.ts;
 * here every branch of the rules, each with the case that tells it apart.
 */
describe('matchLegacyRows: drizzle 1.x upgrade rules', () => {
  const SECOND = 1_700_000_000_000;

  it('created_at is truncated to whole seconds: a 0.x `when` with milliseconds finds its 1.x folder', () => {
    const migrations = [
      local('20231114221320_a', SECOND, 'h-a'),
      local('20231114221321_b', SECOND + 1000, 'h-b'),
    ];
    expect(
      matchLegacyRows(
        [
          { id: 1, hash: 'h-a', createdAt: String(SECOND + 999), name: null, appliedStatements: null },
          { id: 2, hash: 'h-b', createdAt: String(SECOND + 1000), name: null, appliedStatements: null },
        ],
        migrations,
      ),
    ).toEqual({
      matched: [
        { id: 1, name: '20231114221320_a', hash: 'h-a' },
        { id: 2, name: '20231114221321_b', hash: 'h-b' },
      ],
      unmatched: [],
    });
  });

  it('one migration in that second is taken whatever the hash (an edited file keeps its name)', () => {
    expect(
      matchLegacyRows(
        [{ id: 7, hash: 'old-text', createdAt: String(SECOND), name: null, appliedStatements: null }],
        [local('20231114221320_a', SECOND, 'new-text')],
      ).matched,
    ).toEqual([{ id: 7, name: '20231114221320_a', hash: 'old-text' }]);
  });

  it('several in that second are told apart by hash; no hash among them is unmatched', () => {
    const twins = [local('20231114221320_a', SECOND, 'h-a'), local('20231114221320_b', SECOND, 'h-b')];
    expect(
      matchLegacyRows(
        [
          { id: 1, hash: 'h-b', createdAt: String(SECOND), name: null, appliedStatements: null },
          { id: 2, hash: 'h-x', createdAt: String(SECOND), name: null, appliedStatements: null },
        ],
        twins,
      ),
    ).toEqual({ matched: [{ id: 1, name: '20231114221320_b', hash: 'h-b' }], unmatched: [2] });
  });

  it('no migration in that second: by hash alone, otherwise unmatched', () => {
    const migrations = [local('20231114221320_a', SECOND, 'h-a')];
    expect(
      matchLegacyRows(
        [
          { id: 1, hash: 'h-a', createdAt: String(SECOND + 60_000), name: null, appliedStatements: null },
          { id: 2, hash: 'h-z', createdAt: String(SECOND + 60_000), name: null, appliedStatements: null },
        ],
        migrations,
      ),
    ).toEqual({ matched: [{ id: 1, name: '20231114221320_a', hash: 'h-a' }], unmatched: [2] });
  });
});
