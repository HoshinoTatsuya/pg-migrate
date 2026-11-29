/** Schema drift check options. */
export interface DriftOptions {
  /**
   * drizzle-kit migrations folder: `meta/_journal.json` and `meta/<idx>_snapshot.json` (0.x) or
   * `<name>/migration.sql` and `<name>/snapshot.json` (1.x).
   */
  readonly migrationsFolder: string;
  /**
   * Schema for snapshot tables recorded without a schema (`schema: ""`); default
   * `public`. For a tenant schema (`runMigrationsForSchemas`), its name, and
   * the journal is `migrationsSchema` of the same schema.
   */
  readonly schema?: string;
  /** Tables `schema.table` legitimately absent from the snapshot (foreign, internal). */
  readonly ignoreTables?: readonly string[];
  /** The migration journal is an internal table and is not counted as extra (default `drizzle.__drizzle_migrations`). */
  readonly migrationsSchema?: string;
  readonly migrationsTable?: string;
}
