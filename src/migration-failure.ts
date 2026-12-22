import { LOCK_HOLDER_CANDIDATES_SQL } from './constants/lock-holder-candidates-sql.constant';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { POSTGRES_ERROR_CODE } from './constants/postgres-error-code.constant';
import { STEP_KIND } from './constants/step-kind.constant';
import { MigrationStepError } from './migration-step.error';
import { quoteIdent } from './quote-ident';
import { valueText } from './value-text';

/**
 * A migrator failure with the cause in its text.
 *
 * Drizzle wraps a Postgres error in `Failed query: <statement>` and puts it
 * into `cause`, the apply step wraps it once more in `MigrationStepError`. The deploy
 * entry point logs `message`, so the operator would see the whole SQL and would not see
 * WHY it failed. The message, detail and hint of the deepest error of the chain
 * are lifted here; which step ran and in which way goes on its own line; the original error
 * stays in `cause`.
 *
 * The 55P03 hint tells the truth about what was done according to the step kind: the step's transaction
 * is rolled back entirely, while a step outside a transaction is not rolled back.
 */
export function migrationFailure(
  error: unknown,
  lockTimeoutMs: number = MIGRATE_DEFAULTS.LOCK_TIMEOUT_MS,
): Error {
  let reason: unknown = error;
  let step: MigrationStepError | undefined;
  for (let depth = 0; reason instanceof Error && depth < 6; depth += 1) {
    if (reason instanceof MigrationStepError) {
      step ??= reason;
    }
    if (!(reason.cause instanceof Error)) {
      break;
    }
    reason = reason.cause;
  }
  if (!(reason instanceof Error)) {
    return new Error(`Migrations not applied: ${valueText(reason)}`, { cause: error });
  }
  const extra = reason as Error & { code?: unknown; detail?: unknown; hint?: unknown };
  const lines = [`Migrations not applied: ${reason.message}`];
  if (typeof extra.detail === 'string' && extra.detail !== '') {
    lines.push(`detail: ${extra.detail}`);
  }
  if (typeof extra.hint === 'string' && extra.hint !== '') {
    lines.push(`hint: ${extra.hint}`);
  }
  const outside = step !== undefined && step.kind !== STEP_KIND.transaction;
  if (step !== undefined) {
    const others = step.tags.filter((tag) => tag !== step?.failedTag);
    lines.push(
      step.tags.length > 1
        ? `migration: ${step.failedTag ?? `one of ${step.tags.join(', ')}`} (in one ${step.endsTransaction ? 'step' : 'transaction'}` +
            `${step.failedTag === null ? '' : ` with ${others.join(', ')}`}${step.endsTransaction ? '' : ': all of them rolled back'})`
        : `migration: ${step.tags.join(', ')} (${outside ? 'outside a transaction' : 'in a transaction'})`,
    );
  }
  if (step?.endsTransaction) {
    lines.push(
      'a file of this step ends the transaction itself (COMMIT), so what ran before the failure may be committed and ' +
        'recorded: see what is left with plan before repeating',
    );
  }
  if (extra.code === POSTGRES_ERROR_CODE.LOCK_NOT_AVAILABLE) {
    const done = step?.recordSql
      ? 'A step outside a transaction is not rolled back: its statements stay applied'
      : step?.continues
        ? 'A step outside a transaction is not rolled back: the statements before the failure stay applied and are recorded ' +
          'in the journal — repeating continues after them (first remove the INVALID indexes left behind, if any)'
        : outside
          ? 'A step outside a transaction is not rolled back: the statements before the failure stay applied, the migration ' +
            'is not recorded in the journal; repeating is safe only if its statements are repeatable (IF NOT EXISTS) and the ' +
            'INVALID indexes left behind are removed'
          : step?.endsTransaction
            ? 'What the file committed itself stays applied'
            : 'The migration transaction that failed was rolled back entirely; steps applied earlier in this ' +
              'run stay applied and are recorded in the journal — repeating is safe';
    lines.push(
      `hint: the migration waited for a lock longer than ${lockTimeoutMs} ms — another transaction holds it ` +
        `(a dump, a psql session, a hung transaction). ${done}. Who holds it (run in the migrated database): ` +
        `${LOCK_HOLDER_CANDIDATES_SQL}; wait for it to end or terminate it and repeat the deploy`,
    );
  }
  if (step?.recordSql !== undefined) {
    lines.push(
      'the last statement is applied and could not be recorded in the migrations table, so the next run would repeat it ' +
        `(and fail, unless it is repeatable). Record it before repeating: ${step.recordSql}`,
    );
  }
  if (step !== undefined && step.leftInvalidIndexes.length > 0) {
    lines.push(
      `INVALID indexes left: ${step.leftInvalidIndexes.map((index) => `${index.schema}.${index.index} (table ${index.table})`).join(', ')}. ` +
        'A repeat with IF NOT EXISTS would skip them and record the migration as applied; remove them before repeating: ' +
        step.leftInvalidIndexes
          .map(
            (index) =>
              // CONCURRENTLY does not work on the index of a partitioned table.
              `DROP INDEX ${index.partitioned ? '' : 'CONCURRENTLY '}${quoteIdent(index.schema)}.${quoteIdent(index.index)}`,
          )
          .join('; ') +
        ' (or the cleanupInvalidIndexes option)',
    );
  }
  return new Error(lines.join('\n'), { cause: error });
}
