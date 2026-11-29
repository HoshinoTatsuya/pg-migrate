import type { StepKind } from './step-kind.type';

/** What a step did and how long it took. */
export interface StepReport {
  readonly tags: readonly string[];
  readonly kind: StepKind;
  readonly durationMs: number;
  /** For `batched`: rows affected and batches run. */
  readonly rows?: number;
  readonly batches?: number;
}
