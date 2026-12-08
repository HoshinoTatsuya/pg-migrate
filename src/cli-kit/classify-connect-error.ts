import type { ConnectErrorClass } from './connect-error-class.type';
import { CONNECT_ERROR_REASON } from './connect-error-reason.constant';
import { TLS_ERROR_CODES } from './tls-error-codes.constant';

/**
 * A connect failure by its codes (SQLSTATE of the server's answer, the socket's errno, the TLS code), looked up
 * along the `.cause` chain, never by the message, except node-postgres's own "does not support SSL" text,
 * which has no code.
 */
export function classifyConnectError(error: unknown): ConnectErrorClass {
  const codes: string[] = [];
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 6 && typeof current === 'object' && current !== null; depth += 1) {
    const item = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof item.code === 'string') {
      codes.push(item.code);
    }
    if (typeof item.message === 'string') {
      messages.push(item.message);
    }
    current = item.cause;
  }
  const has = (...wanted: string[]): boolean => codes.some((code) => wanted.includes(code));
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
  if (has(...TLS_ERROR_CODES) || messages.some((message) => message.includes('does not support SSL'))) {
    return {
      reason: CONNECT_ERROR_REASON.tls,
      retryable: false,
      hint:
        'TLS failed: node-postgres 8 treats sslmode=require as verify-full (the certificate must be trusted and ' +
        'match the host); for libpq behaviour add uselibpqcompat=true, or the server has TLS off',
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
