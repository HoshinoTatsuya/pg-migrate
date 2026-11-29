import type { MigrationReport } from './migration-report.type';

/** Migration result of one schema in a multi-schema run. */
export interface SchemaRunReport {
  readonly schema: string;
  readonly status: 'applied' | 'failed' | 'not-started';
  readonly report?: MigrationReport;
  readonly error?: unknown;
}
