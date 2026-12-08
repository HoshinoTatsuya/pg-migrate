import { causeChain } from './cause-chain';
import { MIGRATION_OUTCOME } from './constants/migration-outcome.constant';
import { isConnectionFailure } from './is-connection-failure';
import { LockWaitExceededError } from './lock-wait-exceeded.error';
import { MigrationRunError } from './migration-run.error';
import { MigrationStepError } from './migration-step.error';
import { RefusalError } from './refusal.error';
import type { MigrationOutcome } from './types/migration-outcome.type';
import type { RunProgress } from './types/run-progress.type';
import { valueText } from './value-text';

/**
 * A `runMigrations` failure as a `MigrationRunError`. The outcome comes from the stage (`progress`) and the
 * error classes, in this order:
 *
 *  1. the connection was lost while a step ran → `unknown` (the step may or may not have committed);
 *  2. the signal was aborted and its reason (or an AbortError) is in the chain → `interrupted`;
 *  3. the connection was lost before any step → `connection-lost`; after a finished step → `failed`;
 *  4. the lock wait ceiling → `lock-wait-exceeded`;
 *  5. a refusal before the first step → `refused` with its reason;
 *  6. anything else → `failed` (with the refusal's reason if a check after or between steps refused).
 *
 * The message is the text the run already gave; the cause is the first error of the chain that is not a
 * text wrapper (so a step failure's cause is its `MigrationStepError`).
 */
export function migrationRunError(
  error: unknown,
  progress: RunProgress,
  signal: AbortSignal | undefined,
): MigrationRunError {
  if (error instanceof MigrationRunError) {
    return error;
  }
  const chain = causeChain(error);
  const cause = chain.find(
    (item) => !(typeof item === 'object' && item !== null && progress.wrappers.has(item)),
  );
  const step = chain.find((item): item is MigrationStepError => item instanceof MigrationStepError);
  const refusal = chain.find((item): item is RefusalError => item instanceof RefusalError);
  const lost = progress.lost !== undefined || chain.some((item) => isConnectionFailure(item));
  const aborted =
    signal?.aborted === true &&
    chain.some((item) => item === signal.reason || (item instanceof Error && item.name === 'AbortError'));
  let outcome: MigrationOutcome;
  if (lost && progress.stepRunning) {
    outcome = MIGRATION_OUTCOME.unknown;
  } else if (aborted) {
    outcome = MIGRATION_OUTCOME.interrupted;
  } else if (lost) {
    outcome = progress.stepStarted ? MIGRATION_OUTCOME.failed : MIGRATION_OUTCOME.connectionLost;
  } else if (chain.some((item) => item instanceof LockWaitExceededError)) {
    outcome = MIGRATION_OUTCOME.lockWaitExceeded;
  } else if (refusal !== undefined && !progress.stepStarted) {
    outcome = MIGRATION_OUTCOME.refused;
  } else {
    outcome = MIGRATION_OUTCOME.failed;
  }
  const notApplied = 'Migrations not applied: ';
  const text = error instanceof Error ? error.message : valueText(error);
  // "Migrations not applied" is true of the failed step only: the steps this run finished before it stay.
  const message =
    progress.applied.length > 0 && text.startsWith(notApplied)
      ? `Migration failed; applied by this run before it and kept: ${progress.applied
          .flatMap((step) => step.tags)
          .join(', ')}. ${text.slice(notApplied.length)}`
      : text;
  return new MigrationRunError(
    message,
    {
      outcome,
      reason: refusal?.reason ?? null,
      applied: [...progress.applied],
      journalUpgraded: progress.journalUpgraded,
      failedStep: step === undefined ? null : { tags: step.tags, kind: step.kind, failedTag: step.failedTag },
      leftInvalidIndexes: step?.leftInvalidIndexes ?? [],
      lostConnection: progress.lost ?? null,
    },
    cause,
  );
}
