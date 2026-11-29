import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { Client } from 'pg';

import { quoteIdent } from './quote-ident';

/**
 * Refuses the deploy on a migration drizzle would silently skip, BEFORE any change.
 *
 * drizzle applies a migration only if its timestamp (`when` in
 * `meta/_journal.json`) is newer than the LAST journal entry in the database. A migration from
 * a branch merged after a newer one gets a timestamp older than the applied one: drizzle
 * will not apply it now or later, and will say nothing. The database schema
 * drifts from the code silently, until the first query to a column that does not exist.
 *
 * A skipped one is a migration whose timestamp is not newer than the last journal entry, while the
 * journal has neither its hash nor its timestamp. If the timestamp is in the journal but the hash differs,
 * an applied migration was edited: drizzle will not touch it either, but the schema
 * matches the previous text, so that is a log line, not a refusal. But if
 * this timestamp in the journal is explained by ANOTHER folder file (its hash is applied), then this is
 * a second migration with the same timestamp: skipped, a refusal.
 */
export async function refuseSkippedMigrations(
  client: Client,
  log: (line: string) => void,
  migrationsFolder: string,
  journal: { schema: string; table: string },
): Promise<void> {
  const qualified = `${quoteIdent(journal.schema)}.${quoteIdent(journal.table)}`;
  const exists = await client.query<{ journal: string | null }>('SELECT to_regclass($1) AS journal', [
    qualified,
  ]);
  if (exists.rows[0]?.journal === null || exists.rows[0]?.journal === undefined) {
    // No journal yet: drizzle applies everything in order.
    return;
  }
  const applied = (
    await client.query<{ hash: string; created_at: string }>(`SELECT hash, created_at FROM ${qualified}`)
  ).rows;
  if (applied.length === 0) {
    return;
  }
  const last = Math.max(...applied.map((row) => Number(row.created_at)));
  const appliedHashes = new Set(applied.map((row) => row.hash));
  const appliedMillis = new Set(applied.map((row) => Number(row.created_at)));

  const files = readMigrationFiles({ migrationsFolder });
  const tags = readJournalTags(migrationsFolder);
  const behind = files
    .map((file, idx) => ({ ...file, tag: tags[idx] ?? `#${idx}` }))
    .filter((file) => file.folderMillis <= last && !appliedHashes.has(file.hash));

  // The timestamp of an applied entry is "taken" by another folder file whose hash is applied:
  // this file is not an edit of an applied migration but another migration with the same timestamp,
  // and drizzle would skip it just as silently.
  const appliedHere = new Set(
    files.filter((file) => appliedHashes.has(file.hash)).map((file) => file.folderMillis),
  );
  const edited = behind.filter(
    (file) => appliedMillis.has(file.folderMillis) && !appliedHere.has(file.folderMillis),
  );
  if (edited.length > 0) {
    log(
      `applied migrations were edited after being applied: ${edited.map((file) => file.tag).join(', ')} — ` +
        'drizzle will not repeat them, the database matches the previous text',
    );
  }
  const skipped = behind.filter((file) => !edited.includes(file));
  if (skipped.length > 0) {
    throw new Error(
      `migrations ${skipped.map((file) => `${file.tag} (when ${file.folderMillis})`).join(', ')} are older than the last ` +
        `applied one (${last}, ${new Date(last).toISOString()}), and the journal ${qualified} does not have them: drizzle would skip ` +
        'them silently and forever. Usually this is a migration from a branch merged after a newer one. Give it a timestamp newer than ' +
        'the last applied one (the when field in meta/_journal.json and the order of entries) so that it gets applied.',
    );
  }
}

/** Tags of the drizzle-kit journal entries, in the same order as readMigrationFiles. */
function readJournalTags(migrationsFolder: string): string[] {
  const parsed = JSON.parse(readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')) as {
    entries?: Array<{ tag?: unknown }>;
  };
  return (parsed.entries ?? []).map((entry, idx) => (typeof entry.tag === 'string' ? entry.tag : `#${idx}`));
}
