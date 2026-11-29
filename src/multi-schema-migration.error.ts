import type { SchemaRunReport } from './types/schema-run-report.type';

/** Multi-schema run: at least one schema was not migrated. A report for each one is in `reports`. */
export class MultiSchemaMigrationError extends Error {
  public override readonly name = 'MultiSchemaMigrationError';

  public constructor(public readonly reports: readonly SchemaRunReport[]) {
    const failed = reports.filter((report) => report.status === 'failed');
    super(
      `migrations not applied in schemas ${failed.map((report) => report.schema).join(', ')}` +
        (reports.some((report) => report.status === 'not-started')
          ? `; not started: ${reports
              .filter((report) => report.status === 'not-started')
              .map((report) => report.schema)
              .join(', ')}`
          : '') +
        `\n${failed
          .map(
            (report) =>
              `${report.schema}: ${report.error instanceof Error ? report.error.message.split('\n')[0] : String(report.error)}`,
          )
          .join('\n')}`,
    );
  }
}
