import type { MigrationPhase } from './migration-phase.type';
import type { StepKind } from './step-kind.type';

/** What a migration file header says about how to apply it. */
export interface MigrationDirectives {
  readonly kind: StepKind;
  readonly batchSize: number | undefined;
  readonly pauseMs: number | undefined;
  readonly phase: MigrationPhase | undefined;
}
