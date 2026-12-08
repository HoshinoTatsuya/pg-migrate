import { deepFreeze } from '../deep-freeze';

/**
 * Signs that a query failed because the session itself ended, not because of the statement: the server's
 * own termination codes, the socket errors, and the texts node-postgres gives a query on a closed client.
 */
export const CONNECTION_FAILURE = {
  /** admin_shutdown (pg_terminate_backend), crash_shutdown, cannot_connect_now, connection_failure class 08. */
  SQLSTATES: ['57P01', '57P02', '57P03', '08000', '08003', '08006'],
  SOCKET_CODES: ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNREFUSED'],
  MESSAGES: ['Connection terminated', 'not queryable', 'connection error'],
} as const;

deepFreeze(CONNECTION_FAILURE);
