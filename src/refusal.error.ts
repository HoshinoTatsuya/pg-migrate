import type { RefusalReason } from './types/refusal-reason.type';

/**
 * A check refused: the reason is named where it is thrown, so the caller classifies by `reason`, not by the
 * text. Internal: `runMigrations`, `planMigrations` and `detectSchemaDrift` turn it into a
 * `MigrationRunError` with the same `reason`; the message is the one operators already know.
 */
export class RefusalError extends Error {
  public override readonly name = 'RefusalError';

  public constructor(
    public readonly reason: RefusalReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
