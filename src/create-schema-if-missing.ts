import type { Client } from 'pg';

import { POSTGRES_ERROR_CODE } from './constants/postgres-error-code.constant';
import { quoteIdent } from './quote-ident';

/**
 * `CREATE SCHEMA IF NOT EXISTS` that survives a concurrent run. Two
 * migrators on a new schema create it at the same time: the second waits for the first one's
 * commit on the catalog index and gets 23505 (or 42P06), not "already exists".
 * Such a failure, after which the schema exists, is a success: the neighbouring run created it,
 * and the migrations themselves are separated between that run and this one by the advisory lock.
 */
export async function createSchemaIfMissing(client: Client, schema: string): Promise<void> {
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}`);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code !== POSTGRES_ERROR_CODE.UNIQUE_VIOLATION && code !== POSTGRES_ERROR_CODE.DUPLICATE_SCHEMA) {
      throw error;
    }
    const { rows } = await client.query<{ exists: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1) AS exists',
      [schema],
    );
    if (rows[0]?.exists !== true) {
      throw error;
    }
  }
}
