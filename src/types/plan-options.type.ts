import type { MigrateOptions } from './migrate-options.type';

/** Plan options: those `runMigrations` options that the step split and the phase depend on. */
export type PlanOptions = Pick<
  MigrateOptions,
  'migrationsFolder' | 'migrationsSchema' | 'migrationsTable' | 'transactionPerMigration' | 'phase'
>;
