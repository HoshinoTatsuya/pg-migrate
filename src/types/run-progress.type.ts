import type { StepReport } from './step-report.type';

/** What `runMigrations` has done so far: the stage decides the outcome of a failure. Mutable, one per run. */
export interface RunProgress {
  /** A step has started (the checks before the steps are over). */
  stepStarted: boolean;
  /** A step is running now: a lost connection then leaves its outcome unknown. */
  stepRunning: boolean;
  /** Steps of this run that finished (applied and recorded). */
  readonly applied: StepReport[];
  journalUpgraded: boolean;
  /** The reason the server closed the session, if it did. */
  lost: Error | undefined;
  /** Errors made only to extend the text (`migrationFailure`, the lost-connection line): not the cause. */
  readonly wrappers: WeakSet<object>;
}
