import type { KitV1Delta } from './kit-v1-delta.type';
import type { KitV1Row } from './kit-v1-row.type';

/**
 * `<migration>/snapshot.json` of a drizzle-kit 1.x folder (postgres, version 10): the first migration holds
 * the whole schema (`base`, `ddl`), every later one only its changes against its parents (`diff`, `deltas`).
 * `prevIds` has several ids after a merge of branches.
 */
export interface KitV1Snapshot {
  /** The migration folder name. */
  readonly folder: string;
  readonly id: string;
  readonly prevIds: readonly string[];
  readonly type: 'base' | 'diff';
  readonly ddl: readonly KitV1Row[];
  readonly deltas: readonly KitV1Delta[];
}
