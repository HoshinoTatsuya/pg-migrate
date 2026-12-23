import type { ConnectErrorClass } from './connect-error-class.type';
import { CONNECT_ERROR_REASON } from './connect-error-reason.constant';

/**
 * A connect failure by its codes (SQLSTATE of the server's answer, the socket's errno, the TLS code), looked up
 * along the `.cause` chain, never by the message, except node-postgres's own texts that have no code: "does not
 * support SSL" and "client password must be".
 */
export function classifyConnectError(error: unknown): ConnectErrorClass {
  const codes: string[] = [];
  const messages: string[] = [];
  let file = false;
  let current: unknown = error;
  for (let depth = 0; depth < 6 && typeof current === 'object' && current !== null; depth += 1) {
    const item = current as { code?: unknown; syscall?: unknown; message?: unknown; cause?: unknown };
    if (typeof item.code === 'string') {
      codes.push(item.code);
    }
    // A file of the connection settings; `connect` is a Unix socket the server has not created yet.
    file ||= (item.code === 'ENOENT' || item.code === 'EACCES') && item.syscall !== 'connect';
    if (typeof item.message === 'string') {
      messages.push(item.message);
    }
    current = item.cause;
  }
  const has = (...wanted: string[]): boolean => codes.some((code) => wanted.includes(code));
  if (messages.some((message) => message.includes('client password must be'))) {
    return {
      reason: CONNECT_ERROR_REASON.auth,
      retryable: false,
      hint:
        'the server asks for a password and none was given: the URL has none and PGPASSWORD is unset or empty (an unset ' +
        'secret in CI expands to an empty string)',
    };
  }
  if (has('42501')) {
    return {
      reason: CONNECT_ERROR_REASON.auth,
      retryable: false,
      hint: 'the user has no CONNECT privilege on this database',
    };
  }
  if (has('28P01', '28000')) {
    return {
      reason: CONNECT_ERROR_REASON.auth,
      retryable: false,
      hint: 'wrong password, or no pg_hba.conf entry for this user and host',
    };
  }
  if (has('3D000')) {
    return {
      reason: CONNECT_ERROR_REASON.databaseMissing,
      retryable: false,
      hint: 'the database does not exist',
    };
  }
  if (
    // The families of Node.js: X.509 verification, OpenSSL and node:tls errors.
    codes.some((code) =>
      /^(?:CERT_|UNABLE_TO_|ERR_SSL_|ERR_TLS_|ERR_OSSL_|DEPTH_ZERO_|SELF_SIGNED_|HOSTNAME_MISMATCH$|INVALID_CA$|EPROTO$)/.test(
        code,
      ),
    ) ||
    messages.some((message) => message.includes('does not support SSL'))
  ) {
    return {
      reason: CONNECT_ERROR_REASON.tls,
      retryable: false,
      hint:
        'TLS failed: node-postgres 8 treats sslmode=require as verify-full (the certificate must be trusted and ' +
        'match the host); for libpq behaviour add uselibpqcompat=true, or the server has TLS off',
    };
  }
  if (file) {
    return {
      reason: CONNECT_ERROR_REASON.tls,
      retryable: false,
      hint: 'a file named in the connection settings (sslrootcert, sslcert, sslkey) cannot be read',
    };
  }
  if (has('ERR_SOCKET_BAD_PORT')) {
    return {
      reason: CONNECT_ERROR_REASON.other,
      retryable: false,
      hint: 'the port is not between 0 and 65535',
    };
  }
  if (has('42704', '22023', '55P02')) {
    return {
      reason: CONNECT_ERROR_REASON.other,
      retryable: false,
      hint: 'the server rejects a setting sent with the connection (options in the URL, PGOPTIONS)',
    };
  }
  if (has('ENOTFOUND', 'EAI_AGAIN')) {
    return { reason: CONNECT_ERROR_REASON.dns, retryable: true, hint: 'the host name does not resolve' };
  }
  if (has('ECONNREFUSED')) {
    return {
      reason: CONNECT_ERROR_REASON.refused,
      retryable: true,
      hint: 'nothing listens on that host and port',
    };
  }
  if (
    has('ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH') ||
    messages.some((message) => message.includes('timeout'))
  ) {
    return {
      reason: CONNECT_ERROR_REASON.timeout,
      retryable: true,
      hint: 'no answer: a firewall, a security group or a route drops the packets',
    };
  }
  if (has('57P03')) {
    return { reason: CONNECT_ERROR_REASON.startingUp, retryable: true, hint: null };
  }
  if (has('53300')) {
    return { reason: CONNECT_ERROR_REASON.tooManyConnections, retryable: true, hint: null };
  }
  return { reason: CONNECT_ERROR_REASON.other, retryable: true, hint: null };
}
