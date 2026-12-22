import type { Client } from 'pg';

import { STEP_KIND } from './constants/step-kind.constant';
import { drizzleMigrate } from './drizzle-migrate';
import { endsTransaction } from './ends-transaction';
import { failedMigrationTag } from './failed-migration-tag';
import { MigrationStepError } from './migration-step.error';
import { pendingMigrations } from './pending-migrations';
import { planSteps } from './plan-steps';
import { runBatchedStep } from './run-batched-step';
import { runNoTransactionStep } from './run-no-transaction-step';
import type { ApplyContext } from './types/apply-context.type';
import type { MigrationsFolder } from './types/migrations-folder.type';
import type { StepReport } from './types/step-report.type';

/**
 * Applies pending migrations in steps (`planSteps`): transactional ones with the same
 * function drizzle's `migrate` calls (one transaction per step, drizzle hashes and
 * journal; `drizzleMigrate`), marked ones outside a transaction (`runNoTransactionStep`) or
 * in batches (`runBatchedStep`). Without marks and without `transactionPerMigration`:
 * exactly one drizzle transaction for all pending ones, as before 0.4.0.
 *
 * Every step is a log line with its duration; longer than `slowMigrationMs`, a
 * warning. A step failure is a `MigrationStepError` (which migrations, which
 * way), the original failure is in `cause`.
 */
export async function applyMigrations(
  client: Client,
  folder: MigrationsFolder,
  context: ApplyContext,
): Promise<{ steps: StepReport[]; deferred: string[] }> {
  const pending = await pendingMigrations(client, folder, context.journal);
  const { steps, deferred } = planSteps(pending, {
    transactionPerMigration: context.transactionPerMigration,
    phase: context.phase,
    line: folder.line,
  });
  if (deferred.length > 0) {
    context.log(
      `phase expand: deferred until phase contract — ${deferred.map((migration) => migration.tag).join(', ')}`,
    );
  }
  if (steps.some((step) => step.kind !== STEP_KIND.transaction)) {
    // drizzle creates the journal itself in a transactional step; a step outside a transaction
    // needs it before the first write: an empty run creates the schema and the table.
    await drizzleMigrate(client, [], context.journal);
  }
  const reports: StepReport[] = [];
  for (const step of steps) {
    context.signal?.throwIfAborted();
    context.onStepStart?.();
    const tags = step.migrations.map((migration) => migration.tag);
    const started = performance.now();
    let batched: { rows: number; batches: number } | undefined;
    const [single] = step.migrations;
    if (step.kind === STEP_KIND.transaction || single === undefined) {
      try {
        await drizzleMigrate(
          client,
          step.migrations.map((migration) => migration.file),
          context.journal,
        );
      } catch (error) {
        throw new MigrationStepError(tags, step.kind, error, [], failedMigrationTag(step.migrations, error), {
          endsTransaction: step.migrations.some((migration) => endsTransaction(migration.file.sql)),
        });
      }
    } else {
      try {
        if (step.kind === STEP_KIND.noTransaction) {
          await runNoTransactionStep(client, single, context);
        } else {
          batched = await runBatchedStep(client, single, context);
        }
      } catch (error) {
        // Any step failure carries the tag and the kind: the INVALID check before the statements,
        // the session ceiling, and the journal write after them alike.
        throw error instanceof MigrationStepError ? error : new MigrationStepError(tags, step.kind, error);
      }
    }
    const durationMs = performance.now() - started;
    const report: StepReport = { tags, kind: step.kind, durationMs, ...batched };
    reports.push(report);
    context.onStep?.(report);
    context.log(
      `applied: ${tags.join(', ')} (${step.kind}) in ${Math.round(durationMs)} ms` +
        (batched === undefined ? '' : `, batches ${batched.batches}, rows ${batched.rows}`),
    );
    if (durationMs >= context.slowMigrationMs) {
      context.log(
        `slow migration: ${tags.join(', ')} — ${Math.round(durationMs)} ms (threshold ${context.slowMigrationMs} ms)`,
      );
    }
  }
  return { steps: reports, deferred: deferred.map((migration) => migration.tag) };
}
