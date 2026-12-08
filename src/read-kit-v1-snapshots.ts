import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { RefusalError } from './refusal.error';
import type { KitV1Delta } from './types/kit-v1-delta.type';
import type { KitV1Row } from './types/kit-v1-row.type';
import type { KitV1Snapshot } from './types/kit-v1-snapshot.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * The `snapshot.json` of every migration of a drizzle-kit 1.x folder, by id, in folder order. A migration
 * folder without `snapshot.json` (written by hand) is left out, as drizzle-kit leaves it out of its own
 * history: the drift check then reports what such a migration changed, because drizzle-kit does not know it.
 *
 * Refusals, naming the file: a snapshot that is not JSON, not postgres, not version 10 (the version
 * drizzle-kit 1.0 writes and the only one it rebuilds a schema from: older ones need `drizzle-kit up`, newer
 * ones may hold changes this check cannot replay), of an unknown shape, an id used twice, a parent that is
 * not in the folder, no base snapshot or two of them. Each of these leaves the schema undefined.
 */
export function readKitV1Snapshots(folder: MigrationsFolder): Map<string, KitV1Snapshot> {
  const snapshots = new Map<string, KitV1Snapshot>();
  const origin = '00000000-0000-0000-0000-000000000000';
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  const isRow = (value: unknown): value is KitV1Row =>
    isRecord(value) && typeof value.entityType === 'string';
  const isDelta = (value: unknown): value is KitV1Delta => {
    if (!isRecord(value)) {
      return false;
    }
    if (value.op === 'create') {
      return isRow(value.row);
    }
    const keyed = typeof value.key === 'string' && value.key.includes('\0');
    if (value.op === 'drop') {
      return keyed;
    }
    return (value.op === 'alter' || value.op === 'rename') && keyed && isRecord(value.set);
  };
  for (const migration of folder.migrations) {
    const path = join(folder.path, migration.tag, 'snapshot.json');
    if (!existsSync(path)) {
      continue;
    }
    const refuse = (problem: string): Error =>
      new RefusalError(
        REFUSAL_REASON.snapshot,
        `detectSchemaDrift: ${path}: ${problem}; the schema of this migration cannot be rebuilt`,
      );
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      throw refuse(`not valid JSON (${error instanceof Error ? error.message : String(error)})`);
    }
    if (!isRecord(raw) || raw.dialect !== 'postgres') {
      throw refuse('not a drizzle-kit postgres snapshot');
    }
    if (raw.version !== '10') {
      throw refuse(
        `snapshot version ${JSON.stringify(raw.version)}, and the drift check reads version "10" (drizzle-kit 1.0): ` +
          'an older one is converted by drizzle-kit up, a newer one is not supported yet',
      );
    }
    const prevIds = raw.prevIds;
    if (
      typeof raw.id !== 'string' ||
      !Array.isArray(prevIds) ||
      prevIds.length === 0 ||
      !prevIds.every((id) => typeof id === 'string')
    ) {
      throw refuse('no id or prevIds');
    }
    if (snapshots.has(raw.id)) {
      throw refuse(
        `id ${raw.id} is also the id of ${snapshots.get(raw.id)?.folder} (a copied migration folder?)`,
      );
    }
    if (raw.type === 'base' && Array.isArray(raw.ddl) && raw.ddl.every(isRow)) {
      snapshots.set(raw.id, {
        folder: migration.tag,
        id: raw.id,
        prevIds,
        type: 'base',
        ddl: raw.ddl,
        deltas: [],
      });
    } else if (raw.type === 'diff' && Array.isArray(raw.deltas) && raw.deltas.every(isDelta)) {
      if (prevIds[0] === origin) {
        throw refuse('a diff snapshot without a parent');
      }
      snapshots.set(raw.id, {
        folder: migration.tag,
        id: raw.id,
        prevIds,
        type: 'diff',
        ddl: [],
        deltas: raw.deltas,
      });
    } else {
      throw refuse('neither a base snapshot (type "base", ddl) nor a diff snapshot (type "diff", deltas)');
    }
  }
  const bases = [...snapshots.values()].filter((snapshot) => snapshot.type === 'base');
  if (snapshots.size > 0 && bases.length !== 1) {
    throw new RefusalError(
      REFUSAL_REASON.snapshot,
      `detectSchemaDrift: ${folder.path} has ${bases.length} base snapshots (${bases.map((item) => item.folder).join(', ') || 'none'}); ` +
        'drizzle-kit 1.x writes exactly one, in the first migration, and rebuilds every later schema from it',
    );
  }
  for (const snapshot of snapshots.values()) {
    for (const parent of snapshot.prevIds) {
      if (parent !== origin && !snapshots.has(parent)) {
        throw new RefusalError(
          REFUSAL_REASON.snapshot,
          `detectSchemaDrift: the snapshot of ${snapshot.folder} names parent ${parent}, which is not in ${folder.path} ` +
            '(a migration folder was deleted or not checked out); the schema cannot be rebuilt without it',
        );
      }
    }
  }
  return snapshots;
}
