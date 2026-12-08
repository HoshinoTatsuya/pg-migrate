import { classifyStatementLock } from './classify-statement-lock';
import { formatMigrationPlan } from './format-migration-plan';
import type { MigrationPlan } from './types/migration-plan.type';

/** A one-step plan of one migration with these statements, classified as `planMigrations` does. */
const planOf = (
  kind: MigrationPlan['steps'][number]['kind'],
  statements: readonly string[],
): MigrationPlan => ({
  steps: [
    {
      kind,
      migrations: [
        {
          tag: '0000_m',
          when: 0,
          phase: undefined,
          statements: statements.map((text) => ({ text, lock: classifyStatementLock(text) })),
        },
      ],
    },
  ],
  deferred: [],
  outOfOrder: [],
  edited: [],
});

describe('formatMigrationPlan: statement lines', () => {
  it('the header is not printed as part of the statement: the line starts with the statement itself', () => {
    expect(
      formatMigrationPlan(
        planOf('batched', [
          "-- pg-migrate:batched batch=5000 pause=20\nUPDATE items SET status = 'new' WHERE id IN (SELECT id FROM items LIMIT $1)",
        ]),
      ),
    ).toEqual([
      'step 1 (batched): 0000_m',
      "  0000_m: UPDATE items SET status = 'new' WHERE id IN (SELECT id FROM items LIMIT $1) — ROW EXCLUSIVE: " +
        'row locks are held until the end of the transaction: backfill in batches (batched)',
    ]);
  });

  it('several header lines, an ordinary comment and empty lines before the statement are not printed either', () => {
    const [, line] = formatMigrationPlan(
      planOf('no-transaction', [
        '-- pg-migrate:no-transaction\n-- pg-migrate:phase=expand\n\n-- the status index\nCREATE INDEX CONCURRENTLY i ON t (status)',
      ]),
    );
    expect(line).toBe(
      '  0000_m: CREATE INDEX CONCURRENTLY i ON t (status) — SHARE UPDATE EXCLUSIVE: ' +
        'builds the index without stopping writes; outside a transaction',
    );
  });

  it('twin: a comment inside or after the statement stays, it is part of the statement', () => {
    const [, line] = formatMigrationPlan(planOf('transaction', ['UPDATE t SET a = 1 -- every row\nWHERE b']));
    expect(line).toMatch(/^ {2}0000_m: UPDATE t SET a = 1 -- every row WHERE b — ROW EXCLUSIVE: /);
  });

  it('a statement that blocks nothing on existing tables is "no blocking lock", not an empty mode', () => {
    const [, line] = formatMigrationPlan(
      planOf('transaction', ['CREATE TABLE items (id serial PRIMARY KEY)']),
    );
    expect(line).toBe(
      '  0000_m: CREATE TABLE items (id serial PRIMARY KEY) — no blocking lock: a new object; ' +
        'existing tables are at most read (ACCESS SHARE, which waits only behind ACCESS EXCLUSIVE)',
    );
    expect(line).not.toContain('— —');
  });

  it('twin: a statement the rules do not know stays "lock not classified"; a real mode is printed as is', () => {
    const [, vacuum, alter] = formatMigrationPlan(
      planOf('transaction', ['VACUUM t', 'ALTER TABLE t ADD COLUMN c int']),
    );
    expect(vacuum).toBe('  0000_m: VACUUM t — lock not classified: not classified — check by hand');
    expect(alter).toBe(
      '  0000_m: ALTER TABLE t ADD COLUMN c int — ACCESS EXCLUSIVE (blocks writes, blocks reads): ' +
        'short for metadata; any wait holds the query queue behind it',
    );
  });
});
