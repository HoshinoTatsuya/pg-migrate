import { deepFreeze } from '../deep-freeze';

/**
 * How the advisory lock key is turned into a number.
 *
 * `hashtext` is 32 bits (that was the case before 0.2.0 and stays the default): on a database
 * shared by dozens of services, a collision of two keys is no longer theoretical
 * (birthday paradox: ~1% at 9,300 keys), and colliding keys are two
 * services waiting for each other's migrations. `int8` is the first 64 bits of the key's md5.
 *
 * Changing the method is CHANGING THE LOCK: a run with the old method and a run with the new one
 * do not exclude each other. Switch when no old migrators are left.
 */
export const LOCK_KEY_HASH = {
  hashtext: 'hashtext',
  int8: 'int8',
} as const;

export type LockKeyHash = (typeof LOCK_KEY_HASH)[keyof typeof LOCK_KEY_HASH];

/** SQL expression for the lock number from the key in parameter $1. */
export const LOCK_KEY_SQL: Record<LockKeyHash, string> = {
  hashtext: 'hashtext($1)::bigint',
  int8: "('x' || substr(md5($1), 1, 16))::bit(64)::bigint",
};

deepFreeze(LOCK_KEY_HASH);
