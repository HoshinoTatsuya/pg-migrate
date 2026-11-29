import { deepFreeze } from '../deep-freeze';

/** SQLSTATE codes the library handles separately. */
export const POSTGRES_ERROR_CODE = {
  /** lock_not_available: how Postgres answers an expired lock_timeout. */
  LOCK_NOT_AVAILABLE: '55P03',
  /** in_failed_sql_transaction: the session is in an aborted transaction, every query fails until ROLLBACK. */
  IN_FAILED_SQL_TRANSACTION: '25P02',
  /**
   * unique_violation: how the second of two concurrent `CREATE SCHEMA
   * IF NOT EXISTS` of the same schema answers (pg_namespace catalog index), rather than "already exists".
   */
  UNIQUE_VIOLATION: '23505',
  /** duplicate_schema. */
  DUPLICATE_SCHEMA: '42P06',
} as const;

deepFreeze(POSTGRES_ERROR_CODE);
