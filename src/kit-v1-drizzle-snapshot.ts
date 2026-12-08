import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { RefusalError } from './refusal.error';
import type { DrizzleSnapshot } from './types/drizzle-snapshot.type';
import type { KitV1Row } from './types/kit-v1-row.type';

/**
 * The entities of a rebuilt drizzle-kit 1.x schema in the shape of a 0.x snapshot, the shape the drift check
 * compares: tables with their columns, indexes and constraints. 1.x keeps every constraint kind as a list of
 * its own (possibly empty), so each kind is checked, including "none expected".
 *
 * A column type is written with its array dimensions (`text` + `dimensions: 1` is `text[]`, as 0.x wrote it);
 * the primary key is a constraint with its columns (1.x has no `primaryKey` flag on columns).
 *
 * Tables of `public` become tables without a schema, as 0.x recorded them: drizzle-kit 1.x writes their SQL
 * unqualified (`CREATE TABLE "users"`), so in a schema-per-tenant run they land in the tenant schema, and the
 * check compares them there (`options.schema`).
 */
export function kitV1DrizzleSnapshot(rows: readonly KitV1Row[]): DrizzleSnapshot {
  type Table = {
    name: string;
    schema: string;
    columns: Record<string, DrizzleSnapshot['tables'][string]['columns'][string]>;
    indexes: Record<string, { name: string; isUnique: boolean }>;
    uniqueConstraints: Record<string, { name: string }>;
    compositePrimaryKeys: Record<string, { name: string; columns: string[] }>;
    foreignKeys: Record<string, { name: string }>;
    checkConstraints: Record<string, { name: string }>;
  };
  const text = (row: KitV1Row, field: string): string => {
    const value = row[field];
    if (typeof value !== 'string') {
      throw new RefusalError(
        REFUSAL_REASON.snapshot,
        `detectSchemaDrift: ${row.entityType} entity without a ${field}: ${JSON.stringify(row)}`,
      );
    }
    return value;
  };
  const tables = new Map<string, Table>();
  for (const row of rows) {
    if (row.entityType === 'tables') {
      const schema = text(row, 'schema');
      const name = text(row, 'name');
      tables.set(JSON.stringify([schema, name]), {
        name,
        schema,
        columns: {},
        indexes: {},
        uniqueConstraints: {},
        compositePrimaryKeys: {},
        foreignKeys: {},
        checkConstraints: {},
      });
    }
  }
  const tableOf = (row: KitV1Row): Table => {
    const table = tables.get(JSON.stringify([text(row, 'schema'), text(row, 'table')]));
    if (table === undefined) {
      throw new RefusalError(
        REFUSAL_REASON.snapshot,
        `detectSchemaDrift: ${row.entityType} ${text(row, 'name')} belongs to table ${text(row, 'schema')}.${text(row, 'table')}, ` +
          'which the rebuilt schema does not have',
      );
    }
    return table;
  };
  for (const row of rows) {
    const name = typeof row.name === 'string' ? row.name : '';
    switch (row.entityType) {
      case 'columns': {
        const dimensions = typeof row.dimensions === 'number' ? row.dimensions : 0;
        tableOf(row).columns[name] = {
          name: text(row, 'name'),
          type: `${text(row, 'type')}${'[]'.repeat(dimensions)}`,
          notNull: row.notNull === true,
          ...(row.default === null || row.default === undefined ? {} : { default: row.default }),
          ...(row.generated === null || row.generated === undefined ? {} : { generated: row.generated }),
        };
        break;
      }
      case 'indexes':
        tableOf(row).indexes[name] = { name: text(row, 'name'), isUnique: row.isUnique === true };
        break;
      case 'pks':
        tableOf(row).compositePrimaryKeys[name] = {
          name: text(row, 'name'),
          columns: Array.isArray(row.columns) ? row.columns.map(String) : [],
        };
        break;
      case 'uniques':
        tableOf(row).uniqueConstraints[name] = { name: text(row, 'name') };
        break;
      case 'fks':
        tableOf(row).foreignKeys[name] = { name: text(row, 'name') };
        break;
      case 'checks':
        tableOf(row).checkConstraints[name] = { name: text(row, 'name') };
        break;
      default:
        break;
    }
  }
  return {
    tables: Object.fromEntries(
      [...tables].map(([key, table]) => [
        key,
        { ...table, schema: table.schema === 'public' ? '' : table.schema },
      ]),
    ),
  };
}
