import type { Client } from 'pg';

import { appliedByName } from './applied-by-name';
import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { drizzleStatements } from './drizzle-statements';
import { journalRows } from './journal-rows';
import { parseCreateIndexIfNotExists } from './parse-create-index-if-not-exists';
import { qualifiedIndexName } from './qualified-index-name';
import { RefusalError } from './refusal.error';
import { requiredIndexes } from './required-indexes';
import { skippedByTimestamp } from './skipped-by-timestamp';
import type { HalfwayIndexes } from './types/halfway-indexes.type';
import type { IndexReference } from './types/index-reference.type';
import type { JournalLocation } from './types/journal-location.type';
import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';
import type { PendingIndex } from './types/pending-index.type';
import { withoutLeadingComments } from './without-leading-comments';

/**
 * Names (`schema.index`) of the indexes that the statements of migrations not recorded as applied create. An INVALID
 * index among them may have to be dropped, not rebuilt: rebuilding it with REINDEX makes a `CREATE INDEX` without
 * IF NOT EXISTS (what drizzle-kit writes) fail with "already exists" (42P07) on every deploy.
 *
 * Of a halfway migration (`-- drizzle:no-transaction`, 1.x):
 * `built`: by a statement already applied. The INVALID index of a partitioned table (`CREATE INDEX … ON ONLY`) among
 * them is waiting for the statements that are left to attach the partitions to it.
 * `remaining`: by a statement not applied yet. If one of them is INVALID, its build is the statement that failed, and
 * the next run repeats it.
 *
 * `pending`: by a migration that is not applied at all, either line; only by statements without IF NOT EXISTS, because
 * with it a rebuilt index is skipped and the migration goes on.
 *
 * Left out of `remaining` and `pending`: an index that an earlier statement not applied yet needs (`requiredIndexes`):
 * drizzle-kit writes `DROP INDEX x; CREATE INDEX x` for a changed index. Dropped by hand, that `DROP INDEX` would fail;
 * rebuilt, both statements pass. A migrations table that cannot be read as such is refused by its own check, not here.
 */
export async function halfwayIndexes(
  client: Client,
  folder: MigrationsFolder,
  journal: JournalLocation,
): Promise<HalfwayIndexes> {
  const names = {
    built: new Set<string>(),
    remaining: new Set<string>(),
    pending: new Map<string, PendingIndex>(),
  };
  const builds: {
    name: string;
    table: string;
    kind: keyof typeof names;
    tag: string;
    concurrently: boolean;
    after: readonly IndexReference[];
  }[] = [];
  try {
    let isApplied: (migration: LocalMigration) => boolean;
    let appliedStatements: (migration: LocalMigration) => number | undefined = () => undefined;
    if (folder.line === DRIZZLE_LINE.v045) {
      const rows = await journalRows(client, journal);
      const last = Math.max(...rows.map((row) => Number(row.created_at)));
      const skipped = new Set(skippedByTimestamp(folder, rows).map((migration) => migration.tag));
      isApplied = (migration) => migration.file.folderMillis <= last && !skipped.has(migration.tag);
    } else {
      const { applied, partial } = await appliedByName(client, folder, journal);
      isApplied = (migration) => applied.has(migration.tag);
      appliedStatements = (migration) => partial.get(migration.tag)?.applied.length;
    }
    const required: IndexReference[] = [];
    for (const migration of folder.migrations.filter((item) => !isApplied(item))) {
      const applied = appliedStatements(migration);
      const statements = applied === undefined ? migration.file.sql : drizzleStatements(migration.file).sql;
      for (const [index, statement] of statements.entries()) {
        const done = applied !== undefined && index < applied;
        const repeatable = parseCreateIndexIfNotExists(statement);
        const build =
          repeatable ??
          parseCreateIndexIfNotExists(
            withoutLeadingComments(statement)
              .trim()
              .replace(
                /^(CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?)(?!IF\s+NOT\s+EXISTS\s)/i,
                (head) => `${head}IF NOT EXISTS `,
              ),
          );
        if (build === undefined) {
          required.push(...(done ? [] : requiredIndexes(statement)));
        } else if (applied !== undefined || repeatable === undefined) {
          const kind = done ? 'built' : applied === undefined ? 'pending' : 'remaining';
          const concurrently = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\s/i.test(
            withoutLeadingComments(statement),
          );
          builds.push({
            name: build.name,
            table: build.table,
            kind,
            tag: migration.tag,
            concurrently,
            after: [...required],
          });
        }
      }
    }
  } catch (error) {
    if (!(error instanceof RefusalError)) {
      throw error;
    }
  }
  if (builds.length === 0) {
    return names;
  }
  // An index lives in the schema of its table. A table that cannot be found is left out: the index then
  // gets the advice of any INVALID one (rebuild, not drop).
  const { rows } = await client.query<{ table: string; schema: string }>(
    `SELECT t.name AS table, n.nspname AS schema
       FROM unnest($1::text[]) AS t(name)
       JOIN pg_class c ON c.oid = to_regclass(t.name)
       JOIN pg_namespace n ON n.oid = c.relnamespace`,
    [[...new Set(builds.map((build) => build.table))]],
  );
  const schemas = new Map(rows.map((row) => [row.table, row.schema] as const));
  const created = builds.flatMap((build) => {
    const schema = schemas.get(build.table);
    return schema === undefined ? [] : [{ ...build, schema, index: build.name }];
  });
  // Which of them exist, and which one a name without a schema means to this session.
  const existing = await client.query<{ schema: string; index: string; visible: boolean; valid: boolean }>(
    `SELECT n.nspname AS schema, c.relname AS index, pg_table_is_visible(c.oid) AS visible, i.indisvalid AS valid
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relname = ANY ($1::text[])`,
    [[...new Set(created.map((build) => build.index))]],
  );
  const found = new Map(existing.rows.map((row) => [qualifiedIndexName(row), row] as const));
  const pending = created.filter((build) => {
    const visible = found.get(qualifiedIndexName(build))?.visible === true;
    const needed = build.after.some(
      ({ schema, index }) => index === build.index && (schema === null ? visible : schema === build.schema),
    );
    if (build.kind === 'pending') {
      return !needed;
    }
    if (build.kind === 'built' || !needed) {
      names[build.kind].add(qualifiedIndexName(build));
    }
    return false;
  });
  for (const [at, { schema, index, tag, concurrently }] of pending.entries()) {
    // CONCURRENTLY runs outside a transaction: when it fails, the indexes built before it in the same file stay.
    const alsoExist = pending
      .slice(0, concurrently ? at : 0)
      .filter((other) => other.tag === tag && found.get(qualifiedIndexName(other))?.valid === true)
      .map((other) => ({ schema: other.schema, index: other.index }));
    names.pending.set(qualifiedIndexName({ schema, index }), { tag, concurrently, alsoExist });
  }
  return names;
}
