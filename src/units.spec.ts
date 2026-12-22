import { abortableDelay } from './abortable-delay';
import { classifyStatementLock } from './classify-statement-lock';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { STEP_KIND } from './constants/step-kind.constant';
import { TIMER_LIMIT } from './constants/timer-limit.constant';
import { migrationFailure } from './migration-failure';
import { MigrationStepError } from './migration-step.error';
import { normalizeColumnType } from './normalize-column-type';
import { planSteps } from './plan-steps';
import { readDirectives } from './read-directives';
import { resolveMigrateSettings } from './resolve-migrate-settings';
import { retryPauseMs } from './retry-pause-ms';
import type { PendingMigration } from './types/pending-migration.type';

const migration = (tag: string, when: number, header = ''): PendingMigration => ({
  index: 0,
  tag,
  file: { sql: ['SELECT 1'], bps: true, folderMillis: when, hash: tag, name: tag },
  directives: readDirectives(tag, `${header}\nSELECT 1`),
});

describe('migration file header', () => {
  it("drizzle's own directive counts on the first line only; pg-migrate lines may follow it", () => {
    const text = '-- drizzle:no-transaction\nCREATE INDEX CONCURRENTLY i ON t (a)';
    expect(readDirectives('a', text)).toMatchObject({ kind: 'no-transaction', drizzleNoTransaction: true });
    expect(readDirectives('a', `  ${text.replace('\n', ' \r\n')}`).kind).toBe('no-transaction');
    expect(
      readDirectives(
        'a',
        '-- drizzle:no-transaction\n-- pg-migrate:phase=contract\nDROP INDEX CONCURRENTLY i',
      ),
    ).toMatchObject({ kind: 'no-transaction', phase: 'contract' });
    // As in drizzle: another line first, or other text on the line, and it is an ordinary comment.
    expect(readDirectives('a', `\n${text}`).kind).toBe('transaction');
    expect(readDirectives('a', `-- a note\n${text}`).kind).toBe('transaction');
    expect(readDirectives('a', '-- drizzle:no-transactions\nSELECT 1').kind).toBe('transaction');
    expect(() => readDirectives('a', `-- pg-migrate:phase=expand\n${text}`)).toThrow(
      /only as the first line/,
    );
    expect(() => readDirectives('a', '-- drizzle:no-transaction\n-- pg-migrate:batched\nUPDATE x')).toThrow(
      'mutually exclusive',
    );
  });

  it('kind, batches and phase; no header means a transaction', () => {
    expect(readDirectives('a', 'CREATE TABLE x ()')).toEqual({
      kind: STEP_KIND.transaction,
      batchSize: undefined,
      pauseMs: undefined,
      phase: undefined,
    });
    expect(readDirectives('a', '-- pg-migrate:no-transaction\nCREATE INDEX CONCURRENTLY')).toMatchObject({
      kind: STEP_KIND.noTransaction,
    });
    expect(readDirectives('a', '-- pg-migrate:batched\nUPDATE x')).toEqual({
      kind: STEP_KIND.batched,
      batchSize: MIGRATE_DEFAULTS.BATCH_SIZE,
      pauseMs: MIGRATE_DEFAULTS.BATCH_PAUSE_MS,
      phase: undefined,
    });
    expect(
      readDirectives('a', '-- pg-migrate:batched batch=10 pause=0\n-- pg-migrate:phase=contract\nUPDATE x'),
    ).toEqual({ kind: STEP_KIND.batched, batchSize: 10, pauseMs: 0, phase: 'contract' });
    expect(readDirectives('a', '-- pg-migrate:batched batch=10 max=4\nUPDATE x')).toEqual({
      kind: STEP_KIND.batched,
      batchSize: 10,
      pauseMs: MIGRATE_DEFAULTS.BATCH_PAUSE_MS,
      maxBatches: 4,
      phase: undefined,
    });
    // An ordinary comment ends the header: a directive after it is not read.
    expect(readDirectives('a', '-- comment\n-- pg-migrate:no-transaction\nX').kind).toBe(
      STEP_KIND.transaction,
    );
  });

  it.each([
    ['-- pg-migrate:no-transation', 'unknown directive'],
    ['-- pg-migrate:batched batch=0', 'parameter "batch=0"'],
    ['-- pg-migrate:batched size=10', 'parameter "size=10"'],
    ['-- pg-migrate:batched pause=-1', 'parameter "pause=-1"'],
    ['-- pg-migrate:batched max=0', 'parameter "max=0"'],
    ['-- pg-migrate:batched max=', 'parameter "max="'],
    ['-- pg-migrate:phase=later', 'phase must be expand | contract'],
    ['-- pg-migrate:no-transaction now', 'unknown directive'],
  ])('%s is refused', (header, reason) => {
    expect(() => readDirectives('0001_x', `${header}\nSELECT 1`)).toThrow(
      `migration 0001_x: "${header}" — ${reason}`,
    );
  });
});

describe('step split', () => {
  it('no markers: one step; with a marker: transactional ones in a row in one step, the marked one in its own', () => {
    const a = migration('a', 1);
    const b = migration('b', 2);
    const c = migration('c', 3, '-- pg-migrate:no-transaction');
    const d = migration('d', 4);
    const e = migration('e', 5);
    expect(
      planSteps([a, b], { transactionPerMigration: false, phase: undefined, line: '0.45' }).steps,
    ).toEqual([{ kind: STEP_KIND.transaction, migrations: [a, b] }]);
    expect(
      planSteps([a, b, c, d, e], {
        transactionPerMigration: false,
        phase: undefined,
        line: '0.45',
      }).steps.map((step) => [step.kind, step.migrations.map((m) => m.tag)]),
    ).toEqual([
      [STEP_KIND.transaction, ['a', 'b']],
      [STEP_KIND.noTransaction, ['c']],
      [STEP_KIND.transaction, ['d', 'e']],
    ]);
    expect(
      planSteps([a, b], { transactionPerMigration: true, phase: undefined, line: '0.45' }).steps.map((step) =>
        step.migrations.map((m) => m.tag),
      ),
    ).toEqual([['a'], ['b']]);
    expect(planSteps([], { transactionPerMigration: false, phase: undefined, line: '0.45' }).steps).toEqual(
      [],
    );
  });

  it('unordered timestamps are refused only when splitting into steps (equal ones too)', () => {
    const unordered = [migration('a', 2), migration('b', 1)];
    expect(
      planSteps(unordered, { transactionPerMigration: false, phase: undefined, line: '0.45' }).steps,
    ).toHaveLength(1);
    expect(() =>
      planSteps(unordered, { transactionPerMigration: true, phase: undefined, line: '0.45' }),
    ).toThrow('migration timestamps out of order: b (when 1) is not newer than a (when 2)');
    expect(() =>
      planSteps([migration('a', 2), migration('b', 2)], {
        transactionPerMigration: true,
        phase: undefined,
        line: '0.45',
      }),
    ).toThrow('out of order');
    // drizzle 1.x applies a step's migrations by name: the same split is not refused there.
    expect(
      planSteps(unordered, { transactionPerMigration: true, phase: undefined, line: '1' }).steps.map((step) =>
        step.migrations.map((m) => m.tag),
      ),
    ).toEqual([['a'], ['b']]);
  });

  it('phases: expand defers from the first contract one; contract first in the list is not refused', () => {
    const contract = migration('c', 2, '-- pg-migrate:phase=contract');
    const { steps, deferred } = planSteps([migration('a', 1), contract, migration('d', 3)], {
      transactionPerMigration: false,
      phase: 'expand',
      line: '0.45',
    });
    expect(steps.flatMap((step) => step.migrations.map((m) => m.tag))).toEqual(['a']);
    expect(deferred.map((m) => m.tag)).toEqual(['c', 'd']);
    expect(
      planSteps([contract, migration('d', 3)], {
        transactionPerMigration: false,
        phase: 'contract',
        line: '0.45',
      }).steps,
    ).toHaveLength(1);
    expect(
      planSteps([migration('a', 1)], { transactionPerMigration: false, phase: 'expand', line: '0.45' })
        .deferred,
    ).toEqual([]);
  });
});

describe('retry pause and migrator failure', () => {
  it('retryPauseMs: a fraction of backoffMs × 2^(attempt−1), not above the timer ceiling', () => {
    expect(retryPauseMs(1, 100, () => 1)).toBe(100);
    expect(retryPauseMs(3, 100, () => 0.5)).toBe(200);
    expect(retryPauseMs(2, 100, () => 0)).toBe(0);
    expect(retryPauseMs(60, 1_000, () => 1)).toBe(TIMER_LIMIT.MAX_DELAY_MS);
  });

  it('migrationFailure: the step and the truth about what was done by its kind; empty detail and hint give no lines', () => {
    const database = Object.assign(new Error('canceling statement due to lock timeout'), {
      code: '55P03',
      detail: '',
      hint: '',
    });
    const outside = migrationFailure(
      new MigrationStepError(
        ['0001_idx'],
        STEP_KIND.noTransaction,
        new Error('Failed query', { cause: database }),
      ),
      100,
    ).message.split('\n');
    expect(outside[0]).toBe('Migrations not applied: canceling statement due to lock timeout');
    expect(outside[1]).toBe('migration: 0001_idx (outside a transaction)');
    expect(outside[2]).toContain('A step outside a transaction is not rolled back');
    expect(outside[2]).not.toContain('rolled back entirely');
    expect(outside).toHaveLength(3);
    const inside = migrationFailure(
      new MigrationStepError(['0002_col'], STEP_KIND.transaction, database),
      100,
    );
    expect(inside.message).toContain('migration: 0002_col (in a transaction)');
    expect(inside.message).toContain('rolled back entirely');
    const left = migrationFailure(
      new MigrationStepError(['0001_idx'], STEP_KIND.noTransaction, database, [
        {
          schema: 's',
          index: 'i"x',
          table: 't',
          unique: false,
          partitioned: false,
          unattachedPartitions: [],
          builtByPid: null,
        },
      ]),
    );
    expect(left.message).toContain('INVALID indexes left: s.i"x (table t)');
    expect(left.message).toContain('DROP INDEX CONCURRENTLY "s"."i""x"');
  });

  it('abortableDelay: cancellation clears the timer, the event loop is not held until it fires', async () => {
    jest.useFakeTimers();
    try {
      const controller = new AbortController();
      const pending = abortableDelay(60_000, controller.signal);
      expect(jest.getTimerCount()).toBe(1);
      controller.abort(new Error('stop'));
      await expect(pending).rejects.toThrow('stop');
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('options check before the lock', () => {
  const base = { lockKey: 'k', migrationsFolder: '/missing', log: () => undefined };

  it.each([
    [{ lockKey: '' }, 'lockKey is empty'],
    [{ lockKey: '   ' }, 'lockKey is empty'],
    [{ lockKey: 'k ' }, 'leading or trailing spaces'],
    [{ schema: ' ' }, 'schema is empty'],
    [{ migrationsSchema: '' }, 'migrationsSchema is empty'],
    [{ invalidIndexSchemas: ['ok', ' '] }, 'invalidIndexSchemas: empty schema name'],
    [{ noTransactionLockTimeoutMs: 0 }, 'noTransactionLockTimeoutMs must be an integer greater than zero'],
    [{ lockTimeoutRetry: { attempts: 1, backoffMs: -1 } }, 'lockTimeoutRetry'],
    [{ lockTimeoutRetry: { attempts: 1, backoffMs: TIMER_LIMIT.MAX_DELAY_MS + 1 } }, 'lockTimeoutRetry'],
    [{ lockPollMs: TIMER_LIMIT.MAX_DELAY_MS + 1 }, 'lockPollMs'],
    [{ phase: 'later' }, 'phase must be expand | contract'],
    [{ slowMigrationMs: 0 }, 'slowMigrationMs'],
    [{ ignoreInvalidIndexes: ['ev_at_idx'] }, 'ignoreInvalidIndexes: "ev_at_idx" is not schema.index'],
    [{ ignoreInvalidIndexes: ['public.'] }, 'ignoreInvalidIndexes: "public." is not schema.index'],
    [{ ignoreInvalidIndexes: ['"public".ev_at_idx'] }, 'is not schema.index'],
    [{ ignoreInvalidIndexes: [' public.ev_at_idx'] }, 'is not schema.index'],
  ])('%p is refused', (patch, reason) => {
    expect(() => resolveMigrateSettings({ ...base, ...(patch as object) })).toThrow(reason);
  });

  it('the bounds of the allowed range are accepted; INVALID check schemas have no repeats', () => {
    const settings = resolveMigrateSettings({
      ...base,
      lockTimeoutRetry: { attempts: 1, backoffMs: TIMER_LIMIT.MAX_DELAY_MS },
      lockPollMs: TIMER_LIMIT.MAX_DELAY_MS,
      schema: 'app',
      migrationsSchema: 'app',
      invalidIndexSchemas: ['app', 'side'],
    });
    expect(settings.invalidIndexSchemas).toEqual(['app', 'side']);
    expect(
      resolveMigrateSettings({ ...base, ignoreInvalidIndexes: ['app.ev_at_idx'] }).ignoreInvalidIndexes,
    ).toEqual(['app.ev_at_idx']);
    expect(settings.attempts).toBe(1);
  });
});

describe('type comparison and statement locks', () => {
  it.each([
    ['varchar(128)', 'character varying(128)'],
    ['timestamp (0) with time zone', 'timestamp(0) with time zone'],
    ['timestamp(3)', 'timestamp(3) without time zone'],
    ['timestamp', 'timestamp without time zone'],
    ['serial', 'integer'],
    ['bigserial', 'bigint'],
    ['"public"."my_enum"', 'my_enum'],
    ['text[]', 'text[]'],
    // format_type prints without a space: the previous expectation pinned a false column-type.
    ['numeric(10, 2)', 'numeric(10,2)'],
  ])('%s → %s', (input, output) => {
    expect(normalizeColumnType(input)).toBe(output);
  });

  it.each([
    ['CREATE INDEX CONCURRENTLY i ON t (x)', 'SHARE UPDATE EXCLUSIVE', false],
    [
      '-- pg-migrate:no-transaction\nCREATE UNIQUE INDEX CONCURRENTLY i ON t (x)',
      'SHARE UPDATE EXCLUSIVE',
      false,
    ],
    ['CREATE INDEX i ON t (x)', 'SHARE', true],
    ['ALTER TABLE t ADD COLUMN c int', 'ACCESS EXCLUSIVE', true],
    ['ALTER TABLE t VALIDATE CONSTRAINT c', 'SHARE UPDATE EXCLUSIVE', false],
    ['ALTER TABLE t ADD CONSTRAINT f FOREIGN KEY (a) REFERENCES u (id)', 'SHARE ROW EXCLUSIVE', true],
    ['UPDATE t SET a = 1', 'ROW EXCLUSIVE', false],
    ['CREATE TABLE t (x int)', '—', false],
    ['CREATE TABLE t (x int) PARTITION BY RANGE (x)', '—', false],
    ['CREATE TABLE t (inherits int)', '—', false],
    ['CREATE VIEW v AS SELECT a FROM t', '—', false],
    ['CREATE TABLE t (a int REFERENCES u (id))', 'SHARE ROW EXCLUSIVE', true],
    ['CREATE TABLE t (a int, CONSTRAINT f FOREIGN KEY (a) REFERENCES u (id))', 'SHARE ROW EXCLUSIVE', true],
    ['CREATE TABLE t1 PARTITION OF t FOR VALUES FROM (0) TO (10)', 'ACCESS EXCLUSIVE', true],
    ['CREATE TABLE c (x int) INHERITS (t)', 'SHARE UPDATE EXCLUSIVE', false],
    ['CREATE OR REPLACE VIEW v AS SELECT a FROM t', 'ACCESS EXCLUSIVE', false],
    ['VACUUM t', undefined, false],
  ])('%s — %s', (statement, mode, blocksWrites) => {
    const lock = classifyStatementLock(statement);
    expect([lock.mode, lock.blocksWrites]).toEqual([mode, blocksWrites]);
  });
});
