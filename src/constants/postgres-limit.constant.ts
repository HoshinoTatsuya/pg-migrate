import { deepFreeze } from '../deep-freeze';

/**
 * Postgres parameter limits. The `lock_timeout`, `statement_timeout`,
 * `idle_in_transaction_session_timeout` ceilings are int4 in ms (`pg_settings.max_val`
 * 2147483647, ~24.8 days): larger is refused with 22023 "Value exceeds integer
 * range", and already under the lock. Checked before contacting the database.
 * An object name is at most 63 bytes (NAMEDATALEN − 1): Postgres silently truncates longer ones,
 * and the drift check compares snapshot names already truncated.
 */
export const POSTGRES_LIMIT = {
  MAX_TIMEOUT_MS: 2_147_483_647,
  MAX_IDENTIFIER_BYTES: 63,
} as const;

deepFreeze(POSTGRES_LIMIT);
