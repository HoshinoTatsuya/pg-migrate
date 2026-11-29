import { POSTGRES_LIMIT } from './constants/postgres-limit.constant';

/** A Postgres ceiling: an integer > 0 and at most int4 ms. 0 means "wait forever" to Postgres, exactly what the ceiling protects from. */
export function postgresTimeoutMs(name: string, value: number): number {
  if (!Number.isInteger(value) || value <= 0 || value > POSTGRES_LIMIT.MAX_TIMEOUT_MS) {
    throw new Error(
      `${name} must be an integer greater than zero and at most ${POSTGRES_LIMIT.MAX_TIMEOUT_MS}, got ${value}`,
    );
  }
  return value;
}
