import type { StepReport } from './step-report.type';

/**
 * Result of `runMigrations`: applied steps in order, those deferred until phase contract, the total duration,
 * and whether the run upgraded a drizzle-orm 0.45 migrations table to the 1.x shape (a change even with no
 * step: `steps.length > 0 || journalUpgraded` is "the run changed the database").
 */
export interface MigrationReport {
  readonly steps: readonly StepReport[];
  readonly deferred: readonly string[];
  readonly durationMs: number;
  readonly journalUpgraded: boolean;
}
