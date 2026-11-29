import { DRIZZLE_LINE } from '../constants/drizzle-line.constant';
import type { DrizzleLine } from '../types/drizzle-line.type';

/**
 * The drizzle line this jest run tests: `1` under jest.drizzle-1.config.js (its setup file sets
 * PG_MIGRATE_TEST_DRIZZLE), `0.45` under jest.config.js. `writeMigrations` writes the folder layout of
 * this line, and src/drizzle-line.spec.ts checks that the installed drizzle-orm is of the same line.
 */
export const TEST_DRIZZLE_LINE: DrizzleLine =
  process.env.PG_MIGRATE_TEST_DRIZZLE === DRIZZLE_LINE.v1 ? DRIZZLE_LINE.v1 : DRIZZLE_LINE.v045;
