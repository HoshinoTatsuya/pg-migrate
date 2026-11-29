import type { MigrateOptions } from './migrate-options.type';

/** Multi-schema run options: the same as `runMigrations`, except schema and journal, which each schema has its own. */
export interface MultiSchemaOptions extends Omit<MigrateOptions, 'schema' | 'migrationsSchema'> {
  /** Schemas (one per tenant); each has its own journal inside it and its own `search_path`. */
  readonly schemas: readonly string[];
  /** Continue with the next schema after a failure (default: stop at the first one). */
  readonly continueOnError?: boolean;
}
