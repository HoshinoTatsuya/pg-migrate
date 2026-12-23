import type { Client } from 'pg';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { editedByTimestamp } from './edited-by-timestamp';
import { journalRows } from './journal-rows';
import { quoteIdent } from './quote-ident';
import { RefusalError } from './refusal.error';
import { skippedByTimestamp } from './skipped-by-timestamp';
import type { JournalLocation } from './types/journal-location.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * drizzle-orm 0.45: refuses the deploy on a migration drizzle would silently skip, BEFORE any change.
 *
 * drizzle applies a migration only if its timestamp (`when` in
 * `meta/_journal.json`) is newer than the LAST journal entry in the database. A migration from
 * a branch merged after a newer one gets a timestamp older than the applied one: drizzle 0.45
 * will not apply it on this deploy or any later 0.45 deploy, and will say nothing (the first deploy after an
 * upgrade to 1.x applies it, out of order). The database schema
 * drifts from the code silently, until the first query to a column that does not exist.
 *
 * A skipped one is a migration whose timestamp is not newer than the last journal entry, while the
 * journal has neither its hash nor its timestamp. If the timestamp is in the journal but the hash differs,
 * an applied migration was edited: drizzle will not touch it either, but the schema
 * matches the previous text, so that is a log line, not a refusal. But if
 * this timestamp in the journal is explained by ANOTHER folder file (its hash is applied), then this is
 * a second migration with the same timestamp: skipped, a refusal.
 */
export async function refuseSkippedInJournal(
  client: Client,
  log: (line: string) => void,
  folder: MigrationsFolder,
  journal: JournalLocation,
): Promise<void> {
  const qualified = `${quoteIdent(journal.schema)}.${quoteIdent(journal.table)}`;
  const applied = await journalRows(client, journal);
  if (applied.length === 0) {
    // Nothing is applied yet: drizzle applies everything in order.
    return;
  }
  const last = Math.max(...applied.map((row) => Number(row.created_at)));

  // The timestamp of an applied entry is "taken" by another folder file whose hash is applied:
  // this file is not an edit of an applied migration but another migration with the same timestamp,
  // and drizzle would skip it just as silently (editedByTimestamp).
  const editedTags = new Set(editedByTimestamp(folder, applied).map((migration) => migration.tag));
  if (editedTags.size > 0) {
    log(
      `applied migrations were edited after being applied: ${[...editedTags].join(', ')} — ` +
        'drizzle will not repeat them, the database matches the previous text (plan lists them as edited)',
    );
  }
  const skipped = skippedByTimestamp(folder, applied).map(({ file, tag }) => ({ ...file, tag }));
  if (skipped.length > 0) {
    throw new RefusalError(
      REFUSAL_REASON.skipped,
      `migrations ${skipped.map((file) => `${file.tag} (when ${file.folderMillis})`).join(', ')} are older than the last ` +
        `applied one (${last}, ${new Date(last).toISOString()}), and the journal ${qualified} does not have them: drizzle-orm 0.45 would skip ` +
        'them silently on every deploy, and the first deploy after an upgrade to drizzle-orm 1.x would apply them out of order. ' +
        'Usually this is a migration from a branch merged after a newer one. Give it a timestamp newer than ' +
        'the last applied one (the when field in meta/_journal.json and the order of entries) so that it gets applied. ' +
        'A database that already has it (a developer machine, staging) will run it again under the new timestamp.',
    );
  }
}
