import type { InvalidIndex } from './types/invalid-index.type';
import type { StepKind } from './types/step-kind.type';

/**
 * An apply step failure: which migrations, in which way (in a transaction, outside one,
 * in batches) and which INVALID indexes the step left. The original failure is in `cause`.
 * The truth about what was done differs by step kind: the transaction is rolled back entirely,
 * a step outside a transaction is not. `failedTag`: which migration of the step failed, when known
 * (`FailedStep.failedTag`).
 */
export class MigrationStepError extends Error {
  public override readonly name = 'MigrationStepError';

  public constructor(
    public readonly tags: readonly string[],
    public readonly kind: StepKind,
    cause: unknown,
    public readonly leftInvalidIndexes: readonly InvalidIndex[] = [],
    public readonly failedTag: string | null = tags.length === 1 ? (tags[0] ?? null) : null,
  ) {
    super(
      `migration ${tags.join(', ')} (${kind}): ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}
