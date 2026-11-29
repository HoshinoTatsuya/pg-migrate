/**
 * The same suite against drizzle-orm 1.x (`test-deps/drizzle-1`), through jest-groups like the main
 * run (`pnpm test` runs both). drizzle-orm 1.x is ESM-only: Node 24 loads it from the CommonJS build
 * with require(esm), but jest's module system does not, so its files are transpiled to CommonJS here.
 * The run writes folders in the drizzle-kit 1.x layout (PG_MIGRATE_TEST_DRIZZLE, read by
 * src/testing/drizzle-line.ts); specs of one line only are `*.journal.*.spec.ts` (0.45) and
 * `*.folders.*.spec.ts` (1.x).
 */
const base = require('./jest.config');

const DRIZZLE_1 = '<rootDir>/test-deps/drizzle-1/node_modules/drizzle-orm';
/** drizzle-orm 1.x files by their real path in the pnpm store and by the workspace link. */
const DRIZZLE_1_FILES =
  '(?:/\\.pnpm/drizzle-orm@1[^/]*/node_modules/drizzle-orm/|/test-deps/drizzle-1/node_modules/drizzle-orm/)';

/** @type {import('jest').Config} */
module.exports = {
  ...base,
  testPathIgnorePatterns: ['/node_modules/', '\\.journal\\.'],
  setupFiles: ['<rootDir>/src/testing/drizzle-1.setup.ts'],
  moduleNameMapper: {
    ...base.moduleNameMapper,
    '^drizzle-orm$': `${DRIZZLE_1}/index.js`,
    '^drizzle-orm/(.*)$': `${DRIZZLE_1}/$1`,
  },
  transform: {
    ...base.transform,
    // Only drizzle-orm 1.x: ESM to CommonJS, no type check (its .d.ts are checked by tsconfig.drizzle-1.json).
    [`${DRIZZLE_1_FILES}.+\\.js$`]: [
      'ts-jest',
      {
        tsconfig: {
          allowJs: true,
          module: 'commonjs',
          moduleResolution: 'node10',
          target: 'es2023',
          esModuleInterop: true,
          isolatedModules: true,
        },
      },
    ],
  },
  transformIgnorePatterns: [`^(?!.*${DRIZZLE_1_FILES}).*/node_modules/`],
};
