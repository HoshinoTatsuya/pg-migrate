import { deepFreeze } from '../deep-freeze';

/**
 * Migration phase for compatibility of two application versions (expand/contract).
 * `expand` adds things (columns, tables, indexes): the old code works with it.
 * `contract` removes what the OLD code used (DROP COLUMN, NOT NULL on a
 * new column): apply only after rolling out the code that no longer
 * uses it. The mark is the line `-- pg-migrate:phase=contract` in the file header.
 */
export const MIGRATION_PHASE = {
  expand: 'expand',
  contract: 'contract',
} as const;

deepFreeze(MIGRATION_PHASE);
