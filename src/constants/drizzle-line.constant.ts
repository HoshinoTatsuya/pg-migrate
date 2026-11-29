import { deepFreeze } from '../deep-freeze';

/**
 * The drizzle release line a migrations folder belongs to, and the one installed as `drizzle-orm`.
 *
 * `0.45`: drizzle-kit 0.x writes `meta/_journal.json` and `NNNN_name.sql`; drizzle-orm 0.45 applies
 * everything newer than the last applied `created_at` and records `(hash, created_at)`.
 * `1`: drizzle-kit 1.x writes one folder per migration (`<14-digit UTC timestamp>_<name>/migration.sql`
 * and `snapshot.json`); drizzle-orm 1.x applies every migration whose name is not in the table and
 * records `(hash, created_at, name)`, `applied_at` by default.
 *
 * The folder and the installed drizzle-orm must be of the same line: each line's drizzle reads only
 * its own layout (1.x refuses a journal with "run drizzle-kit up").
 */
export const DRIZZLE_LINE = {
  v045: '0.45',
  v1: '1',
} as const;

deepFreeze(DRIZZLE_LINE);
