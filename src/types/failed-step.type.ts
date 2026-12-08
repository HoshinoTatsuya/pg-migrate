import type { StepKind } from './step-kind.type';

/** The step that failed: its migrations and how it was applied. */
export interface FailedStep {
  readonly tags: readonly string[];
  readonly kind: StepKind;
  /**
   * The migration whose statement failed: the only one of the step or, in one transaction of several
   * migrations (the default without `transactionPerMigration`), the one whose statement text equals the failed
   * query; `null` when that is not known (the journal insert failed, two migrations share the statement, the
   * connection was lost). The whole step is rolled back either way.
   */
  readonly failedTag: string | null;
}
