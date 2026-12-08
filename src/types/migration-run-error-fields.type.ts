import type { FailedStep } from './failed-step.type';
import type { InvalidIndex } from './invalid-index.type';
import type { MigrationOutcome } from './migration-outcome.type';
import type { RefusalReason } from './refusal-reason.type';
import type { StepReport } from './step-report.type';

/** What a `MigrationRunError` says about the run besides its message. */
export interface MigrationRunErrorFields {
  readonly outcome: MigrationOutcome;
  readonly reason: RefusalReason | null;
  readonly applied: readonly StepReport[];
  readonly journalUpgraded: boolean;
  readonly failedStep: FailedStep | null;
  readonly leftInvalidIndexes: readonly InvalidIndex[];
  readonly lostConnection: Error | null;
}
