import type { StepKind } from './step-kind.type';

/** The step that failed: its migrations and how it was applied. */
export interface FailedStep {
  readonly tags: readonly string[];
  readonly kind: StepKind;
}
