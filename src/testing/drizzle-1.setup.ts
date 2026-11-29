import { DRIZZLE_LINE } from '../constants/drizzle-line.constant';

// jest.drizzle-1.config.js: the specs of this run write drizzle-kit 1.x folders (src/testing/drizzle-line.ts).
process.env.PG_MIGRATE_TEST_DRIZZLE = DRIZZLE_LINE.v1;
