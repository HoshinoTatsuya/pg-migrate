import type { Client } from 'pg';

import { quoteIdent } from './quote-ident';
import type { CreateIndexStatement } from './types/create-index-statement.type';

/**
 * After Postgres skipped `CREATE INDEX … IF NOT EXISTS` (NOTICE 42P07): is the relation it found the index the
 * statement describes, and is it valid? `undefined` if so, otherwise what is wrong, with the fix.
 *
 * `IF NOT EXISTS` looks at the name only. The relation can be an INVALID index left by a failed build, a valid
 * index with another definition (non-unique where the statement says UNIQUE, another column, another
 * predicate), or not an index at all, and the step would be recorded as applied over any of them. It is looked
 * up where Postgres looked, in the schema of the table, whichever schemas the INVALID-index check covers.
 *
 * The definitions are compared as Postgres prints them (`pg_get_indexdef`), which needs the statement's
 * definition built: on an empty temporary copy of the table (`LIKE`: same columns, types and collations), in
 * a transaction that is rolled back. Nothing touches the table itself. A definition that cannot be built that
 * way, or a definition Postgres prints in an unexpected form, is a refusal: "could not compare" is not "the same".
 */
export async function checkSkippedIndex(
  client: Client,
  statement: CreateIndexStatement,
  lockTimeoutMs: number,
): Promise<string | undefined> {
  // The definition without the index and table names: "btree (email)", "btree (id) WHERE (status IS NULL)".
  const definitionSql = `
    SELECT i.indisunique AS "unique", i.indisvalid AS valid, d.def,
           CASE WHEN starts_with(d.def, h.head || h.tail) THEN substr(d.def, length(h.head || h.tail) + 1)
                WHEN starts_with(d.def, h.head || 'ONLY ' || h.tail) THEN substr(d.def, length(h.head || 'ONLY ' || h.tail) + 1)
           END AS body
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_class t ON t.oid = i.indrelid
      JOIN pg_namespace tn ON tn.oid = t.relnamespace
     CROSS JOIN LATERAL (SELECT pg_get_indexdef(i.indexrelid) AS def) d
     CROSS JOIN LATERAL (
       SELECT format('CREATE %sINDEX %s ON ', CASE WHEN i.indisunique THEN 'UNIQUE ' ELSE '' END, quote_ident(c.relname)) AS head,
              -- pg_get_indexdef calls this session's temporary schema pg_temp.
              format('%I.%I USING ', CASE WHEN tn.oid = pg_my_temp_schema() THEN 'pg_temp' ELSE tn.nspname END, t.relname) AS tail) h
     WHERE i.indexrelid = $1::regclass`;
  type Definition = { unique: boolean; valid: boolean; def: string; body: string | null };
  const { rows } = await client.query<{ oid: number; schema: string; kind: string; same_table: boolean }>(
    `SELECT c.oid, n.nspname AS schema, c.relkind::text AS kind,
            COALESCE((SELECT i.indrelid = t.oid FROM pg_index i WHERE i.indexrelid = c.oid), false) AS same_table
       FROM pg_class t
       JOIN pg_class c ON c.relnamespace = t.relnamespace AND c.relname = $2
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE t.oid = to_regclass($1)`,
    [statement.table, statement.name],
  );
  const existing = rows[0];
  if (existing === undefined) {
    return `no relation named ${statement.name} next to table ${statement.table} was found after the skip`;
  }
  const qualified = `${quoteIdent(existing.schema)}.${quoteIdent(statement.name)}`;
  const replace = `drop it (DROP INDEX CONCURRENTLY ${qualified}) so that the step builds the index it describes, or change the migration`;
  if (existing.kind !== 'i' && existing.kind !== 'I') {
    return `${qualified} exists and is not an index (relkind ${existing.kind}); rename one of them`;
  }
  if (!existing.same_table) {
    return `${qualified} is an index of another table, not of ${statement.table}; ${replace}`;
  }
  const found = (await client.query<Definition>(definitionSql, [String(existing.oid)])).rows[0];
  let wanted: Definition | undefined;
  let probeError: unknown;
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('lock_timeout', $1, true)", [`${lockTimeoutMs}ms`]);
    await client.query(`CREATE TEMP TABLE pg_migrate_index_probe (LIKE ${statement.table})`);
    await client.query(
      `CREATE ${statement.unique ? 'UNIQUE ' : ''}INDEX pg_migrate_index_probe_idx ON pg_temp.pg_migrate_index_probe ${statement.rest}`,
    );
    wanted = (await client.query<Definition>(definitionSql, ['pg_temp.pg_migrate_index_probe_idx'])).rows[0];
  } catch (error) {
    probeError = error;
  } finally {
    await client.query('ROLLBACK');
  }
  if (found === undefined || wanted === undefined || found.body === null || wanted.body === null) {
    const reason = probeError instanceof Error ? `: ${probeError.message}` : '';
    return `its definition (${found?.def ?? 'unknown'}) could not be compared with the statement's${reason}; ${replace}`;
  }
  if (found.unique !== wanted.unique || found.body !== wanted.body) {
    return (
      `it is ${found.unique ? 'UNIQUE ' : ''}${found.body}, and the statement describes ` +
      `${wanted.unique ? 'UNIQUE ' : ''}${wanted.body}; ${replace}`
    );
  }
  if (!found.valid) {
    return (
      `it is the index the statement describes, and it is INVALID (a failed build); rebuild it before the deploy: ` +
      `REINDEX INDEX CONCURRENTLY ${qualified}${found.unique ? ' (a unique index will not rebuild while the table has duplicates of its key)' : ''}`
    );
  }
  return undefined;
}
