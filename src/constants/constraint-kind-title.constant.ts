import { deepFreeze } from '../deep-freeze';

/** Constraint kind by `pg_constraint.contype`, used in the drift's `expected`/`actual`. */
export const CONSTRAINT_KIND_TITLE = { u: 'UNIQUE', f: 'FOREIGN KEY', c: 'CHECK' } as const;

deepFreeze(CONSTRAINT_KIND_TITLE);
