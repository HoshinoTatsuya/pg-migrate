import { causeChain } from './cause-chain';
import type { LocalMigration } from './types/local-migration.type';

/**
 * Which migration of a transactional step failed. One migration: that one. Several (one drizzle transaction
 * for all pending migrations): drizzle wraps the failure in `DrizzleQueryError` whose `query` is the statement
 * text it sent, and that text is one of the statements of exactly one migration; anything else (the journal
 * insert, a statement two migrations share, a lost connection) is `null`.
 */
export function failedMigrationTag(migrations: readonly LocalMigration[], error: unknown): string | null {
  if (migrations.length === 1) {
    return migrations[0]?.tag ?? null;
  }
  const query = causeChain(error)
    .map((item) =>
      typeof item === 'object' && item !== null ? (item as { query?: unknown }).query : undefined,
    )
    .find((value): value is string => typeof value === 'string');
  if (query === undefined) {
    return null;
  }
  const matching = migrations.filter((migration) => migration.file.sql.includes(query));
  return matching.length === 1 ? (matching[0]?.tag ?? null) : null;
}
