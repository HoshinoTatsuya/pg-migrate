/**
 * The full suite runs ONLY through `pnpm test` (jest-groups: groups of
 * ≤300 tests, ≤2 workers, sequentially). Plain `jest` is for one or two
 * files, and also with --maxWorkers=2.
 */
/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.spec.ts'],
  // `*.folders.*.spec.ts` are drizzle-kit 1.x layout only: they run in jest.drizzle-1.config.js.
  testPathIgnorePatterns: ['/node_modules/', '\\.folders\\.'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  // README examples import the package by name, as a consumer does (src/examples.db.spec.ts).
  moduleNameMapper: { '^@hoshinotatsuya/pg-migrate$': '<rootDir>/src/index.ts' },
  maxWorkers: 2,
  clearMocks: true,
  restoreMocks: true,
};
