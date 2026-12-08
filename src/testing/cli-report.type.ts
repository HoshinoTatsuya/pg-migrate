/** The fields of a `pg-migrate` JSON report the CLI specs read (the shipped JSON Schema is the full contract). */
export interface CliReport {
  readonly schemaVersion: number;
  readonly outcome: string;
  readonly exitCode: number;
  readonly changed: boolean | null;
  readonly connection: { host: string; port: number; database: string; user: string; source: string } | null;
  readonly drizzle: { version: string; line: string; from: string } | null;
  readonly journal: { schema: string; table: string; upgraded: boolean } | null;
  readonly applied: ReadonlyArray<{ tags: string[]; kind: string; rows?: number; batches?: number }>;
  readonly failedStep: {
    tags: string[];
    kind: string;
    failedTag: string | null;
    leftInvalidIndexes: Array<{ schema: string; index: string; table: string }>;
  } | null;
  readonly pending: number | null;
  readonly plan: { edited: string[] } | null;
  readonly drift: ReadonlyArray<{ kind: string; object: string }> | null;
  readonly signal: string | null;
  readonly error: {
    code: string;
    reason: string | null;
    message: string;
    sqlState: string | null;
    hint: string | null;
  } | null;
}
