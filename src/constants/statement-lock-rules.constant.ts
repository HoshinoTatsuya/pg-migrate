import { statementLock } from '../statement-lock';
import type { StatementLock } from '../types/statement-lock.type';
import { NO_LOCK_MODE } from './no-lock-mode.constant';

/**
 * Which lock a statement takes, by the start of its text (without comments).
 * Order matters: the first match wins. This is a deploy review hint, not an SQL
 * parser: anything unknown is "not classified", not "safe".
 */
export const STATEMENT_LOCK_RULES: ReadonlyArray<readonly [RegExp, StatementLock]> = Object.freeze([
  [
    /^CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i,
    statementLock(
      'SHARE UPDATE EXCLUSIVE',
      false,
      false,
      'builds the index without stopping writes; outside a transaction',
    ),
  ],
  [
    /^CREATE\s+(UNIQUE\s+)?INDEX\b/i,
    statementLock('SHARE', true, false, 'writes to the table stop for the whole index build'),
  ],
  [
    /^REINDEX\b.*\bCONCURRENTLY\b/is,
    statementLock(
      'SHARE UPDATE EXCLUSIVE',
      false,
      false,
      'rebuild without stopping writes; outside a transaction',
    ),
  ],
  [/^REINDEX\b/i, statementLock('SHARE', true, true, 'writes stop, reads through the index wait')],
  [
    /^DROP\s+INDEX\s+CONCURRENTLY\b/i,
    statementLock('SHARE UPDATE EXCLUSIVE', false, false, 'outside a transaction'),
  ],
  [
    /^DROP\s+INDEX\b/i,
    statementLock('ACCESS EXCLUSIVE', true, true, 'short, but waits for all readers of the table'),
  ],
  [
    /^ALTER\s+TABLE\b.*\bVALIDATE\s+CONSTRAINT\b/is,
    statementLock('SHARE UPDATE EXCLUSIVE', false, false, 'checks rows without stopping writes'),
  ],
  [
    /^ALTER\s+TABLE\b.*\bNOT\s+VALID\b/is,
    statementLock('ACCESS EXCLUSIVE', true, true, 'short: rows are not checked'),
  ],
  [
    /^ALTER\s+TABLE\b.*\b(FOREIGN\s+KEY|REFERENCES)\b/is,
    statementLock(
      'SHARE ROW EXCLUSIVE',
      true,
      false,
      'both tables: writes stop while all rows are checked; NOT VALID + VALIDATE does not stop them',
    ),
  ],
  [
    /^ALTER\s+TABLE\b.*\bSET\s+NOT\s+NULL\b/is,
    statementLock('ACCESS EXCLUSIVE', true, true, 'held while all rows are checked'),
  ],
  [
    /^ALTER\s+TABLE\b.*\bALTER\s+(COLUMN\s+)?\S+\s+(SET\s+DATA\s+)?TYPE\b/is,
    statementLock('ACCESS EXCLUSIVE', true, true, 'a type change usually rewrites the whole table'),
  ],
  [
    /^ALTER\s+TABLE\b/i,
    statementLock(
      'ACCESS EXCLUSIVE',
      true,
      true,
      'short for metadata; any wait holds the query queue behind it',
    ),
  ],
  [/^(DROP\s+TABLE|TRUNCATE)\b/i, statementLock('ACCESS EXCLUSIVE', true, true, 'the table is unavailable')],
  [
    /^(UPDATE|DELETE|MERGE)\b/i,
    statementLock(
      'ROW EXCLUSIVE',
      false,
      false,
      'row locks are held until the end of the transaction: backfill in batches (batched)',
    ),
  ],
  [/^INSERT\b/i, statementLock('ROW EXCLUSIVE', false, false, 'an ordinary write')],
  // A new table that names an existing one locks that one until the end of the transaction (measured in pg_locks
  // on Postgres 15.20 and 17.11, src/statement-lock.db.spec.ts): PARTITION OF takes ACCESS EXCLUSIVE on the
  // parent, a foreign key SHARE ROW EXCLUSIVE on the referenced table, INHERITS SHARE UPDATE EXCLUSIVE on the parent.
  [
    /^CREATE\s+TABLE\b.*\bPARTITION\s+OF\b/is,
    statementLock(
      'ACCESS EXCLUSIVE',
      true,
      true,
      'the parent table is unavailable until the transaction ends',
    ),
  ],
  [
    /^CREATE\s+TABLE\b.*\b(FOREIGN\s+KEY|REFERENCES)\b/is,
    statementLock(
      'SHARE ROW EXCLUSIVE',
      true,
      false,
      'the referenced table: writes to it stop until the transaction ends',
    ),
  ],
  [
    /^CREATE\s+TABLE\b.*\)\s*INHERITS\s*\(/is,
    statementLock(
      'SHARE UPDATE EXCLUSIVE',
      false,
      false,
      'the parent table: writes go on, its schema changes and VACUUM wait',
    ),
  ],
  // Replacing an existing view takes ACCESS EXCLUSIVE on the view (measured as above): its readers wait.
  [
    /^CREATE\s+OR\s+REPLACE\s+VIEW\b/i,
    statementLock(
      'ACCESS EXCLUSIVE',
      false,
      true,
      'an existing view of that name: its readers wait until the transaction ends',
    ),
  ],
  [
    /^CREATE\s+(TABLE|SCHEMA|TYPE|SEQUENCE|EXTENSION|(OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE)|VIEW)\b/i,
    statementLock(
      NO_LOCK_MODE,
      false,
      false,
      'a new object; existing tables are at most read (ACCESS SHARE, which waits only behind ACCESS EXCLUSIVE)',
    ),
  ],
]);
