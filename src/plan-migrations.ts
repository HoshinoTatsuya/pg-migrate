import type { Client } from 'pg';

import { appliedByName } from './applied-by-name';
import { classifyStatementLock } from './classify-statement-lock';
import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { editedMigrations } from './edited-migrations';
import { outOfOrderMigrations } from './out-of-order-migrations';
import { pendingMigrations } from './pending-migrations';
import { planSteps } from './plan-steps';
import { readMigrationsFolder } from './read-migrations-folder';
import { refusalAsRunError } from './refusal-as-run-error';
import { sqlWithoutLiterals } from './sql-without-literals';
import type { MigrationPlan } from './types/migration-plan.type';
import type { PlanOptions } from './types/plan-options.type';

/**
 * A plan without applying (`--plan` of a deploy): which migrations will run, in which steps
 * (in a transaction, outside one, in batches), which statements take which lock, and
 * what is deferred until phase contract. Only reads the journal: no migration lock and
 * no changes (a 0.45 migrations table under drizzle-orm 1.x is read as its upgrade would name it); the
 * same slicing checks as `runMigrations` (unordered timestamps on 0.45, phase order) refuse. On 1.x
 * `outOfOrder` names the pending migrations older than the last applied one, which `runMigrations` refuses
 * without `allowOutOfOrder`; `edited` names the applied migrations whose text changed since (or a folder of
 * another application with the same timestamps): nothing is pending for them, the database matches the old
 * text. A migration an earlier run left halfway lists only its remaining statements. The basis of a CI "dangerous migration" check.
 */
export async function planMigrations(client: Client, options: PlanOptions): Promise<MigrationPlan> {
  try {
    const journal = {
      schema: options.migrationsSchema ?? MIGRATE_DEFAULTS.JOURNAL_SCHEMA,
      table: options.migrationsTable ?? MIGRATE_DEFAULTS.JOURNAL_TABLE,
    };
    const folder = readMigrationsFolder(options.migrationsFolder);
    const pending = await pendingMigrations(client, folder, journal);
    const { steps, deferred } = planSteps(pending, {
      transactionPerMigration: options.transactionPerMigration === true,
      phase: options.phase,
      line: folder.line,
    });
    let outOfOrder: string[] = [];
    if (folder.line === DRIZZLE_LINE.v1) {
      const { applied, partial } = await appliedByName(client, folder, journal);
      outOfOrder = outOfOrderMigrations(folder, applied, partial).late.map((migration) => migration.tag);
    }
    const edited = (await editedMigrations(client, folder, journal)).map((migration) => migration.tag);
    return {
      steps: steps.map((step) => ({
        kind: step.kind,
        migrations: step.migrations.map((migration) => ({
          tag: migration.tag,
          when: migration.file.folderMillis,
          phase: migration.directives.phase,
          ...(migration.resume === undefined ? {} : { appliedStatements: migration.resume.applied }),
          statements: migration.file.sql
            .slice(migration.resume?.applied ?? 0)
            // A chunk of comments only (a header followed by a statement-breakpoint) runs nothing.
            .filter((statement) => sqlWithoutLiterals(statement).trim() !== '')
            .map((statement) => ({ text: statement.trim(), lock: classifyStatementLock(statement) })),
        })),
      })),
      deferred: deferred.map((migration) => migration.tag),
      outOfOrder,
      edited,
    };
  } catch (error) {
    throw refusalAsRunError(error);
  }
}
