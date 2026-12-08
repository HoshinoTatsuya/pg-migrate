import { LockWaitExceededError } from './lock-wait-exceeded.error';
import { migrationFailure } from './migration-failure';
import { migrationRunError } from './migration-run-error';
import { MigrationStepError } from './migration-step.error';
import { RefusalError } from './refusal.error';
import type { RunProgress } from './types/run-progress.type';

/**
 * The outcome of a `runMigrations` failure comes from the stage and the error classes, never the text: the
 * same refusal is `refused` before the first step and `failed` after one; a lost connection is `unknown` only
 * while a step runs.
 */
describe('migrationRunError', () => {
  const progress = (overrides: Partial<RunProgress> = {}): RunProgress => ({
    stepStarted: false,
    stepRunning: false,
    applied: [],
    journalUpgraded: false,
    lost: undefined,
    wrappers: new WeakSet(),
    ...overrides,
  });
  const terminated = Object.assign(new Error('terminating connection due to administrator command'), {
    code: '57P01',
  });

  it('a refusal before the first step: refused, with its reason and its message', () => {
    const error = migrationRunError(
      new RefusalError('invalid-index', 'INVALID indexes in schema public'),
      progress(),
      undefined,
    );
    expect([error.outcome, error.reason, error.message]).toEqual([
      'refused',
      'invalid-index',
      'INVALID indexes in schema public',
    ]);
  });

  it('the same refusal after a step started: failed, the reason kept, the applied steps listed', () => {
    const applied = [{ tags: ['0000_a'], kind: 'transaction' as const, durationMs: 1 }];
    const error = migrationRunError(
      new RefusalError('invalid-index', 'x'),
      progress({ stepStarted: true, applied }),
      undefined,
    );
    expect([error.outcome, error.reason, error.applied]).toEqual(['failed', 'invalid-index', applied]);
  });

  it('the lock wait ceiling: lock-wait-exceeded', () => {
    expect(migrationRunError(new LockWaitExceededError('held'), progress(), undefined).outcome).toBe(
      'lock-wait-exceeded',
    );
  });

  it('a lost connection: unknown while a step runs, connection-lost before any step, failed between steps', () => {
    const step = new MigrationStepError(['0001_b'], 'transaction', terminated);
    expect(
      migrationRunError(step, progress({ stepStarted: true, stepRunning: true }), undefined).outcome,
    ).toBe('unknown');
    expect(migrationRunError(terminated, progress(), undefined).outcome).toBe('connection-lost');
    expect(
      migrationRunError(
        new Error('not queryable'),
        progress({ stepStarted: true, lost: terminated }),
        undefined,
      ).outcome,
    ).toBe('failed');
  });

  it('the signal: interrupted when its reason is in the chain; a lost connection during a step still wins', () => {
    const controller = new AbortController();
    const reason = new Error('SIGTERM received');
    controller.abort(reason);
    expect(migrationRunError(reason, progress({ stepStarted: true }), controller.signal).outcome).toBe(
      'interrupted',
    );
    const step = new MigrationStepError(['0001_b'], 'transaction', terminated);
    expect(
      migrationRunError(step, progress({ stepStarted: true, stepRunning: true }), controller.signal).outcome,
    ).toBe('unknown');
    // An aborted signal whose reason is not in the chain does not turn a step failure into "interrupted".
    expect(
      migrationRunError(
        new MigrationStepError(['x'], 'transaction', new Error('division by zero')),
        progress({ stepStarted: true, stepRunning: true }),
        controller.signal,
      ).outcome,
    ).toBe('failed');
  });

  it('the cause is the original failure, not the text wrapper; the failed step and its INVALID indexes are fields', () => {
    const left = [
      {
        schema: 'public',
        index: 'i',
        table: 't',
        unique: true,
        builtByPid: null,
        partitioned: false,
        unattachedPartitions: [],
      },
    ];
    const step = new MigrationStepError(['0002_c'], 'no-transaction', new Error('boom'), left as never);
    const state = progress({ stepStarted: true, stepRunning: true });
    const wrapper = migrationFailure(step);
    state.wrappers.add(wrapper);
    const error = migrationRunError(wrapper, state, undefined);
    expect(error.cause).toBe(step);
    expect(error.message).toBe(wrapper.message);
    expect(error.failedStep).toEqual({ tags: ['0002_c'], kind: 'no-transaction', failedTag: '0002_c' });
    expect(error.leftInvalidIndexes).toBe(left);
  });
});
