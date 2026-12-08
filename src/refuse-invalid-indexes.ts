import type { Client } from 'pg';

import { LEFTOVER_INDEX_NAME } from './constants/leftover-index-name.constant';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { hiddenIndexBuilds } from './hidden-index-builds';
import { listInvalidIndexes } from './list-invalid-indexes';
import { qualifiedIndexName } from './qualified-index-name';
import { quoteIdent } from './quote-ident';
import { RefusalError } from './refusal.error';

/**
 * Refuses the deploy on an INVALID index of the schema, BEFORE any change.
 *
 * An INVALID index is the trace of a failed `CREATE INDEX CONCURRENTLY` or `REINDEX
 * CONCURRENTLY`. A unique one is never the `ON CONFLICT` arbiter: an insert with a conflict target on it
 * answers 42P10 on EVERY call, while the application starts as if nothing happened. A non-unique one is an
 * index no query uses: the plans that need it silently run without it. The message says which applies.
 *
 * Three INVALID states are not a failed build, and refusing on them stopped legitimate deploys:
 *  - an index another session is building right now (a `CREATE INDEX CONCURRENTLY` in progress is
 *    INVALID from its first phase): a line, no refusal; if the build fails, the next run refuses it;
 *  - a rebuild leftover (`_ccnew`, `_ccold`), garbage next to an intact index: a line with DROP;
 *  - an index listed in `ignore` (`schema.index`): a line, no refusal.
 * The index of a partitioned table created `ON ONLY` is INVALID until every partition has an index
 * attached to it; it is refused (an upsert through the parent answers 42P10 too), with the ATTACH
 * commands instead of REINDEX, which does not validate it. Any other INVALID index is a real one; it is
 * rebuilt, not dropped (DROP would silently remove the constraint).
 */
export async function refuseInvalidIndexes(
  client: Client,
  log: (line: string) => void,
  schema: string = MIGRATE_DEFAULTS.SCHEMA,
  ignore: readonly string[] = [],
): Promise<void> {
  const rows = await listInvalidIndexes(client, [schema]);
  const qualified = (index: string): string => `${quoteIdent(schema)}.${quoteIdent(index)}`;
  const broken: typeof rows = [];
  for (const row of rows) {
    if (row.builtByPid !== null) {
      log(
        `index ${row.index} (${row.table}) is INVALID because session ${row.builtByPid} is building it right now ` +
          '(CREATE INDEX CONCURRENTLY or REINDEX CONCURRENTLY in progress): not refused; if that build fails, the next run refuses it',
      );
    } else if (LEFTOVER_INDEX_NAME.test(row.index)) {
      log(
        `index ${row.index} (${row.table}) is INVALID — a leftover of a failed *_CONCURRENTLY rebuild, ` +
          `never an arbiter; remove it: DROP INDEX CONCURRENTLY ${qualified(row.index)}`,
      );
    } else if (ignore.includes(qualifiedIndexName(row))) {
      log(`index ${row.index} (${row.table}) is INVALID and listed in ignoreInvalidIndexes: not refused`);
    } else {
      broken.push(row);
    }
  }
  if (broken.length === 0) {
    return;
  }
  const plain = broken.filter((row) => !row.partitioned);
  const partitioned = broken.filter((row) => row.partitioned);
  const unique = broken.filter((row) => row.unique).map((row) => row.index);
  const nonUnique = broken.filter((row) => !row.unique).map((row) => row.index);
  const hidden = await hiddenIndexBuilds(client);
  throw new RefusalError(
    REFUSAL_REASON.invalidIndex,
    `INVALID indexes in schema ${schema}: ${broken.map((row) => `${row.index} (table ${row.table})`).join(', ')}. ` +
      (unique.length > 0
        ? `Postgres does not choose an INVALID index as the ON CONFLICT arbiter: an insert with a conflict target on ${unique.join(', ')} ` +
          'answers 42P10 on every call, and depending on where the build failed, duplicates may still be accepted. '
        : '') +
      (nonUnique.length > 0
        ? `No query uses an INVALID index: plans that need ${nonUnique.join(', ')} run without it, and once such an index is ` +
          'ready, every write still maintains it. '
        : '') +
      (plain.length > 0
        ? 'Rebuild before the deploy, each with a separate statement outside a transaction: ' +
          // With the schema and quoting: the command is copied into psql as is, and
          // search_path there may not contain the service schema.
          plain.map((row) => `REINDEX INDEX CONCURRENTLY ${qualified(row.index)}`).join('; ') +
          '. ' +
          (plain.some((row) => row.unique)
            ? 'A unique index will not rebuild while the table has duplicates of its key: ' +
              // The planner looks for duplicates through the live index and does not see them: search without indexes.
              'find them first with SET enable_indexscan = off. '
            : '')
        : '') +
      partitioned
        .map(
          (row) =>
            `${row.index} is the index of partitioned table ${row.table} (CREATE INDEX … ON ONLY): it stays INVALID until ` +
            'every partition has an index attached to it, and REINDEX does not change that. ' +
            (row.unattachedPartitions.length > 0
              ? `Partitions without one: ${row.unattachedPartitions.join(', ')}; for each, CREATE INDEX CONCURRENTLY on the ` +
                `partition, then ALTER INDEX ${qualified(row.index)} ATTACH PARTITION <that index>. `
              : 'Every partition has one attached, so one of those is INVALID itself: rebuild it first. ') +
            'To deploy while this is in progress, list it in ignoreInvalidIndexes. ',
        )
        .join('') +
      (hidden.length > 0
        ? `Sessions ${hidden.join(', ')} are building indexes this role cannot see (pg_stat_progress_create_index needs ` +
          'pg_read_all_stats): if a listed index is theirs, wait for the build to finish. '
        : '') +
      'Every deploy stops here until each listed index is rebuilt, or listed in ignoreInvalidIndexes (schema.index) ' +
      'if it has to stay as it is for now. An index another session is building right now is not refused.',
  );
}
