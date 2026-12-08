import type { MIGRATION_OUTCOME } from '../constants/migration-outcome.constant';

export type MigrationOutcome = (typeof MIGRATION_OUTCOME)[keyof typeof MIGRATION_OUTCOME];
