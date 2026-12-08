import type { FailedStep } from './types/failed-step.type';
import type { InvalidIndex } from './types/invalid-index.type';
import type { MigrationOutcome } from './types/migration-outcome.type';
import type { MigrationRunErrorFields } from './types/migration-run-error-fields.type';
import type { RefusalReason } from './types/refusal-reason.type';
import type { StepReport } from './types/step-report.type';

/**
 * Every failure of `runMigrations` (and the refusals of `planMigrations` and `detectSchemaDrift`): what
 * happened as fields, so a deploy script or a CI step decides by `outcome` and `reason`, never by the text.
 *
 *  - `outcome` (`MIGRATION_OUTCOME`): refused, lock-wait-exceeded, failed, unknown, interrupted,
 *    connection-lost: decided by the stage the run was in, not by the message;
 *  - `reason` (`REFUSAL_REASON`): why a check refused, or `null`;
 *  - `applied`: the steps THIS run finished before the failure (they stay applied and recorded);
 *  - `journalUpgraded`: the run upgraded a drizzle-orm 0.45 migrations table to the 1.x shape (a change even
 *    with no step applied);
 *  - `failedStep`: the step that failed (`null` when no step ran), `leftInvalidIndexes`: the INVALID
 *    indexes it left;
 *  - `lostConnection`: the reason the server closed the session, if it did.
 *
 * `message` is the text the run always gave (operators' logs do not change); `cause` is the original
 * failure: the `MigrationStepError` of a failed step, a pg error, the signal's reason.
 */
export class MigrationRunError extends Error {
  public override readonly name = 'MigrationRunError';
  public readonly outcome: MigrationOutcome;
  public readonly reason: RefusalReason | null;
  public readonly applied: readonly StepReport[];
  public readonly journalUpgraded: boolean;
  public readonly failedStep: FailedStep | null;
  public readonly leftInvalidIndexes: readonly InvalidIndex[];
  public readonly lostConnection: Error | null;

  public constructor(message: string, fields: MigrationRunErrorFields, cause: unknown) {
    super(message, { cause });
    this.outcome = fields.outcome;
    this.reason = fields.reason;
    this.applied = fields.applied;
    this.journalUpgraded = fields.journalUpgraded;
    this.failedStep = fields.failedStep;
    this.leftInvalidIndexes = fields.leftInvalidIndexes;
    this.lostConnection = fields.lostConnection;
  }
}
