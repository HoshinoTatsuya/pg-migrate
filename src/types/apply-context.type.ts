import type { MigrationPhase } from './migration-phase.type';
import type { StepContext } from './step-context.type';

/** Apply context: the step gets its part, planning gets the step split and the phase. */
export interface ApplyContext extends StepContext {
  readonly transactionPerMigration: boolean;
  readonly phase: MigrationPhase | undefined;
  readonly slowMigrationMs: number;
}
