import { postgresIdentifier } from './postgres-identifier';
import type { DrizzleSnapshot } from './types/drizzle-snapshot.type';

/**
 * Table constraints according to the snapshot: the primary key as a set of columns (the snapshot
 * does not store the name of a column key), UNIQUE, foreign keys and CHECK by name
 * (as Postgres will store them). A constraint kind that is absent from the snapshot entirely
 * (an early drizzle-kit version without `checkConstraints`) is `undefined`: not
 * checked, rather than "zero expected".
 */
export function expectedConstraints(table: DrizzleSnapshot['tables'][string]): {
  readonly primaryKey: readonly string[];
  readonly unique: ReadonlySet<string> | undefined;
  readonly foreign: ReadonlySet<string> | undefined;
  readonly check: ReadonlySet<string> | undefined;
} {
  const columns = Object.values(table.columns);
  const composite = Object.values(table.compositePrimaryKeys ?? {}).flatMap((key) => key.columns ?? []);
  const primaryKey = [
    ...new Set([
      ...columns.filter((column) => column.primaryKey === true).map((column) => column.name),
      ...composite,
    ]),
  ].sort();
  const names = (
    record: Record<string, { readonly name: string }> | undefined,
    extra: readonly string[] = [],
  ): ReadonlySet<string> | undefined =>
    record === undefined && extra.length === 0
      ? undefined
      : new Set([...Object.values(record ?? {}).map((item) => item.name), ...extra].map(postgresIdentifier));
  const columnUnique = columns
    .filter((column) => column.isUnique === true && typeof column.uniqueName === 'string')
    .map((column) => column.uniqueName as string);
  return {
    primaryKey,
    unique: names(table.uniqueConstraints, columnUnique),
    foreign: names(table.foreignKeys),
    check: names(table.checkConstraints),
  };
}
