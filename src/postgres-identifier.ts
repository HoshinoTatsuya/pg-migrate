import { POSTGRES_LIMIT } from './constants/postgres-limit.constant';

/**
 * A name as Postgres will store it: longer than 63 bytes is truncated on a
 * character boundary (an index or constraint name from a drizzle-kit snapshot can be longer;
 * in the catalog it is already truncated, and comparing full names would give a false
 * "no such object" and "extra object" for the same object).
 */
export function postgresIdentifier(name: string): string {
  if (Buffer.byteLength(name, 'utf8') <= POSTGRES_LIMIT.MAX_IDENTIFIER_BYTES) {
    return name;
  }
  let out = '';
  for (const char of name) {
    if (Buffer.byteLength(out + char, 'utf8') > POSTGRES_LIMIT.MAX_IDENTIFIER_BYTES) {
      break;
    }
    out += char;
  }
  return out;
}
