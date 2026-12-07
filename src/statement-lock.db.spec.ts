import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { classifyStatementLock } from './classify-statement-lock';
import { LOCK_MODE_STRENGTH } from './constants/lock-mode-strength.constant';
import { NO_LOCK_MODE } from './constants/no-lock-mode.constant';
import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { formatMigrationPlan } from './format-migration-plan';
import { planMigrations } from './plan-migrations';
import { migrationNames } from './testing/migration-names';
import { migratorDatabase } from './testing/migrator-database';
import { writeMigrations } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

/** `ShareRowExclusiveLock` → `SHARE ROW EXCLUSIVE`, the spelling of `StatementLock.mode`. */
const modeName = (pgLocksMode: string): string =>
  pgLocksMode
    .replace(/Lock$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toUpperCase();

describeDb('statement locks against pg_locks [needs PG_TEST_URL]', () => {
  const { state, connect } = migratorDatabase(adminUrl);

  /**
   * The strongest lock the statement holds on the EXISTING tables and views (`a`, partitioned `p`, view `v0`)
   * before its transaction ends. ACCESS SHARE (a read) counts as no blocking lock.
   */
  const heldOnExisting = async (statement: string): Promise<string> => {
    const client = await connect();
    await client.query('CREATE TABLE IF NOT EXISTS a (id int PRIMARY KEY)');
    await client.query('CREATE TABLE IF NOT EXISTS p (id int, k int) PARTITION BY RANGE (k)');
    await client.query('CREATE OR REPLACE VIEW v0 AS SELECT id FROM a');
    await client.query('BEGIN');
    try {
      await client.query(statement);
      const { rows } = await client.query<{ mode: string }>(
        `SELECT mode FROM pg_locks WHERE pid = pg_backend_pid()
           AND relation IN ('a'::regclass, 'p'::regclass, 'v0'::regclass)`,
      );
      const modes = rows.map((row) => modeName(row.mode)).filter((mode) => mode !== 'ACCESS SHARE');
      return modes.length === 0
        ? NO_LOCK_MODE
        : modes.reduce((best, mode) =>
            LOCK_MODE_STRENGTH.indexOf(mode) > LOCK_MODE_STRENGTH.indexOf(best) ? mode : best,
          );
    } finally {
      await client.query('ROLLBACK');
    }
  };

  it.each([
    'CREATE TABLE b (id int)',
    'CREATE TABLE b (id int, k int) PARTITION BY RANGE (k)',
    'CREATE TABLE b (LIKE a)',
    'CREATE VIEW b AS SELECT id FROM a',
    'CREATE TABLE b (id int, a_id int REFERENCES a (id))',
    'CREATE TABLE b (id int, a_id int, CONSTRAINT f FOREIGN KEY (a_id) REFERENCES a (id))',
    'CREATE TABLE b PARTITION OF p FOR VALUES FROM (0) TO (10)',
    'CREATE TABLE b (x int) INHERITS (a)',
    'CREATE OR REPLACE VIEW v0 AS SELECT id FROM a',
  ])('the classified mode is the one the server holds on existing tables: %s', async (statement) => {
    expect(await heldOnExisting(statement)).toBe(classifyStatementLock(statement).mode);
  });

  it('the sample did not degenerate: both "no blocking lock" and real locks were measured', async () => {
    expect(await heldOnExisting('CREATE TABLE b (id int)')).toBe(NO_LOCK_MODE);
    expect(await heldOnExisting('CREATE TABLE b (id int, a_id int REFERENCES a (id))')).toBe(
      'SHARE ROW EXCLUSIVE',
    );
  });

  it('plan: the header is not printed as part of a statement (the output quoted in the README)', async () => {
    state.folder = writeMigrations([
      {
        tag: '0000_notes',
        when: 1_700_000_000_000,
        statements: ['CREATE TABLE notes (id serial PRIMARY KEY, status text)'],
      },
      {
        tag: '0001_notes_status_idx',
        when: 1_700_000_001_000,
        statements: [
          `${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS notes_status_idx ON notes (status)`,
        ],
      },
      {
        tag: '0002_notes_status_backfill',
        when: 1_700_000_002_000,
        statements: [
          "-- pg-migrate:batched batch=5000 pause=20\nUPDATE notes SET status = 'new' WHERE id IN (SELECT id FROM notes WHERE status IS NULL LIMIT $1)",
        ],
      },
    ]);
    const client = await connect();
    const tags = ['0000_notes', '0001_notes_status_idx', '0002_notes_status_backfill'] as const;
    const [table, index, backfill] = tags.map((tag) => migrationNames.of(tag));
    const lines = formatMigrationPlan(await planMigrations(client, { migrationsFolder: state.folder }));
    // The README quotes this output with the drizzle-kit 0.x names (on 1.x the folder names differ): held here.
    const withTags = (line: string): string =>
      tags.reduce((text, tag) => text.replaceAll(migrationNames.of(tag), tag), line);
    for (const readme of ['README.md', 'README.ru.md']) {
      const quoted = /src\/statement-lock\.db\.spec\.ts[\s\S]*?```text\n([\s\S]*?)```/.exec(
        readFileSync(join(__dirname, '..', readme), 'utf8'),
      )?.[1];
      expect({ readme, quoted: quoted?.trimEnd().split('\n') }).toEqual({
        readme,
        quoted: lines.map(withTags),
      });
    }
    expect(lines).toEqual([
      `step 1 (transaction): ${table}`,
      `  ${table}: CREATE TABLE notes (id serial PRIMARY KEY, status text) — no blocking lock: a new object; ` +
        'existing tables are at most read (ACCESS SHARE, which waits only behind ACCESS EXCLUSIVE)',
      `step 2 (no-transaction): ${index}`,
      `  ${index}: CREATE INDEX CONCURRENTLY IF NOT EXISTS notes_status_idx ON notes (status) — ` +
        'SHARE UPDATE EXCLUSIVE: builds the index without stopping writes; outside a transaction',
      `step 3 (batched): ${backfill}`,
      `  ${backfill}: UPDATE notes SET status = 'new' WHERE id IN (SELECT id FROM notes WHERE status IS NULL LIMIT $1) — ` +
        'ROW EXCLUSIVE: row locks are held until the end of the transaction: backfill in batches (batched)',
    ]);
  });

  it('plan: a chunk of comments only (a header followed by a statement-breakpoint) is not a statement', async () => {
    state.folder = writeMigrations([
      {
        tag: '0000_idx',
        when: 1_700_000_000_000,
        statements: [NO_TRANSACTION_MARKER, 'CREATE INDEX CONCURRENTLY IF NOT EXISTS t_idx ON t (id)'],
      },
    ]);
    const client = await connect();
    const plan = await planMigrations(client, { migrationsFolder: state.folder });
    expect(plan.steps.map((step) => step.kind)).toEqual(['no-transaction']);
    expect(plan.steps[0]?.migrations[0]?.statements.map((statement) => statement.text)).toEqual([
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS t_idx ON t (id)',
    ]);
  });
});
