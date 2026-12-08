import { CONNECTION_FAILURE } from './constants/connection-failure.constant';

/** A failure of the session itself (terminated, reset, closed), not of a statement. */
export function isConnectionFailure(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as Error & { code?: unknown }).code;
  if (typeof code === 'string') {
    if ((CONNECTION_FAILURE.SQLSTATES as readonly string[]).includes(code)) {
      return true;
    }
    if ((CONNECTION_FAILURE.SOCKET_CODES as readonly string[]).includes(code)) {
      return true;
    }
  }
  return CONNECTION_FAILURE.MESSAGES.some((text) => error.message.includes(text));
}
