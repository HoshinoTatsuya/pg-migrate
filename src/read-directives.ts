import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { MIGRATION_DIRECTIVE } from './constants/migration-directive.constant';
import { MIGRATION_PHASE } from './constants/migration-phase.constant';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { STEP_KIND } from './constants/step-kind.constant';
import { TIMER_LIMIT } from './constants/timer-limit.constant';
import { RefusalError } from './refusal.error';
import type { MigrationDirectives } from './types/migration-directives.type';
import type { MigrationPhase } from './types/migration-phase.type';

/**
 * Migration file header: `-- pg-migrate:…` lines consecutive from the first one. Empty
 * lines and ordinary comments end the header. An unknown directive,
 * parameter or value is a refusal naming the file.
 */
export function readDirectives(tag: string, text: string): MigrationDirectives {
  let kind: MigrationDirectives['kind'] = STEP_KIND.transaction;
  let batchSize: number | undefined;
  let pauseMs: number | undefined;
  let maxBatches: number | undefined;
  let phase: MigrationPhase | undefined;
  const fail = (line: string, why: string): never => {
    throw new RefusalError(REFUSAL_REASON.folder, `migration ${tag}: "${line}" — ${why}`);
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith(MIGRATION_DIRECTIVE.prefix)) {
      break;
    }
    const [name = '', ...params] = line.slice(MIGRATION_DIRECTIVE.prefix.length).trim().split(/\s+/);
    if (
      (name === MIGRATION_DIRECTIVE.noTransaction && kind === STEP_KIND.batched) ||
      (name === MIGRATION_DIRECTIVE.batched && kind === STEP_KIND.noTransaction)
    ) {
      // Both modes at once: the header does not say which one was meant.
      fail(
        line,
        `${MIGRATION_DIRECTIVE.noTransaction} and ${MIGRATION_DIRECTIVE.batched} are mutually exclusive — ` +
          'a batched migration already runs outside a transaction, batch by batch',
      );
    }
    if (name === MIGRATION_DIRECTIVE.noTransaction && params.length === 0) {
      kind = STEP_KIND.noTransaction;
      continue;
    }
    if (name === MIGRATION_DIRECTIVE.batched) {
      kind = STEP_KIND.batched;
      for (const param of params) {
        // The value is everything after the first `=` and only decimal digits: `batch=100=abc`,
        // `pause=`, `batch=1e3`, `batch=0x10` are a refusal, not 100, 0, 1000, 16.
        const split = param.indexOf('=');
        const key = split === -1 ? param : param.slice(0, split);
        const text = split === -1 ? '' : param.slice(split + 1);
        const number = /^\d+$/.test(text) ? Number(text) : Number.NaN;
        if (key === 'batch' && Number.isInteger(number) && number > 0) {
          batchSize = number;
        } else if (key === 'max' && Number.isInteger(number) && number > 0) {
          maxBatches = number;
        } else if (
          key === 'pause' &&
          Number.isInteger(number) &&
          number >= 0 &&
          number <= TIMER_LIMIT.MAX_DELAY_MS
        ) {
          pauseMs = number;
        } else {
          fail(
            line,
            `parameter "${param}": batch and max are integers > 0, pause is an integer from 0 to ${TIMER_LIMIT.MAX_DELAY_MS} (ms; Node turns a larger ` +
              'timer into 1 ms)',
          );
        }
      }
      continue;
    }
    if (name.startsWith(`${MIGRATION_DIRECTIVE.phase}=`) && params.length === 0) {
      const value = name.slice(MIGRATION_DIRECTIVE.phase.length + 1);
      if (!Object.values(MIGRATION_PHASE).includes(value as MigrationPhase)) {
        fail(line, `phase must be ${Object.values(MIGRATION_PHASE).join(' | ')}`);
      }
      phase = value as MigrationPhase;
      continue;
    }
    fail(
      line,
      `unknown directive; known: ${MIGRATION_DIRECTIVE.noTransaction}, ` +
        `${MIGRATION_DIRECTIVE.batched} [batch=N] [pause=ms] [max=N], ${MIGRATION_DIRECTIVE.phase}=expand|contract`,
    );
  }
  if (kind === STEP_KIND.batched) {
    batchSize ??= MIGRATE_DEFAULTS.BATCH_SIZE;
    pauseMs ??= MIGRATE_DEFAULTS.BATCH_PAUSE_MS;
  }
  return maxBatches === undefined
    ? { kind, batchSize, pauseMs, phase }
    : { kind, batchSize, pauseMs, maxBatches, phase };
}
