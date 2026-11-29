import type { MigrationPhase } from './migration-phase.type';
import type { StatementLock } from './statement-lock.type';
import type { StepKind } from './step-kind.type';

/** What `runMigrations` would do now: steps, migrations with statements and locks, deferred ones. */
export interface MigrationPlan {
  readonly steps: ReadonlyArray<{
    readonly kind: StepKind;
    readonly migrations: ReadonlyArray<{
      readonly tag: string;
      readonly when: number;
      readonly phase: MigrationPhase | undefined;
      readonly statements: ReadonlyArray<{ readonly text: string; readonly lock: StatementLock }>;
    }>;
  }>;
  readonly deferred: readonly string[];
  /**
   * drizzle-orm 1.x: pending migrations older than the last applied one (applied out of order;
   * `runMigrations` refuses them without `allowOutOfOrder`). Always empty on 0.45, where such a migration
   * is not pending at all (drizzle skips it, `runMigrations` refuses).
   */
  readonly outOfOrder: readonly string[];
}
