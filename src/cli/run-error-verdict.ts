import { EXIT_CODE } from '../cli-kit/exit-code.constant';
import { MIGRATION_OUTCOME } from '../constants/migration-outcome.constant';
import { REFUSAL_REASON } from '../constants/refusal-reason.constant';
import { STEP_KIND } from '../constants/step-kind.constant';
import type { MigrationRunError } from '../migration-run.error';
import type { CliVerdict } from './cli-verdict.type';

/**
 * `MigrationRunError` → exit code, by its `outcome` and `reason` only (never by the text). `changed` is true
 * when this run left something in the database: applied steps, an upgraded journal table, or a failed step
 * outside a transaction (its statements before the failure stay); `null` when it cannot be known.
 */
export function runErrorVerdict(error: MigrationRunError, signal: string | null): CliVerdict {
  const partial =
    error.applied.length > 0 ||
    error.journalUpgraded ||
    (error.failedStep !== null && error.failedStep.kind !== STEP_KIND.transaction);
  switch (error.outcome) {
    case MIGRATION_OUTCOME.refused:
      return error.reason === REFUSAL_REASON.options
        ? { exitCode: EXIT_CODE.usage, outcome: 'usage-error', changed: false, heading: 'pg-migrate' }
        : {
            exitCode: EXIT_CODE.refused,
            outcome: 'refused',
            changed: false,
            heading: 'REFUSED before any change (exit 5)',
          };
    case MIGRATION_OUTCOME.lockWaitExceeded:
      return {
        exitCode: EXIT_CODE.lockWait,
        outcome: 'lock-wait-exceeded',
        changed: false,
        heading: 'LOCK WAIT EXCEEDED, nothing changed (exit 4)',
      };
    case MIGRATION_OUTCOME.connectionLost:
      return {
        exitCode: EXIT_CODE.connect,
        outcome: 'connect-failed',
        changed: false,
        heading: 'CONNECTION LOST before any change (exit 3)',
      };
    case MIGRATION_OUTCOME.failed:
      return {
        exitCode: EXIT_CODE.failed,
        outcome: 'failed',
        changed: partial,
        heading: 'FAILED during migration (exit 6)',
      };
    case MIGRATION_OUTCOME.unknown:
      return {
        exitCode: EXIT_CODE.unknown,
        outcome: 'unknown',
        changed: null,
        heading:
          `OUTCOME UNKNOWN (exit 7): the connection was lost while ${error.failedStep?.tags.join(', ') ?? 'a step'} ran; ` +
          'run "pg-migrate plan" to see what is recorded before retrying',
      };
    case MIGRATION_OUTCOME.interrupted:
      return {
        exitCode: EXIT_CODE.interrupted,
        outcome: 'interrupted',
        changed: partial,
        heading: `INTERRUPTED${signal === null ? '' : ` by ${signal}`} (exit 8)`,
      };
    default:
      return {
        exitCode: EXIT_CODE.internal,
        outcome: 'internal-error',
        changed: null,
        heading: 'INTERNAL ERROR (exit 1)',
      };
  }
}
