import type { MigrationPhase } from './migration-phase.type';
import type { StepKind } from './step-kind.type';

/** What a migration file header says about how to apply it. */
export interface MigrationDirectives {
  readonly kind: StepKind;
  readonly batchSize: number | undefined;
  readonly pauseMs: number | undefined;
  /** `batched max=N`: at most N runs of each statement, the final empty one included; unset: no cap. */
  readonly maxBatches?: number | undefined;
  /** The file starts with drizzle's own `-- drizzle:no-transaction` (then `kind` is `no-transaction`). */
  readonly drizzleNoTransaction?: true | undefined;
  readonly phase: MigrationPhase | undefined;
}
