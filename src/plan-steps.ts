import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { MIGRATION_PHASE } from './constants/migration-phase.constant';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { STEP_KIND } from './constants/step-kind.constant';
import { RefusalError } from './refusal.error';
import type { DrizzleLine } from './types/drizzle-line.type';
import type { MigrationPhase } from './types/migration-phase.type';
import type { MigrationStep } from './types/migration-step.type';
import type { PendingMigration } from './types/pending-migration.type';

/**
 * Pending migrations as apply steps.
 *
 *  - Without marks and without `transactionPerMigration`: ONE step in a drizzle transaction,
 *    like drizzle's `migrate` (all pending ones in one transaction).
 *  - Otherwise consecutive transactional ones are one step (or one step per migration with
 *    `transactionPerMigration`), a marked one is its own step.
 *
 * Steps slice the journal, and drizzle 0.45 inside a step applies only migrations newer than
 * the last journal entry: a migration whose `when` timestamp is not newer than the previous one would be
 * skipped silently. So on 0.45 unordered timestamps are a refusal when slicing. drizzle 1.x applies a
 * step's migrations by name, whatever their timestamps: nothing to refuse there.
 *
 * Phase `expand` stops before the first pending contract migration
 * (it and everything after it are `deferred`). Phase `contract` refuses if
 * unapplied migrations stand before a pending contract migration: they did not exist when the code was rolled out.
 */
export function planSteps(
  pending: readonly PendingMigration[],
  options: {
    readonly transactionPerMigration: boolean;
    readonly phase: MigrationPhase | undefined;
    readonly line: DrizzleLine;
  },
): { steps: MigrationStep[]; deferred: PendingMigration[] } {
  let applied = [...pending];
  let deferred: PendingMigration[] = [];
  const firstContract = pending.findIndex(
    (migration) => migration.directives.phase === MIGRATION_PHASE.contract,
  );
  if (options.phase === MIGRATION_PHASE.expand && firstContract >= 0) {
    applied = pending.slice(0, firstContract);
    deferred = pending.slice(firstContract);
  }
  if (options.phase === MIGRATION_PHASE.contract && firstContract > 0) {
    const before = pending.slice(0, firstContract).map((migration) => migration.tag);
    throw new RefusalError(
      REFUSAL_REASON.phase,
      `phase contract: before contract migration ${pending[firstContract]?.tag}, ${before.join(', ')} are not applied — ` +
        'the new code version was rolled out without them. First phase expand (before rolling out the code), then contract (after)',
    );
  }
  const split =
    options.transactionPerMigration ||
    applied.some((migration) => migration.directives.kind !== STEP_KIND.transaction);
  if (!split) {
    return {
      steps: applied.length === 0 ? [] : [{ kind: STEP_KIND.transaction, migrations: applied }],
      deferred,
    };
  }
  for (let index = 1; options.line === DRIZZLE_LINE.v045 && index < applied.length; index += 1) {
    const previous = applied[index - 1];
    const current = applied[index];
    if (
      previous !== undefined &&
      current !== undefined &&
      current.file.folderMillis <= previous.file.folderMillis
    ) {
      throw new RefusalError(
        REFUSAL_REASON.folder,
        `migration timestamps out of order: ${current.tag} (when ${current.file.folderMillis}) is not newer than ` +
          `${previous.tag} (when ${previous.file.folderMillis}). Migrations are applied in steps, and drizzle ` +
          'would skip it silently. Give it a timestamp newer than the previous one (the when field in meta/_journal.json)',
      );
    }
  }
  const steps: MigrationStep[] = [];
  for (const migration of applied) {
    const previous = steps.at(-1);
    if (
      migration.directives.kind === STEP_KIND.transaction &&
      !options.transactionPerMigration &&
      previous?.kind === STEP_KIND.transaction
    ) {
      steps[steps.length - 1] = {
        kind: STEP_KIND.transaction,
        migrations: [...previous.migrations, migration],
      };
    } else {
      steps.push({ kind: migration.directives.kind, migrations: [migration] });
    }
  }
  return { steps, deferred };
}
