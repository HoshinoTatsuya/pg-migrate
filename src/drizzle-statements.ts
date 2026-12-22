import { createHash } from 'node:crypto';

import type { DrizzleMigration } from './types/drizzle-migration.type';

/**
 * The statements of a `-- drizzle:no-transaction` migration as drizzle-orm 1.x (rc.7 and later) runs and hashes
 * them: the directive line is not part of the first statement, and a statement's hash is
 * `st<number>:<sha256 of the trimmed text>`. The hashes must be drizzle's exactly: a migration one of the two
 * left halfway is continued by the other.
 */
export function drizzleStatements(file: DrizzleMigration): { sql: string[]; hashes: string[] } {
  const [first = '', ...rest] = file.sql;
  const [firstLine = ''] = first.split(/\r?\n/, 1);
  const sql = [first.slice(firstLine.length), ...rest];
  return {
    sql,
    hashes: sql.map(
      (statement, index) => `st${index + 1}:${createHash('sha256').update(statement.trim()).digest('hex')}`,
    ),
  };
}
