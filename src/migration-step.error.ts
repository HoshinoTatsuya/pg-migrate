import type { InvalidIndex } from './types/invalid-index.type';
import type { StepFailureDetails } from './types/step-failure-details.type';
import type { StepKind } from './types/step-kind.type';

/**
 * An apply step failure: which migrations, in which way (in a transaction, outside one,
 * in batches) and which INVALID indexes the step left. The original failure is in `cause`.
 * The truth about what was done differs by step kind: the transaction is rolled back entirely,
 * a step outside a transaction is not; `continues`: it recorded its statements one by one, and the next run
 * continues after them (a `-- drizzle:no-transaction` migration) instead of starting over. `recordSql`: its last
 * statement succeeded and could not be recorded, so the next run would repeat it; this command records it.
 * `endsTransaction`: a file of a transactional step ends the transaction itself (`COMMIT`), so what ran before the
 * failure may be committed.
 * `failedTag`: which migration of the step failed, when known (`FailedStep.failedTag`).
 */
export class MigrationStepError extends Error {
  public override readonly name = 'MigrationStepError';
  public readonly continues: boolean;
  public readonly recordSql: string | undefined;
  public readonly endsTransaction: boolean;

  public constructor(
    public readonly tags: readonly string[],
    public readonly kind: StepKind,
    cause: unknown,
    public readonly leftInvalidIndexes: readonly InvalidIndex[] = [],
    public readonly failedTag: string | null = tags.length === 1 ? (tags[0] ?? null) : null,
    details: StepFailureDetails = {},
  ) {
    super(
      `migration ${tags.join(', ')} (${kind}): ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.continues = details.continues === true;
    this.recordSql = details.recordSql;
    this.endsTransaction = details.endsTransaction === true;
  }
}
