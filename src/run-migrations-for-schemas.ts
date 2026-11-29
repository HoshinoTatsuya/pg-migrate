import type { Client } from 'pg';

import { createSchemaIfMissing } from './create-schema-if-missing';
import { MultiSchemaMigrationError } from './multi-schema-migration.error';
import { quoteIdent } from './quote-ident';
import { runMigrations } from './run-migrations';
import type { MultiSchemaOptions } from './types/multi-schema-options.type';
import type { SchemaRunReport } from './types/schema-run-report.type';

/**
 * The same migrations over a list of schemas (a schema per tenant): for each one,
 * `runMigrations` with the journal in that schema and `search_path` = the schema for the duration of its
 * migrations (statements without a schema land in it). A report for every schema;
 * a failure is a `MultiSchemaMigrationError` with the reports, by default after the first
 * failed schema (the rest are `not-started`), with `continueOnError` after all of them.
 * Cancellation (`signal`) always stops the walk: the remaining ones are `not-started`,
 * what is thrown is a `MultiSchemaMigrationError` if the cancellation interrupted a schema, otherwise
 * `signal.reason`. A schema that a neighbouring run creates at the same time is
 * not a failure.
 */
export async function runMigrationsForSchemas(
  client: Client,
  options: MultiSchemaOptions,
): Promise<SchemaRunReport[]> {
  const { schemas, continueOnError, ...rest } = options;
  if (schemas.length === 0) {
    throw new Error('runMigrationsForSchemas: the schema list is empty');
  }
  const duplicates = schemas.filter((schema, index) => schemas.indexOf(schema) !== index);
  if (duplicates.length > 0 || schemas.some((schema) => schema.trim() === '')) {
    throw new Error(`runMigrationsForSchemas: empty or repeated schemas (${duplicates.join(', ')})`);
  }
  const reports: SchemaRunReport[] = [];
  let stopped = false;
  let cancelled = false;
  for (const schema of schemas) {
    // Cancellation stops the walk with continueOnError too: the remaining schemas are not
    // started, rather than "failed" by cancellation one after another (each with CREATE SCHEMA).
    if (stopped || rest.signal?.aborted === true) {
      cancelled ||= !stopped;
      reports.push({ schema, status: 'not-started' });
      continue;
    }
    rest.log(`schema ${schema}: migrations`);
    try {
      await createSchemaIfMissing(client, schema);
      await client.query("SELECT set_config('search_path', $1, false)", [quoteIdent(schema)]);
      const report = await runMigrations(client, { ...rest, schema, migrationsSchema: schema });
      reports.push({ schema, status: 'applied', report });
    } catch (error) {
      reports.push({ schema, status: 'failed', error });
      rest.log(
        `schema ${schema}: failed — ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
      );
      stopped = continueOnError !== true;
    } finally {
      await client.query('RESET search_path').catch(() => undefined);
    }
  }
  if (reports.some((report) => report.status === 'failed')) {
    throw new MultiSchemaMigrationError(reports);
  }
  if (cancelled) {
    // Schemas left unstarted by cancellation: that is not a success.
    rest.signal?.throwIfAborted();
  }
  return reports;
}
