import { causeChain } from './cause-chain';
import { MIGRATION_OUTCOME } from './constants/migration-outcome.constant';
import { MigrationRunError } from './migration-run.error';
import { RefusalError } from './refusal.error';

/**
 * For the read-only entry points (`planMigrations`, `detectSchemaDrift`): a refusal becomes a
 * `MigrationRunError` `refused` with its reason and the same message; any other failure is returned as is.
 */
export function refusalAsRunError(error: unknown): unknown {
  const refusal = causeChain(error).find((item): item is RefusalError => item instanceof RefusalError);
  if (refusal === undefined || error instanceof MigrationRunError) {
    return error;
  }
  return new MigrationRunError(
    (error as Error).message,
    {
      outcome: MIGRATION_OUTCOME.refused,
      reason: refusal.reason,
      applied: [],
      journalUpgraded: false,
      failedStep: null,
      leftInvalidIndexes: [],
      lostConnection: null,
    },
    refusal,
  );
}
