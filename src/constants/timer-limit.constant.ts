import { deepFreeze } from '../deep-freeze';

/**
 * Node timer ceiling: `setTimeout` with a delay above 2^31−1 ms (and with NaN,
 * zero, a negative one) fires after 1 ms. Polling the lock with such a pause
 * is a loop of database queries without a pause.
 */
export const TIMER_LIMIT = {
  MAX_DELAY_MS: 2_147_483_647,
} as const;

deepFreeze(TIMER_LIMIT);
