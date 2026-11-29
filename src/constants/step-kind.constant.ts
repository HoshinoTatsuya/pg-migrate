import { deepFreeze } from '../deep-freeze';

/** How a step is applied: in a drizzle transaction, statement by statement outside a transaction, in batches. */
export const STEP_KIND = {
  transaction: 'transaction',
  noTransaction: 'no-transaction',
  batched: 'batched',
} as const;

deepFreeze(STEP_KIND);
