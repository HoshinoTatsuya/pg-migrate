import type { PendingMigration } from './pending-migration.type';
import type { StepKind } from './step-kind.type';

/** An apply step: one drizzle transaction for the step's migrations, or one migration outside a transaction. */
export interface MigrationStep {
  readonly kind: StepKind;
  readonly migrations: readonly PendingMigration[];
}
