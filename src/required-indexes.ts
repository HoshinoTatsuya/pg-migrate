import { sqlWithoutLiterals } from './sql-without-literals';
import { storedIdentifier } from './stored-identifier';
import type { IndexReference } from './types/index-reference.type';

/**
 * The indexes that have to exist for the text to pass: named by `DROP INDEX`, `ALTER INDEX`, `REINDEX INDEX` or `COMMENT
 * ON INDEX` without `IF EXISTS`, in any statement of the text (one migration step may hold several).
 */
export function requiredIndexes(text: string): IndexReference[] {
  const ident = String.raw`(?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*)`;
  const name = String.raw`${ident}(?:\s*\.\s*${ident})*`;
  const statement = new RegExp(
    String.raw`(?<![\p{L}\p{N}_$"])(?:DROP|ALTER|REINDEX(?:\s*\([^)]*\))?|COMMENT\s+ON)\s+INDEX\s+(?:CONCURRENTLY\s+)?` +
      String.raw`(?!IF\s+EXISTS\s)(${name}(?:\s*,\s*${name})*)`,
    'giu',
  );
  const found: IndexReference[] = [];
  for (const [, list = ''] of sqlWithoutLiterals(text, { keepIdentifiers: true }).matchAll(statement)) {
    for (const [qualified] of list.matchAll(new RegExp(name, 'gu'))) {
      const parts = [...qualified.matchAll(new RegExp(ident, 'gu'))].map(([part]) => storedIdentifier(part));
      found.push({ schema: parts.at(-2) ?? null, index: parts.at(-1) ?? '' });
    }
  }
  return found;
}
