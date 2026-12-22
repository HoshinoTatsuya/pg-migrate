import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { RefusalError } from './refusal.error';
import type { JournalRow } from './types/journal-row.type';

/**
 * `applied_statements` of a row: `null` for a migration applied in full, the list of hashes for one that stopped
 * halfway. A value that is not such a list is a refusal: "cannot tell" is neither "applied" nor "pending".
 */
export function parseAppliedStatements(row: JournalRow, table: string): readonly string[] | null {
  if (row.appliedStatements === null) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(row.appliedStatements);
  } catch {
    value = undefined;
  }
  if (value === null) {
    return null;
  }
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string')) {
    throw new RefusalError(
      REFUSAL_REASON.journalRows,
      `the migrations table ${table}, row id ${row.id} (${row.name ?? 'no name'}): applied_statements is not a JSON list of ` +
        'statement hashes, so it is unknown whether the migration is applied; nothing was changed',
    );
  }
  return value;
}
