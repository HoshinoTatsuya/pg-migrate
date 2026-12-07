import type { CreateIndexStatement } from './types/create-index-statement.type';
import { withoutLeadingComments } from './without-leading-comments';

/**
 * Reads `CREATE [UNIQUE] INDEX [CONCURRENTLY] IF NOT EXISTS name ON [ONLY] table …`, the form Postgres skips
 * with NOTICE 42P07 when a relation with that name exists, whatever that relation is. Anything else, a
 * comment inside the head included, is `undefined`: the caller treats a skip it cannot read as a refusal.
 */
export function parseCreateIndexIfNotExists(statement: string): CreateIndexStatement | undefined {
  const ident = String.raw`(?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*)`;
  const head = new RegExp(
    String.raw`^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?IF\s+NOT\s+EXISTS\s+(${ident})\s+ON\s+(?:ONLY\s+)?` +
      String.raw`(${ident}(?:\s*\.\s*${ident}){0,2})(\s*\([\s\S]*|\s+[\s\S]*)$`,
    'iu',
  );
  const match = head.exec(withoutLeadingComments(statement).trim());
  if (match === null) {
    return undefined;
  }
  const [, unique, name = '', table = '', rest = ''] = match;
  return {
    // Postgres folds an unquoted identifier to lower case (ASCII letters only) and keeps a quoted one.
    name: name.startsWith('"')
      ? name.slice(1, -1).replaceAll('""', '"')
      : name.replace(/[A-Z]/g, (letter) => letter.toLowerCase()),
    table,
    unique: unique !== undefined,
    rest: rest.replace(/[\s;]+$/, '').trim(),
  };
}
