import type { Client } from 'pg';

import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { constraintDrift } from './constraint-drift';
import { expectedConstraints } from './expected-constraints';
import { kitV1ExpectedSnapshot } from './kit-v1-expected-snapshot';
import { normalizeColumnType } from './normalize-column-type';
import { postgresIdentifier } from './postgres-identifier';
import { readMigrationsFolder } from './read-migrations-folder';
import { readSnapshot } from './read-snapshot';
import { refusalAsRunError } from './refusal-as-run-error';
import { snapshotEntry } from './snapshot-entry';
import type { DriftOptions } from './types/drift-options.type';
import type { DrizzleSnapshot } from './types/drizzle-snapshot.type';
import type { SchemaDrift } from './types/schema-drift.type';

/**
 * Compares the live database with the drizzle-kit snapshot (`meta/<idx>_snapshot.json`)
 * of the last folder migration APPLIED in the database (after phase expand
 * the contract migrations are not applied yet, and the snapshot of the last journal entry would describe
 * a schema that does not exist): tables, columns (type, NOT NULL, presence of DEFAULT),
 * indexes (including INVALID) and constraints (primary key, UNIQUE, foreign
 * keys, CHECK) of the schemas the snapshot knows. A manual change in production (a column,
 * an index, a dropped NOT NULL or PRIMARY KEY) is otherwise invisible until the next
 * broken migration. Reads the catalog only.
 *
 * Snapshot tables without a schema go to `options.schema` (default `public`): that is how
 * a tenant schema migrated by `runMigrationsForSchemas` is checked.
 *
 * drizzle-kit 1.x folders: only the first migration's `snapshot.json` holds the whole schema, every later
 * one holds its changes against its parents. The schema of the applied migrations is rebuilt from the base
 * and the changes exactly as drizzle-kit 1.0 rebuilds it (renames move the columns, indexes and constraints
 * that refer to the renamed table, column, enum or schema; merges of branches apply the other branch's
 * changes), and anything that cannot be rebuilt (an unknown snapshot version or entity, a missing parent)
 * is a refusal before any comparison, never a partial schema.
 *
 * Limits: DEFAULT is compared by presence, not by expression (`now()` in the snapshot and
 * `now()` / `CURRENT_TIMESTAMP` in the catalog are the same); the type after
 * synonym normalization (`varchar` → `character varying`, serial → integer);
 * constraints by name (the primary key by columns), not by definition.
 * Constraint indexes (primary key, UNIQUE) are not counted as extra indexes:
 * they are checked as constraints.
 */
export async function detectSchemaDrift(client: Client, options: DriftOptions): Promise<SchemaDrift[]> {
  try {
    const folder = readMigrationsFolder(options.migrationsFolder);
    const journalSchema = options.migrationsSchema ?? MIGRATE_DEFAULTS.JOURNAL_SCHEMA;
    const journalTable = options.migrationsTable ?? MIGRATE_DEFAULTS.JOURNAL_TABLE;
    const journal = { schema: journalSchema, table: journalTable };
    let snapshot: DrizzleSnapshot;
    if (folder.line === DRIZZLE_LINE.v1) {
      snapshot = await kitV1ExpectedSnapshot(client, folder, journal);
    } else {
      const migration = await snapshotEntry(client, folder, journal);
      if (migration === undefined) {
        return [];
      }
      snapshot = readSnapshot(folder, migration);
    }
    const defaultSchema = options.schema ?? MIGRATE_DEFAULTS.SCHEMA;
    const ignored = new Set([...(options.ignoreTables ?? []), `${journalSchema}.${journalTable}`]);
    const expected = Object.values(snapshot.tables).map((table) => ({
      ...table,
      schema: table.schema === '' ? defaultSchema : table.schema,
    }));
    const schemas = [...new Set(expected.map((table) => table.schema))];
    const { rows: columns } = await client.query<{
      schema: string;
      table: string;
      column: string;
      type: string;
      not_null: boolean;
      has_default: boolean;
    }>(
      `SELECT n.nspname AS schema, c.relname AS table, a.attname AS column,
              format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null, a.atthasdef AS has_default
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY($1::text[]) AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
          AND NOT c.relispartition`,
      [schemas],
    );
    const { rows: indexes } = await client.query<{
      schema: string;
      table: string;
      index: string;
      unique: boolean;
      valid: boolean;
      constraint: boolean;
    }>(
      `SELECT n.nspname AS schema, t.relname AS table, c.relname AS index, i.indisunique AS unique,
              i.indisvalid AS valid,
              EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid) AS constraint
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY($1::text[])`,
      [schemas],
    );
    const { rows: constraints } = await client.query<{
      schema: string;
      table: string;
      name: string;
      type: 'p' | 'u' | 'f' | 'c';
      columns: string[];
    }>(
      `SELECT n.nspname AS schema, t.relname AS table, k.conname AS name, k.contype::text AS type,
              ARRAY(SELECT a.attname::text FROM pg_attribute a
                     WHERE a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey) ORDER BY 1) AS columns
         FROM pg_constraint k
         JOIN pg_class t ON t.oid = k.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = ANY($1::text[]) AND k.contype IN ('p', 'u', 'f', 'c')`,
      [schemas],
    );
    const drift: SchemaDrift[] = [];
    const liveTables = new Set(columns.map((row) => `${row.schema}.${row.table}`));
    const knownTables = new Set(expected.map((table) => `${table.schema}.${table.name}`));
    for (const table of expected) {
      const qualified = `${table.schema}.${table.name}`;
      if (ignored.has(qualified)) {
        continue;
      }
      if (!liveTables.has(qualified)) {
        drift.push({ kind: 'missing-table', object: qualified });
        continue;
      }
      const live = new Map(
        columns
          .filter((row) => row.schema === table.schema && row.table === table.name)
          .map((row) => [row.column, row]),
      );
      for (const column of Object.values(table.columns)) {
        const object = `${qualified}.${column.name}`;
        const actual = live.get(column.name);
        if (actual === undefined) {
          drift.push({ kind: 'missing-column', object });
          continue;
        }
        const want = normalizeColumnType(column.type);
        const have = normalizeColumnType(actual.type);
        if (want !== have) {
          drift.push({ kind: 'column-type', object, expected: want, actual: have });
        }
        if ((column.notNull === true) !== actual.not_null) {
          drift.push({
            kind: 'column-nullability',
            object,
            expected: column.notNull === true ? 'NOT NULL' : 'NULL',
            actual: actual.not_null ? 'NOT NULL' : 'NULL',
          });
        }
        // A generated column keeps its expression where a DEFAULT would be (pg_attribute.atthasdef).
        const wantDefault =
          column.default !== undefined || column.generated !== undefined || /serial/i.test(column.type);
        if (wantDefault !== actual.has_default) {
          drift.push({
            kind: 'column-default',
            object,
            expected: wantDefault ? 'DEFAULT' : 'no DEFAULT',
            actual: actual.has_default ? 'DEFAULT' : 'no DEFAULT',
          });
        }
      }
      const declared = new Set(Object.keys(table.columns).map((key) => table.columns[key]?.name ?? key));
      for (const name of live.keys()) {
        if (!declared.has(name)) {
          drift.push({ kind: 'extra-column', object: `${qualified}.${name}` });
        }
      }
      const liveIndexes = new Map(
        indexes
          .filter((row) => row.schema === table.schema && row.table === table.name)
          .map((row) => [row.index, row]),
      );
      const declaredIndexes = Object.values(table.indexes ?? {}).map((declaredIndex) => ({
        ...declaredIndex,
        name: postgresIdentifier(declaredIndex.name),
      }));
      for (const declaredIndex of declaredIndexes) {
        const actual = liveIndexes.get(declaredIndex.name);
        const object = `${table.schema}.${declaredIndex.name}`;
        if (actual === undefined) {
          drift.push({ kind: 'missing-index', object });
          continue;
        }
        if (!actual.valid) {
          // An INVALID index (a failed CREATE INDEX CONCURRENTLY) serves no queries and
          // does not enforce uniqueness: it exists by name, not in substance.
          drift.push({ kind: 'index-invalid', object, expected: 'VALID', actual: 'INVALID' });
        }
        if ((declaredIndex.isUnique === true) !== actual.unique) {
          drift.push({
            kind: 'index-uniqueness',
            object,
            expected: declaredIndex.isUnique === true ? 'UNIQUE' : 'not UNIQUE',
            actual: actual.unique ? 'UNIQUE' : 'not UNIQUE',
          });
        }
      }
      const declaredNames = new Set(declaredIndexes.map((declaredIndex) => declaredIndex.name));
      for (const [name, row] of liveIndexes) {
        if (!declaredNames.has(name) && !row.constraint) {
          drift.push({ kind: 'extra-index', object: `${table.schema}.${name}` });
        }
      }
      drift.push(
        ...constraintDrift(
          qualified,
          expectedConstraints(table),
          constraints.filter((row) => row.schema === table.schema && row.table === table.name),
        ),
      );
    }
    for (const qualified of liveTables) {
      if (!knownTables.has(qualified) && !ignored.has(qualified)) {
        drift.push({ kind: 'extra-table', object: qualified });
      }
    }
    return drift;
  } catch (error) {
    throw refusalAsRunError(error);
  }
}
