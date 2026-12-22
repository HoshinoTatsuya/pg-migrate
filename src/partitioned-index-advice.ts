import { quoteIdent } from './quote-ident';
import type { InvalidIndex } from './types/invalid-index.type';

/** What makes the INVALID index of a partitioned table (`CREATE INDEX … ON ONLY`) valid. */
export function partitionedIndexAdvice(row: InvalidIndex): string {
  return (
    `${row.index} is the index of partitioned table ${row.table} (CREATE INDEX … ON ONLY): it stays INVALID until ` +
    'every partition has an index attached to it, and REINDEX does not change that. ' +
    (row.unattachedPartitions.length > 0
      ? `Partitions without one: ${row.unattachedPartitions.join(', ')}; for each, CREATE INDEX CONCURRENTLY on the ` +
        `partition, then ALTER INDEX ${quoteIdent(row.schema)}.${quoteIdent(row.index)} ATTACH PARTITION <that index>. `
      : 'Every partition has one attached, so one of those is INVALID itself: rebuild it first. ') +
    'To deploy while this is in progress, list it in ignoreInvalidIndexes. '
  );
}
