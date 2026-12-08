import type { Client } from 'pg';

import { appliedByName } from './applied-by-name';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { kitV1DrizzleSnapshot } from './kit-v1-drizzle-snapshot';
import { readKitV1Snapshots } from './read-kit-v1-snapshots';
import { reconstructKitV1State } from './reconstruct-kit-v1-state';
import { RefusalError } from './refusal.error';
import type { DrizzleSnapshot } from './types/drizzle-snapshot.type';
import type { JournalLocation } from './types/journal-location.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * The schema a database migrated from a drizzle-kit 1.x folder should have: rebuilt from the snapshots of
 * the migrations APPLIED in it (by name, as drizzle-orm 1.x records them), not of the whole folder. After
 * phase `expand` the contract migrations are not applied yet; with two branches applied and their merge
 * migration not yet, both branches count. No migrations table: the whole folder (the check then shows that
 * nothing is applied); a table without a single migration of the folder: a refusal, as on 0.x.
 *
 * A migration applied while one of its parents is not (only possible by applying migrations by hand) is a
 * refusal: its snapshot holds changes against a schema the database never had, and no rebuild matches it.
 */
export async function kitV1ExpectedSnapshot(
  client: Client,
  folder: MigrationsFolder,
  journal: JournalLocation,
): Promise<DrizzleSnapshot> {
  const snapshots = readKitV1Snapshots(folder);
  const { journal: rows, applied } = await appliedByName(client, folder, journal);
  const names =
    rows.state === 'missing'
      ? folder.migrations.map((migration) => migration.tag)
      : folder.migrations.filter((migration) => applied.has(migration.tag)).map((migration) => migration.tag);
  if (names.length === 0) {
    throw new RefusalError(
      REFUSAL_REASON.snapshot,
      `detectSchemaDrift: the journal ${rows.qualified} has none of the folder migrations (${folder.path}); there is nothing ` +
        'to compare the database with (the migrations of this folder were never applied, or it is a different journal: migrationsSchema/migrationsTable)',
    );
  }
  const appliedNames = new Set(names);
  const appliedIds = new Set(
    [...snapshots.values()]
      .filter((snapshot) => appliedNames.has(snapshot.folder))
      .map((snapshot) => snapshot.id),
  );
  if (appliedIds.size === 0) {
    throw new RefusalError(
      REFUSAL_REASON.snapshot,
      `detectSchemaDrift: none of the applied migrations of ${folder.path} has a snapshot.json; there is no schema to ` +
        'compare the database with',
    );
  }
  const origin = '00000000-0000-0000-0000-000000000000';
  for (const id of appliedIds) {
    const snapshot = snapshots.get(id);
    const missing = snapshot?.prevIds.find((parent) => parent !== origin && !appliedIds.has(parent));
    if (snapshot !== undefined && missing !== undefined) {
      throw new RefusalError(
        REFUSAL_REASON.snapshot,
        `detectSchemaDrift: migration ${snapshot.folder} is applied, but its parent ${snapshots.get(missing)?.folder} is ` +
          `not (${rows.qualified}). Its snapshot holds changes against a schema this database never had, so no ` +
          'rebuilt schema describes the database; apply the parent (runMigrations) and check again',
      );
    }
  }
  const parents = new Set(
    [...appliedIds].flatMap((id) => snapshots.get(id)?.prevIds ?? []).filter((id) => appliedIds.has(id)),
  );
  const leaves = [...snapshots.keys()].filter((id) => appliedIds.has(id) && !parents.has(id)).reverse();
  return kitV1DrizzleSnapshot(reconstructKitV1State(snapshots, leaves).rows());
}
