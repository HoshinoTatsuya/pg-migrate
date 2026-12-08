import type { MigrationPhase } from './migration-phase.type';
import type { StepContext } from './step-context.type';
import type { StepReport } from './step-report.type';

/** Apply context: the step gets its part, planning gets the step split and the phase. */
export interface ApplyContext extends StepContext {
  readonly transactionPerMigration: boolean;
  readonly phase: MigrationPhase | undefined;
  readonly slowMigrationMs: number;
  /** Called right before a step starts (after the cancellation check). */
  readonly onStepStart?: () => void;
  /** Called with the report of every finished step: a failure later still knows what this run applied. */
  readonly onStep?: (report: StepReport) => void;
}
