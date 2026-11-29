/**
 * The state in which the hook left the migrator session before cleanup. `failed`:
 * an aborted transaction (25P02): neither RESET nor lock release pass in it;
 * `open`: an unfinished one: RESET in it is rolled back together with it. `unknown`:
 * the session did not answer (disconnect), the cleanup still tries every step.
 */
export const SESSION_TRANSACTION = {
  none: 'none',
  open: 'open',
  failed: 'failed',
  unknown: 'unknown',
} as const;

export type SessionTransaction = (typeof SESSION_TRANSACTION)[keyof typeof SESSION_TRANSACTION];
