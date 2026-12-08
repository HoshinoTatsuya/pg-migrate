/**
 * Why a connection failed, and whether another attempt can help. Permanent causes (password, missing
 * database, TLS) are not retried: retrying a wrong password for a minute helps nobody.
 */
export const CONNECT_ERROR_REASON = Object.freeze({
  dns: 'dns',
  refused: 'refused',
  timeout: 'timeout',
  startingUp: 'starting-up',
  tooManyConnections: 'too-many-connections',
  auth: 'auth',
  databaseMissing: 'database-missing',
  tls: 'tls',
  other: 'other',
});
