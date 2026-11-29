import type { StepReport } from './step-report.type';

/** Result of `runMigrations`: applied steps in order, those deferred until phase contract, and the total duration. */
export interface MigrationReport {
  readonly steps: readonly StepReport[];
  readonly deferred: readonly string[];
  readonly durationMs: number;
}
