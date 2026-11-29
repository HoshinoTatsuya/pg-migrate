import type { MigrateOptions } from './migrate-options.type';

/**
 * Plan options: those `runMigrations` options that the step split and the phase depend on. Out-of-order
 * migrations are listed in the plan (`outOfOrder`) rather than refused, so `allowOutOfOrder` is not one.
 */
export type PlanOptions = Pick<
  MigrateOptions,
  'migrationsFolder' | 'migrationsSchema' | 'migrationsTable' | 'transactionPerMigration' | 'phase'
>;
