import type { Client } from 'pg';

import { appliedByName } from './applied-by-name';
import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { drizzleStatements } from './drizzle-statements';
import { parseCreateIndexIfNotExists } from './parse-create-index-if-not-exists';
import { qualifiedIndexName } from './qualified-index-name';
import { RefusalError } from './refusal.error';
import type { HalfwayIndexes } from './types/halfway-indexes.type';
import type { JournalLocation } from './types/journal-location.type';
import type { MigrationsFolder } from './types/migrations-folder.type';
import { withoutLeadingComments } from './without-leading-comments';

/**
 * Names (`schema.index`) of the indexes that the statements of halfway migrations (`-- drizzle:no-transaction`) create.
 *
 * `built`: by a statement already applied. The INVALID index of a partitioned table (`CREATE INDEX … ON ONLY`) among
 * them is waiting for the statements that are left to attach the partitions to it.
 *
 * `remaining`: by a statement not applied yet. If one of them is INVALID, its build is the statement that failed, and
 * the next run repeats it: the index has to be dropped. Rebuilding it with REINDEX would make that statement fail with
 * "already exists" (42P07) forever, because drizzle-kit writes it without IF NOT EXISTS. A migrations table that
 * cannot be read as such is refused by its own check, not here.
 */
export async function halfwayIndexes(
  client: Client,
  folder: MigrationsFolder,
  journal: JournalLocation,
): Promise<HalfwayIndexes> {
  const names = { built: new Set<string>(), remaining: new Set<string>() };
  if (folder.line !== DRIZZLE_LINE.v1) {
    return names;
  }
  try {
    const { partial } = await appliedByName(client, folder, journal);
    for (const migration of folder.migrations) {
      const applied = partial.get(migration.tag)?.applied.length;
      if (applied === undefined) {
        continue;
      }
      for (const [index, statement] of drizzleStatements(migration.file).sql.entries()) {
        const created = parseCreateIndexIfNotExists(
          withoutLeadingComments(statement)
            .trim()
            .replace(
              /^(CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?)(?!IF\s+NOT\s+EXISTS\s)/i,
              (head) => `${head}IF NOT EXISTS `,
            ),
        );
        if (created !== undefined) {
          // An index lives in the schema of its table. A table that cannot be found is left out: the index then
          // gets the advice of any INVALID one (rebuild, not drop).
          const { rows } = await client.query<{ schema: string }>(
            `SELECT n.nspname AS schema FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE c.oid = to_regclass($1)`,
            [created.table],
          );
          const schema = rows[0]?.schema;
          if (schema !== undefined) {
            names[index < applied ? 'built' : 'remaining'].add(
              qualifiedIndexName({ schema, index: created.name }),
            );
          }
        }
      }
    }
  } catch (error) {
    if (!(error instanceof RefusalError)) {
      throw error;
    }
  }
  return names;
}
